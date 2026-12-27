import { FACES, ToolError, type FaceName, type Snapshot, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';
import type { Change } from '../../../plugin/features/modeling/wire.ts';
import { Draft, type DraftBone, type DraftCube, type DraftNode } from './draft.ts';
import { findJoint, pickSupport, type Joint, type JointHint, type Part } from './joints.ts';
import { mirrorPart, sideOf } from './mirror.ts';
import { checkName, isCore, sided } from './names.ts';
import { boneAngles, checkBounds, cubeAngles, limitsOf, onGrid, Snaps, wholeSize, type Limits } from './snap.ts';
import type { BuildInput } from './schema.ts';
import { add, centreOf, map3, same, SIDE, sizeOf, subtract, tidy } from './space.ts';

export interface Plan {
	change: Change;
	snaps: Snaps;
	lines: string[];
}

export function planBuild(snapshot: Snapshot, input: BuildInput): Plan {
	const draft = new Draft(snapshot);
	const limits = limitsOf(snapshot);
	const snaps = new Snaps();
	const lines: string[] = [];
	const { exact, replace } = input;
	if (!input.bones.length && !input.cubes.length) throw new ToolError('BAD_INPUT', 'Nothing to build: bones and cubes are empty.');

	// 1. bones, still without joints
	const places: { node: DraftNode; index: number }[] = [];
	const named: DraftBone[] = [];
	const joints: { bone: DraftBone; hint: JointHint }[] = [];
	const mirrors: (DraftBone | DraftCube)[] = [];
	for (const item of input.bones) {
		if (named.some((bone) => bone.name === item.name)) throw new ToolError('BAD_INPUT', `Two bones are called "${item.name}".`, 'Every bone needs its own name.');
		const old = draft.taken('bone', item.name) as DraftBone | undefined;
		if (old && !replace) throw new ToolError('BAD_INPUT', `There already is a bone ${draft.ref(old)}.`, 'To add cubes put its handle in `bone`. To rebuild it pass replace: true. To change it use bb_edit.');
		if (!old && !exact) checkName('bone', item.name);
		const parent = parentFor(draft, item.parent, old);
		const bone = old ?? draft.insert(draft.newBone({ name: item.name, parent }));
		if (old && old.parent !== parent) draft.place(old, parent);
		if (item.rotation || old) {
			const asked = item.rotation ?? ([0, 0, 0] as Vec3);
			bone.rotation = snaps.vector(draft.ref(bone), 'rotation', asked, boneAngles(item.name, asked, limits, exact));
		}
		if (item.visible !== undefined) bone.visible = item.visible;
		if (item.export !== undefined) bone.export = item.export;
		if (item.pivot) bone.pivot = tidy(item.pivot);
		if (!item.pivot || item.joint) joints.push({ bone, hint: item.joint ?? 'auto' });
		if (item.mirror) mirrors.push(bone);
		if (item.index !== undefined) places.push({ node: bone, index: item.index });
		named.push(bone);
	}

	// 2. cubes
	const listed = new Set<string>();
	for (const item of input.cubes) {
		const old = draft.taken('cube', item.name) as DraftCube | undefined;
		if (old && (listed.has(old.uuid) || !replace) && !exact) {
			throw new ToolError('BAD_INPUT', `There already is a cube ${draft.ref(old)}.`, listed.has(old.uuid) ? 'Every cube needs its own name.' : 'Change it with bb_edit, or rebuild it with replace: true.');
		}
		if (!old && !exact) checkName('cube', item.name);
		const reuse = replace ? candidate(draft, item, listed, exact) : undefined;
		const parent = parentFor(draft, item.bone, reuse);
		const { from, size } = placeCube(draft, item, limits, snaps, exact);
		const to = tidy(add(from, size));
		const cube = reuse ?? draft.insert(draft.newCube({ name: item.name, parent, from, to }));
		if (reuse) {
			const before = sizeOf(reuse);
			Object.assign(reuse, { from, to });
			if (reuse.parent !== parent) draft.place(reuse, parent);
			keepDensity(reuse, before);
		}
		const ref = draft.ref(cube);
		const asked = item.rotation ?? ([0, 0, 0] as Vec3);
		cube.rotation = snaps.vector(ref, 'rotation', asked, cubeAngles(item.name, asked, limits, exact));
		cube.origin = item.pivot ? tidy(item.pivot) : tidy(centreOf(cube));
		cube.inflate = item.inflate ?? 0;
		if (item.box_uv !== undefined) cube.boxUv = item.box_uv;
		if (item.uv) cube.uvOffset = item.uv;
		if (item.mirror_uv !== undefined) cube.mirrorUv = item.mirror_uv;
		if (item.shade !== undefined) cube.shade = item.shade;
		if (item.visible !== undefined) cube.visible = item.visible;
		if (item.export !== undefined) cube.export = item.export;
		if (item.faces) readFaces(draft, cube, item.faces);
		else if (!reuse) firstFaces(draft, cube);
		checkBounds(item.name, from, to, limits);
		listed.add(cube.uuid);
		if (item.index !== undefined) places.push({ node: cube, index: item.index });
		if (item.mirror) mirrors.push(cube);
	}
	if (replace) {
		for (const bone of named) for (const child of draft.childrenOf(bone.uuid)) if (child.kind === 'cube' && !listed.has(child.uuid)) draft.remove(child);
	}

	// 3. joints, now that every shape is known
	lines.push(...settleJoints(draft, joints));

	// 4. the other side
	lines.push(...sideMistakes(draft, limits, [...named, ...draft.cubes.filter((cube) => listed.has(cube.uuid))]));
	for (const part of mirrors) {
		if (mirrors.some((outer) => outer !== part && draft.inside(part, outer.uuid))) continue;
		const { overlap, kept } = mirrorPart(draft, part, { snaps, mayRename: true });
		if (kept.length) lines.push(`Still there on the other side, without a counterpart: ${kept.join(', ')}.`);
		if (overlap.length) lines.push(`${overlap.join(', ')} reaches across the middle and overlaps its twin.`);
	}

	for (const { node, index } of places.sort((a, b) => a.index - b.index)) draft.place(node, node.parent, index);
	lines.push(...budget(draft, limits));
	return { change: draft.change(input.label), snaps, lines };
}

type CubeInput = BuildInput['cubes'][number];

/** Left out means: stay where you are, or the top level for something new. */
function parentFor(draft: Draft, asked: string | null | undefined, old: DraftNode | undefined): string | null {
	if (asked === undefined) return old?.parent ?? null;
	return asked === null ? null : draft.bone(asked).uuid;
}
/** The cube a rebuilt one takes over from. Exported specs may hold the same name in several bones. */
function candidate(draft: Draft, item: CubeInput, listed: Set<string>, exact: boolean): DraftCube | undefined {
	const hits = draft.cubes.filter((cube) => cube.name === item.name && !listed.has(cube.uuid));
	if (!item.bone) return hits[0];
	const { uuid } = draft.bone(item.bone);
	return hits.find((cube) => cube.parent === uuid) ?? (exact ? undefined : hits[0]);
}

/** Size first, then position: a side that had to be rounded keeps the middle of the cube where it was asked for. */
function placeCube(draft: Draft, item: CubeInput, limits: Limits, snaps: Snaps, exact: boolean): { from: Vec3; size: Vec3 } {
	if (!item.from === !item.on) throw new ToolError('BAD_INPUT', `"${item.name}" needs either \`from\` or \`on\`.`);
	const known = draft.taken('cube', item.name);
	const ref = known ? draft.ref(known) : item.name;
	if (item.size.some((v) => v < 0)) wholeSize(item.name, item.size);
	const size = exact ? tidy(item.size) : snaps.vector(ref, 'size', item.size, wholeSize(item.name, item.size));
	let from: Vec3;
	if (item.on) {
		const base = draft.cube(item.on.cube);
		const { box } = draft.asPart(base);
		const { axis, sign } = SIDE[item.on.side];
		from = map3((i) => (box.min[i] + box.max[i] - size[i]) / 2);
		from[axis] = sign > 0 ? box.max[axis] : box.min[axis] - size[axis];
		from = add(from, item.on.shift ?? [0, 0, 0]);
		return { from: exact ? tidy(from) : onGrid(from), size };
	}
	if (exact) return { from: tidy(item.from!), size };
	const centred = same(size, item.size) ? item.from! : subtract(add(item.from!, map3((i) => item.size[i] / 2)), map3((i) => size[i] / 2));
	return { from: snaps.vector(ref, 'from', item.from!, onGrid(centred)), size };
}

/** One texture pixel per model pixel from the start, wearing what the neighbours wear. */
function firstFaces(draft: Draft, cube: DraftCube): void {
	// Formats with one texture assign it themselves.
	const texture = draft.snapshot.project.singleTexture ? undefined : (commonTexture(draft, cube) ?? false);
	const size = sizeOf(cube);
	for (const face of FACES) {
		cube.faces[face].uv = [0, 0, ...flat(size, face)] as Vec4;
		cube.faces[face].texture = texture;
	}
}
const flat = ([x, y, z]: Vec3, face: FaceName): Vec2 => (face === 'up' || face === 'down' ? [x, z] : face === 'east' || face === 'west' ? [z, y] : [x, y]);

function commonTexture(draft: Draft, cube: DraftCube): string | null {
	const count = new Map<string, number>();
	const siblings = draft.childrenOf(cube.parent).filter((n): n is DraftCube => n.kind === 'cube' && n !== cube && !n.fresh);
	for (const other of siblings.length ? siblings : draft.cubes) for (const { texture } of Object.values(other.faces)) if (texture) count.set(texture, (count.get(texture) ?? 0) + 1);
	return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? draft.snapshot.textures[0]?.uuid ?? null;
}

/**
 * A resized cube without box UV would stretch its picture. Faces that were one to one stay one to one: they show more
 * or less of the texture. Returns whether anything had to give.
 */
export function keepDensity(cube: DraftCube, before: Vec3): boolean {
	const now = sizeOf(cube);
	if (cube.boxUv || same(before, now)) return false;
	let changed = false;
	for (const face of FACES) {
		const data = cube.faces[face];
		const turned = data.rotation % 180 !== 0;
		const was = flat(before, face), will = flat(now, face);
		if (turned) (was.reverse(), will.reverse());
		const [x1, y1, x2, y2] = data.uv;
		if (Math.abs(Math.abs(x2 - x1) - was[0]) > 0.01 || Math.abs(Math.abs(y2 - y1) - was[1]) > 0.01) continue;
		if (same(was, will)) continue;
		// The lower corner stays, whichever way the face is flipped.
		const [left, top] = [Math.min(x1, x2), Math.min(y1, y2)];
		const [w, h] = will;
		data.uv = [x1 > x2 ? left + w : left, y1 > y2 ? top + h : top, x1 > x2 ? left : left + w, y1 > y2 ? top : top + h];
		changed = true;
	}
	return changed;
}

function readFaces(draft: Draft, cube: DraftCube, faces: NonNullable<CubeInput['faces']>): void {
	for (const face of FACES) {
		const data = faces[face];
		if (data === undefined) continue;
		if (data === false) {
			cube.faces[face].texture = null;
			continue;
		}
		const nothing = draft.snapshot.project.singleTexture ? undefined : false;
		const texture = data.texture === undefined ? nothing : (draft.snapshot.textures.find((t) => t.ref === data.texture || t.name === data.texture)?.uuid ?? nothing);
		cube.faces[face] = { uv: data.uv, rotation: data.rotation ?? 0, texture, cullface: data.cullface ?? '', tint: data.tint ?? -1 };
	}
}

/** What a bone can hang on: the cubes of the nearest bone above it, or else something bigger it touches. */
export function supports(draft: Draft, bone: DraftBone): Part[] {
	for (let up = draft.parentOf(bone); up; up = draft.parentOf(up)) {
		const own = draft.childrenOf(up.uuid).filter((n) => n.kind === 'cube');
		if (own.length) return own.map(draft.asPart);
	}
	if (isCore(bone.name)) return [];
	const mine = draft.solids(bone).map(draft.asPart);
	return pickSupport(mine, draft.cubes.filter((cube) => !draft.inside(cube, bone.uuid)).map(draft.asPart));
}
export function jointOf(draft: Draft, bone: DraftBone, hint: JointHint = 'auto'): Joint | null {
	const own = draft.solids(bone);
	return own.length ? findJoint(own.map(draft.asPart), supports(draft, bone), hint) : null;
}

export function settleJoints(draft: Draft, wanted: readonly { bone: DraftBone; hint: JointHint }[]): string[] {
	const found: string[] = [], doubts: string[] = [], loose: string[] = [];
	if (!draft.snapshot.project.boneRig) return [];
	for (const { bone, hint } of wanted) {
		const holder = !draft.childrenOf(bone.uuid).some((n) => n.kind === 'cube');
		const joint = holder && !bone.parent && hint === 'auto' ? null : jointOf(draft, bone, hint);
		if (!joint) {
			// A holder such as `root` stands on the ground, an empty one inside turns with its parent.
			bone.pivot = draft.parentOf(bone)?.pivot ?? [draft.plane, 0, draft.plane];
			continue;
		}
		bone.pivot = joint.pivot;
		found.push(`${bone.name} ${joint.pivot.join(',')} (${joint.why})`);
		if (joint.doubt) doubts.push(`${bone.name}: ${joint.doubt}. If so, set joint, e.g. "back" or "front", with bb_edit.`);
		if (joint.gap) loose.push(`${bone.name} does not touch ${joint.on}, ${joint.gap} px apart.`);
	}
	return [...(found.length ? [`Joints: ${found.join('; ')}`] : []), ...doubts, ...loose];
}

/** The most common mix-up: the creature looks at you, so its left is on your right. */
function sideMistakes(draft: Draft, limits: Limits, nodes: readonly (DraftBone | DraftCube)[]): string[] {
	if (!limits.bones) return [];
	const wrong = nodes.filter((node) => {
		const { side } = sided(node.name), real = sideOf(draft, node);
		return side && real && side !== real;
	});
	const top = wrong.filter((node) => !wrong.some((outer) => outer !== node && draft.inside(node, outer.uuid)));
	if (!top.length) return [];
	return [`Sides look swapped: ${top.map((n) => `${n.name} is at ${sideOf(draft, n) === 'left' ? '-x' : '+x'}`).join(', ')}. The creature faces north, its own left is -x.`];
}

export function budget(draft: Draft, limits: Limits): string[] {
	const count = draft.cubes.filter((cube) => cube.export).length;
	const agreed = draft.snapshot.meta.brief?.limits?.cubes;
	if (typeof agreed === 'number') return [`Cubes: ${count} of ${agreed} agreed in the brief.${count > agreed ? ' Too many: paint details instead of modelling them.' : ''}`];
	if (!limits.usual) return [];
	const { from, to, most, what } = limits.usual;
	return [`Cubes: ${count} (a hand-made ${what} has ${from} to ${to}).${count > most ? ' Too many: merge or remove some, and paint details instead of modelling them.' : ''}`];
}
