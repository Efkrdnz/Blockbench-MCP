import { randomUUID } from 'node:crypto';
import { ToolError, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { keepDensity, outerFaces, settleJoints, type Plan } from './build.ts';
import { Draft, type DraftBone, type DraftCube, type DraftNode } from './draft.ts';
import type { JointHint } from './joints.ts';
import { mirrorPart } from './mirror.ts';
import { plainName } from './names.ts';
import type { EditInput } from './schema.ts';
import { boneAngles, checkBounds, cubeAngles, limitsOf, onGrid, Snaps, wholeSize, type Limits } from './snap.ts';
import { afterResize } from './uv.ts';
import { add, centreOf, keepWhole, map3, round, same, SIDE, SIDES, sizeOf, subtract, tidy, type Side } from './space.ts';

type ChangeItem = EditInput['change'][number];

export function planEdit(snapshot: Snapshot, input: EditInput): Plan {
	const draft = new Draft(snapshot);
	const limits = limitsOf(snapshot);
	const snaps = new Snaps();
	const lines: string[] = [];
	const { remove, copy, mirror, exact } = input;
	if (!input.change.length && !remove.length && !copy.length && !mirror.length) throw new ToolError('BAD_INPUT', 'Nothing to do: change, remove, copy and mirror are empty.');
	// Handles are looked up before anything is renamed or removed.
	const wanted = input.change.flatMap((item) => {
		const nodes = draft.parts(item.ref, kindOf(item));
		if (nodes.length > 1 && item.name !== undefined) throw new ToolError('BAD_INPUT', `${item.ref} are ${nodes.length} parts, they cannot all be called ${item.name}.`);
		// What moves with its bone is not moved a second time.
		const inside = (node: DraftNode) => nodes.some((other) => other !== node && draft.inside(node, other.uuid));
		return nodes.filter((node) => !item.move || !inside(node)).map((node) => ({ item, node }));
	});
	const change = wanted.map(({ item }) => item), targets = wanted.map(({ node }) => node);
	const doomed = remove.flatMap((ref) => draft.parts(ref));
	const originals = copy.map((item) => draft.part(item.ref));
	const sources = mirror.map((item) => ({ node: draft.part(item.ref), keep: new Set((item.keep ?? []).map((ref) => draft.part(ref).uuid)) }));

	const joints: { bone: DraftBone; hint: JointHint }[] = [];
	change.forEach((item, i) => {
		const node = targets[i];
		if (Object.keys(item).length < 2) throw new ToolError('BAD_INPUT', `Nothing is said about ${item.ref} except its name.`, 'Add what should change.');
		if (item.name !== undefined) rename(draft, node, exact ? item.name : plainName(node.kind, item.name, snaps));
		if (item.parent !== undefined || item.index !== undefined) {
			const parent = item.parent === undefined ? node.parent : item.parent === null ? null : draft.bone(item.parent).uuid;
			draft.place(node, parent, item.index);
		}
		if (node.kind === 'bone') changeBone(draft, node, item, { limits, snaps, exact, lines, joints });
		else changeCube(draft, node, item, { limits, snaps, exact });
	});
	for (const node of doomed) if (draft.nodes.has(node.uuid)) draft.remove(node);

	lines.push(...settleJoints(draft, joints.filter(({ bone }) => draft.nodes.has(bone.uuid))));

	copy.forEach((item, i) => copyPart(draft, originals[i], item, snaps, exact));
	for (const { node, keep } of sources) {
		if (!draft.nodes.has(node.uuid)) throw new ToolError('BAD_INPUT', `${node.name} is removed in the same call, so it cannot be mirrored.`);
		const { made, updated, kept, overlap } = mirrorPart(draft, node, { keep, snaps, mayRename: false });
		lines.push(`Mirrored ${node.name}: ${made} new, ${updated} reshaped${kept.length ? `, left alone: ${kept.join(', ')}` : ''}.`);
		if (overlap.length) lines.push(`${overlap.join(', ')} reaches across the middle and overlaps its twin.`);
	}

	const touched = draft.touchedCubes();
	for (const cube of touched) checkBounds(cube.name, cube.from, cube.to, limits);
	lines.push(...afterResize(draft, touched.filter((cube) => {
		const old = draft.original(cube.uuid) as DraftCube | undefined;
		return old && !same(sizeOf(old).map(Math.floor), sizeOf(cube).map(Math.floor));
	})));
	return { change: draft.change(input.label), snaps, lines, once: mirror.length ? outerFaces(draft) : [] };
}

/** Which of a bone and a cube with the same name is meant, going by what only one of them has. */
function kindOf(item: ChangeItem): 'bone' | 'cube' | undefined {
	if (item.size ?? item.from ?? item.inflate ?? item.hold) return 'cube';
	return item.pivot ?? item.joint ? 'bone' : undefined;
}
function rename(draft: Draft, node: DraftBone | DraftCube, name: string): void {
	const other = draft.taken(node.kind, name);
	if (other && other !== node) throw new ToolError('BAD_INPUT', `There already is a ${node.kind} ${draft.ref(other)}.`);
	node.name = name;
}

interface Rules {
	limits: Limits;
	snaps: Snaps;
	exact: boolean;
}
const grid = (rules: Rules, ref: string, field: string, value: Vec3) => (rules.exact ? tidy(value) : rules.snaps.vector(ref, field, value, onGrid(value)));

function changeBone(draft: Draft, bone: DraftBone, item: ChangeItem, rules: Rules & { lines: string[]; joints: { bone: DraftBone; hint: JointHint }[] }): void {
	const ref = draft.ref(bone);
	for (const key of ['size', 'hold', 'from', 'inflate'] as const) {
		if (item[key] !== undefined) throw new ToolError('BAD_INPUT', `${ref} is a bone, it has no ${key}.`, 'Change the cubes inside it, or use move.');
	}
	if (item.pivot && item.joint) throw new ToolError('BAD_INPUT', `${ref}: pass pivot or joint, not both.`);
	if (item.move) draft.shift(bone, grid(rules, ref, 'move', item.move));
	const turned = bone.rotation.some((v) => v !== 0);
	if (item.pivot) {
		const off = Math.hypot(...subtract(item.pivot, bone.pivot));
		bone.pivot = tidy(item.pivot);
		if (turned && off > 0.01) rules.lines.push(`${bone.name} is turned at rest, so its new pivot also moves it on screen. Look at it.`);
	}
	if (item.joint) rules.joints.push({ bone, hint: item.joint });
	if (item.rotation) bone.rotation = rules.snaps.vector(ref, 'rotation', item.rotation, boneAngles(bone.name, item.rotation, rules.limits, rules.exact));
}

function changeCube(draft: Draft, cube: DraftCube, item: ChangeItem, rules: Rules): void {
	const ref = draft.ref(cube);
	if (item.joint) throw new ToolError('BAD_INPUT', `${ref} is a cube. Only bones have joints.`, 'Pass the bone, or give this cube a pivot.');
	if (item.hold && !item.size) throw new ToolError('BAD_INPUT', `${ref}: hold only means something together with size.`);
	const before = sizeOf(cube);
	const straight = cube.rotation.every((v) => v === 0);
	const pivotWasCentre = same(cube.origin, tidy(centreOf(cube)));
	let from = cube.from, size = before;
	if (item.size) {
		size = rules.exact ? tidy(item.size) : rules.snaps.vector(ref, 'size', item.size, wholeSize(cube.name, item.size));
		if (item.hold) from = held(cube, size, item.hold, rules.exact);
		// A skull in the middle should not grow to one side only because nobody said so.
		else if (Math.abs(centreOf(cube)[0] - draft.plane) < 0.21 && size[0] !== before[0]) from = [round(centreOf(cube)[0] - size[0] / 2), from[1], from[2]];
	}
	// What was placed goes with its pivot. A turned cube that only grows keeps it, otherwise the side that is held would swing.
	let by: Vec3 = [0, 0, 0];
	if (item.from) {
		const to = grid(rules, ref, 'from', item.from);
		[by, from] = [subtract(to, cube.from), to];
	}
	if (item.move) {
		const step = grid(rules, ref, 'move', item.move);
		[by, from] = [add(by, step), add(from, step)];
	}
	const resized = !same(size, before);
	cube.from = tidy(from);
	cube.to = tidy(add(from, size));
	if (item.pivot) cube.origin = tidy(item.pivot);
	else if (pivotWasCentre && (straight || item.from)) cube.origin = tidy(centreOf(cube));
	else cube.origin = tidy(add(cube.origin, by));
	if (item.rotation) cube.rotation = rules.snaps.vector(ref, 'rotation', item.rotation, cubeAngles(cube.name, item.rotation, rules.limits, rules.exact));
	if (item.inflate !== undefined) cube.inflate = item.inflate;
	if (item.size && cube.boxUv) keepWhole(cube);
	if (resized) keepDensity(cube, before);
}

function held(cube: DraftCube, size: Vec3, hold: Side | 'center', exact: boolean): Vec3 {
	const c = centreOf(cube);
	const from = map3((i) => c[i] - size[i] / 2);
	if (hold !== 'center') {
		const { axis, sign } = SIDE[hold];
		from[axis] = sign > 0 ? cube.to[axis] - size[axis] : cube.from[axis];
	}
	return exact ? tidy(from) : (from.map((v) => round(v, 0.5)) as Vec3);
}

function copyPart(draft: Draft, source: DraftBone | DraftCube, item: EditInput['copy'][number], snaps: Snaps, exact: boolean): void {
	if (!draft.nodes.has(source.uuid)) throw new ToolError('BAD_INPUT', `${source.name} is removed in the same call, so it cannot be copied.`);
	const name = exact ? item.name : plainName(source.kind, item.name, snaps);
	const free = (kind: 'bone' | 'cube', name: string) => {
		const other = draft.taken(kind, name);
		if (other) throw new ToolError('BAD_INPUT', `There already is a ${kind} ${draft.ref(other)}.`, 'Give the copy another name.');
		return name;
	};
	const clone = (node: DraftNode, name: string, parent: string | null): DraftNode | null => {
		if (node.kind === 'other') return null;
		// The list of children is read before the copy goes in, in case a bone is copied into itself.
		const inside = node.kind === 'bone' ? draft.childrenOf(node.uuid) : [];
		const twin = draft.insert({ ...structuredClone(node), uuid: randomUUID(), name: free(node.kind, name), parent, fresh: true, like: node.fresh ? node.like : node.uuid });
		for (const child of inside) clone(child, child.name.includes(source.name) ? child.name.replace(source.name, name) : `${name}_${child.name}`, twin.uuid);
		return twin;
	};
	const parent = item.parent === undefined ? source.parent : item.parent === null ? null : draft.bone(item.parent).uuid;
	const made = clone(source, name, parent)!;
	if (item.move) draft.shift(made, exact ? item.move : snaps.vector(draft.ref(made), 'move', item.move, onGrid(item.move)));
}
export { SIDES };
