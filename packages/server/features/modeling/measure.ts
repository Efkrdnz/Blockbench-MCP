import { boneTransforms, cubeCorners, cubeTransform, ToolError, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { review } from '@bbmcp/quality';
import { jointOf, misplaced, supports } from './build.ts';
import { Draft, type DraftBone, type DraftCube, type DraftNode } from './draft.ts';
import { offJoint } from './joints.ts';
import { mirrorPose, mirrorShape, middle, sideOf, twinOf } from './mirror.ts';
import { sided } from './names.ts';
import { BLOCK, PLAYER, RULER, type Vanilla } from './ruler.ts';
import { limitsOf } from './snap.ts';
import { aroundPoints, boxSize, round, same, sizeOf, subtract, TOUCH, type Box } from './space.ts';

const px = (v: number) => String(round(v, 0.01));
const by = (v: Vec3) => v.map(px).join('x');
const percent = (part: number, whole: number) => `${Math.round((part / Math.max(whole, 0.01)) * 100)}%`;

/** Corners of every cube where it really is, bone rotations included. */
export class World {
	readonly draft: Draft;
	readonly corners = new Map<string, Vec3[]>();
	constructor(readonly snapshot: Snapshot) {
		this.draft = new Draft(snapshot);
		const bones = boneTransforms(snapshot);
		for (const cube of snapshot.cubes) this.corners.set(cube.uuid, cubeCorners({ ...cube, inflate: 0 }, cubeTransform(snapshot, cube, bones)));
	}
	box(cubes: readonly DraftCube[]): Box | null {
		const points = cubes.flatMap((cube) => this.corners.get(cube.uuid)!);
		return points.length ? aroundPoints(points) : null;
	}
	/** Everything that counts as solid: exported, and not a second skin around something else. */
	get solid(): DraftCube[] {
		return this.draft.cubes.filter((cube) => cube.export && cube.inflate < 0.2);
	}
}

// ---- proportions

export function proportions(snapshot: Snapshot, compare?: string): string {
	const world = new World(snapshot);
	const { draft, solid } = world;
	const whole = world.box(solid);
	if (!whole) return 'There are no cubes yet.';
	const size = boxSize(whole);
	const limits = limitsOf(snapshot);
	const lines = [
		`Whole model: ${by(size)} px (width x height x depth), ${size.map((v) => px(v / BLOCK)).join(' x ')} blocks, ${percent(size[1], PLAYER)} of a player's height.`,
		`Lowest point y ${px(whole.min[1])}${Math.abs(whole.min[1]) > 0.05 && limits.bones ? ` (${whole.min[1] > 0 ? 'above' : 'below'} the ground)` : ''}, highest y ${px(whole.max[1])}. x ${px(whole.min[0])}..${px(whole.max[0])}, z ${px(whole.min[2])}..${px(whole.max[2])}.`,
	];
	const parts = new Map<string, { bulk: number; names: string[] }>();
	for (const { name, cubes } of groups(draft)) {
		const box = world.box(cubes)!;
		const text = `${by(boxSize(box))}, y ${px(box.min[1])}..${px(box.max[1])} (${percent(boxSize(box)[1], size[1])})${cubes.length > 1 ? `, ${cubes.length} cubes` : ''}`;
		// Twins say the same, so they share a line.
		const part = parts.get(text) ?? { bulk: volume(box), names: [] };
		part.names.push(name);
		parts.set(text, part);
	}
	const sorted = [...parts].sort(([, a], [, b]) => b.bulk - a.bulk);
	lines.push('Parts, biggest first (share of the height):', ...sorted.slice(0, 14).map(([text, { names }]) => `  ${names.join(', ')}: ${text}`));
	if (sorted.length > 14) lines.push(`  … ${sorted.length - 14} smaller ones`);

	if (limits.bones || compare) {
		const chosen = compare ? RULER.filter((v) => v.name === compare) : nearest(size, limits.creature);
		if (compare && !chosen.length) throw new ToolError('NOT_FOUND', `The ruler has no "${compare}".`, `It knows: ${RULER.map((v) => v.name).join(', ')}.`);
		const mine = { head: main(draft, /head|skull|face/i), body: main(draft, /body|torso|chest|belly/i), limb: main(draft, /leg|foot|thigh/i) };
		lines.push('Next to vanilla (head height as share of the whole):');
		const show = (name: string, whole: Vec3, head: Vec3 | null, body: Vec3 | null, limb: Vec3 | null, cubes: number) =>
			lines.push(`  ${name}: ${by(whole)}, head ${head ? `${by(head)} (${percent(head[1], whole[1])})` : '?'}, body ${body ? by(body) : '?'}, leg ${limb ? by(limb) : 'none'}, ${cubes} cubes`);
		show('yours', size, mine.head, mine.body, mine.limb, solid.length);
		for (const v of chosen) show(v.name, v.size, v.head, v.body, v.limb, v.cubes);
	}
	// The number and its limit belong to one rule, which also reports it after a change.
	const [much] = review(snapshot, { stage: 'final', rules: ['geo.budget'] }).findings;
	lines.push(much ? `${much.message} ${much.fix}` : `${draft.cubes.filter((cube) => cube.export).length} cubes.`);
	return lines.join('\n');
}
const volume = (box: Box) => boxSize(box).reduce((all, v) => all * Math.max(v, 0.1), 1);

/** Bones with cubes of their own; loose cubes stand for themselves. */
function groups(draft: Draft): { name: string; cubes: DraftCube[] }[] {
	const out = draft.bones.map((bone) => ({ name: bone.name, cubes: draft.childrenOf(bone.uuid).filter((n) => n.kind === 'cube') })).filter((g) => g.cubes.length);
	for (const cube of draft.childrenOf(null)) if (cube.kind === 'cube') out.push({ name: cube.name, cubes: [cube] });
	return out;
}
/** Biggest cube of the part people mean by a word such as head, measured along its own sides. */
function main(draft: Draft, word: RegExp): Vec3 | null {
	const cubes = draft.cubes.filter((cube) => cube.export && cube.inflate < 0.2 && (word.test(cube.name) || word.test(draft.parentOf(cube)?.name ?? '')));
	const sizes = cubes.map(sizeOf).sort((a, b) => b[0] * b[1] * b[2] - a[0] * a[1] * a[2]);
	return sizes[0] ?? null;
}
function nearest(size: Vec3, creature: boolean): Vanilla[] {
	const far = (v: Vanilla) => v.size.reduce((sum, s, i) => sum + Math.abs(Math.log(s / Math.max(size[i], 1))) * (i === 1 ? 1.5 : 1), 0);
	return RULER.filter((v) => !creature || v.name !== 'chest').sort((a, b) => far(a) - far(b)).slice(0, 2);
}

// ---- joints

export function joints(snapshot: Snapshot, only: readonly DraftBone[] | null, draft = new Draft(snapshot)): string {
	if (!snapshot.project.boneRig) return 'Bones are only folders in this format, they do not turn.';
	const good: string[] = [], bad: string[] = [], free: string[] = [], homes: { bone: DraftBone; home?: string }[] = [];
	let fixable = false;
	for (const bone of only ?? draft.bones) {
		const joint = jointOf(draft, bone);
		if (!joint) continue;
		if (!joint.zone || !supports(draft, bone).length) {
			free.push(bone.name);
			continue;
		}
		homes.push({ bone, home: joint.home });
		const off = offJoint(bone.pivot, joint);
		const place = `pivot ${bone.pivot.map(px).join(',')}`;
		if (joint.gap) bad.push(`  ${draft.ref(bone)}: ${place}, but it does not touch ${joint.on} (${px(joint.gap)} px apart)`);
		else if (off > 0) fixable = !!bad.push(`  ${draft.ref(bone)}: ${place} is ${px(off)} px away from where it meets ${joint.on}. Suggested: ${joint.pivot.map(px).join(',')} (${joint.why}${joint.doubt ? `; ${joint.doubt}` : ''})`);
		else good.push(bone.name);
	}
	return [
		bad.length ? `Pivots that are not on a joint:\n${bad.join('\n')}${fixable ? '\nbb_edit with joint: "auto" moves them there.' : ''}` : 'Every pivot sits where its part meets the next one.',
		...misplaced(draft, homes),
		...(good.length ? [`On the joint: ${good.join(', ')}.`] : []),
		...(free.length ? [`Carry the rest or stand alone: ${free.join(', ')}.`] : []),
	].join('\n');
}

// ---- contact

type Vec = Vec3;
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec): Vec | null => {
	const length = Math.hypot(...v);
	return length < 1e-6 ? null : [v[0] / length, v[1] / length, v[2] / length];
};
/** The three directions of a box; a flat side takes the one square to the other two. */
function directions(c: Vec3[]): Vec[] {
	const [z, y, x] = [unit(subtract(c[1], c[0])), unit(subtract(c[2], c[0])), unit(subtract(c[4], c[0]))];
	return [x ?? (y && z && cross(y, z)), y ?? (x && z && cross(z, x)), z ?? (x && y && cross(x, y))].filter((v): v is Vec => !!v);
}
/** Separating axes: positive is the gap between two turned boxes, negative how deep they are inside each other. */
export function separation(a: Vec3[], b: Vec3[]): number {
	const da = directions(a), db = directions(b);
	const axes = [...da, ...db, ...da.flatMap((u) => db.map((v) => unit(cross(u, v))))];
	let most = -Infinity;
	for (const axis of axes) {
		if (!axis) continue;
		let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
		for (const p of a) {
			const d = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
			if (d < a0) a0 = d;
			if (d > a1) a1 = d;
		}
		for (const p of b) {
			const d = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
			if (d < b0) b0 = d;
			if (d > b1) b1 = d;
		}
		most = Math.max(most, a0 - b1, b0 - a1);
	}
	return most;
}
const words = (s: number) => (s > TOUCH ? `${px(s)} px apart` : s < -TOUCH ? `${px(-s)} px inside each other` : 'touching');

export function contact(snapshot: Snapshot, refs: readonly string[]): string {
	const world = new World(snapshot);
	const { draft } = world;
	const cubesOf = (node: DraftNode) => draft.subtree(node).filter((n): n is DraftCube => n.kind === 'cube');
	const between = (a: DraftCube[], b: DraftCube[]) => Math.min(...a.flatMap((x) => b.map((y) => separation(world.corners.get(x.uuid)!, world.corners.get(y.uuid)!))));
	if (!refs.length) return islands(world);
	const nodes = refs.map((ref) => draft.part(ref));
	for (const node of nodes) if (!cubesOf(node).length) throw new ToolError('BAD_INPUT', `${draft.ref(node)} has no cubes to measure.`);
	const lines = nodes.map((node) => {
		const box = world.box(cubesOf(node))!;
		return `${node.name}: ${by(boxSize(box))}, from ${box.min.map(px).join(',')} to ${box.max.map(px).join(',')}`;
	});
	if (nodes.length > 1) {
		for (let i = 0; i < nodes.length; i++) {
			for (let j = i + 1; j < nodes.length; j++) {
				if (draft.inside(nodes[i], nodes[j].uuid) || draft.inside(nodes[j], nodes[i].uuid)) lines.push(`${nodes[i].name} and ${nodes[j].name}: one is part of the other`);
				else lines.push(`${nodes[i].name} and ${nodes[j].name}: ${words(between(cubesOf(nodes[i]), cubesOf(nodes[j])))}`);
			}
		}
		return lines.join('\n');
	}
	const own = cubesOf(nodes[0]);
	const others = draft.cubes.filter((cube) => !own.includes(cube)).map((cube) => ({ cube, s: between(own, [cube]) })).sort((a, b) => a.s - b.s);
	const near = others.filter(({ s }) => s <= TOUCH);
	lines.push(...(near.length ? near.slice(0, 10) : others.slice(0, 2)).map(({ cube, s }) => `  ${cube.name}: ${words(s)}`));
	return lines.join('\n');
}

function islands(world: World): string {
	const { solid } = world;
	if (!solid.length) return 'There are no cubes yet.';
	const boxes = solid.map((cube) => world.corners.get(cube.uuid)!);
	const root = solid.map((_, i) => i);
	const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
	for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) if (find(i) !== find(j) && separation(boxes[i], boxes[j]) <= TOUCH) root[find(j)] = find(i);
	const sets = new Map<number, DraftCube[]>();
	solid.forEach((cube, i) => sets.set(find(i), [...(sets.get(find(i)) ?? []), cube]));
	const sorted = [...sets.values()].sort((a, b) => b.length - a.length);
	if (sorted.length === 1) return `All ${solid.length} cubes hang together.`;
	return [`${sorted.length} separate pieces. The biggest has ${sorted[0].length} cubes. Not connected to it:`, ...sorted.slice(1, 12).map((set) => `  ${set.slice(0, 5).map((c) => c.name).join(', ')}${set.length > 5 ? ` +${set.length - 5}` : ''}`)].join('\n');
}

// ---- symmetry

export function symmetry(snapshot: Snapshot): string {
	const draft = new Draft(snapshot);
	const { plane } = draft;
	const done = new Set<string>();
	const equal: string[] = [], differ: string[] = [], alone: string[] = [], off: string[] = [];
	let centred = 0;
	for (const node of [...draft.bones, ...draft.cubes]) {
		if (done.has(node.uuid)) continue;
		const side = sideOf(draft, node);
		if (!side) {
			const x = middle(draft, node);
			if (node.kind === 'cube' && x !== null && Math.abs(x - plane) > 0.21) off.push(`${node.name} (${px(x - plane)} px)`);
			else centred++;
			continue;
		}
		const twin = twinOf(draft, node);
		if (!twin || twin.kind !== node.kind) {
			// A bone in the middle may well hold something on one side only.
			if (node.kind === 'cube' || draft.solids(node as DraftBone).length) alone.push(node.name);
			continue;
		}
		done.add(node.uuid).add(twin.uuid);
		const wrong = node.kind === 'bone' ? unlike(mirrorPose(node, plane), twin as DraftBone) : unlike(mirrorShape(node, plane), twin as DraftCube);
		const pair = sided(node.name).twin ? `${node.name} / ${twin.name}` : node.name;
		if (wrong.length) differ.push(`${pair}: ${wrong.join(', ')}`);
		else equal.push(sided(node.name).key.replace('*_', '').replace('_*', ''));
	}
	return [
		`Mirror line at x ${plane}. ${centred} parts in the middle, ${equal.length} matching pairs, ${differ.length} pairs that differ, ${alone.length} parts on one side only.`,
		...(differ.length ? [`Pairs that differ:`, ...differ.slice(0, 12).map((line) => `  ${line}`)] : []),
		...(alone.length ? [`On one side only: ${alone.slice(0, 12).join(', ')}${alone.length > 12 ? ` +${alone.length - 12}` : ''}`] : []),
		...(off.length ? [`Nearly in the middle, probably meant to be: ${off.join(', ')}`] : []),
		...(!differ.length && !alone.length && !off.length ? ['Nothing breaks the symmetry yet. One deliberate difference makes a model look made by hand.'] : []),
	].join('\n');
}
function unlike(wanted: object, real: object): string[] {
	return Object.entries(wanted).filter(([key, value]) => {
		const other = (real as Record<string, unknown>)[key];
		return Array.isArray(value) ? !same(value, other as number[], 0.01) : Math.abs(Number(value) - Number(other)) > 0.01;
	}).filter(([key], _i, all) => key !== 'origin' || all.length === 1).map(([key, value]) => `${key} ${show((real as Record<string, unknown>)[key])} instead of ${show(value)}`);
}
const show = (v: unknown) => (Array.isArray(v) ? v.map(px).join(',') : px(Number(v)));
