import type { Clip, Joint, Mat4 } from '../source.ts';
import { det, identity, invert, mul } from './matrix.ts';

/** The nodes of a file, parents before children in `order`, with their matrices at rest in the scene. */
export interface Tree {
	names: string[];
	parents: Int32Array;
	order: number[];
	world: Mat4[];
}
export interface Skin {
	/** Nodes. */
	joints: number[];
	/** Where each joint was, in the space of the vertices, when they were bound to it. */
	bind: Mat4[];
	/** Matrices that may well carry that space into the scene, the likeliest first. */
	guesses: Mat4[];
}
export interface PlacedSkin {
	/** Index into `joints` for each joint of the skin. */
	joint: number[];
	/** From the space of the vertices to the scene, all joints agreeing. */
	whole: Mat4;
	/** Set when they do not agree: one matrix per joint of the skin, to be blended by the weights. */
	each: Mat4[] | null;
}
export interface Rig {
	joints: Joint[];
	/** Node of each joint. */
	nodes: number[];
	skins: PlacedSkin[];
	/** Where a mesh hanging on this node lies at rest, and the joint that carries it (-1: none). */
	place(node: number): { matrix: Mat4; joint: number };
}

const scaleOf = (m: Mat4) => Math.cbrt(Math.abs(det(m))) || 1;
/** 0 for equal matrices, about 1 for a quarter turn, double the size, or a shift as long as the whole skeleton. */
function difference(a: Mat4, b: Mat4, span: number): number {
	const sa = scaleOf(a), sb = scaleOf(b);
	let turn = 0;
	for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) turn = Math.max(turn, Math.abs(a[i] / sa - b[i] / sb));
	return turn + Math.abs(Math.log2(sa / sb)) + Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14]) / span;
}
const SAME = 2e-3;
/** Whether two matrices differ in size, or only by quarter turns and shifts. */
function isSquare(a: Mat4, b: Mat4 = identity()): boolean {
	const back = invert(b), m = back ? mul(back, a) : a, size = scaleOf(m);
	return Math.abs(Math.log2(size)) > 0.01 || [0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => Math.abs(m[i] / size) < 0.02 || Math.abs(m[i] / size) > 0.98);
}

/**
 * The matrix from the space in which a skin was bound to the scene. If the file is saved in its bind pose, all joints
 * give the same one. In a file saved in some other pose they do not, and the likeliest guess is taken.
 */
function toScene(now: Mat4[], bind: Mat4[], guesses: Mat4[]): Mat4 {
	const each = now.map((matrix, i) => {
		const back = invert(bind[i]);
		return back && invert(matrix) && mul(matrix, back);
	}).filter((m) => m !== null);
	if (!each.length) return guesses[0] ?? identity();
	const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
	for (const m of now) for (let k = 0; k < 3; k++) [lo[k], hi[k]] = [Math.min(lo[k], m[12 + k]), Math.max(hi[k], m[12 + k])];
	const span = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || Math.max(1e-6, ...each.map((m) => Math.hypot(m[12], m[13], m[14])));
	const step = Math.ceil(each.length / 64);
	for (const candidate of [...guesses, ...each.filter((_, i) => i % step === 0)]) {
		let agree = 0;
		for (const m of each) if (difference(candidate, m, span) < SAME) agree++;
		// Joints also agree when only the root is posed. That shows as a crooked turn, while a change of axes is square.
		if (agree * 2 >= each.length && (guesses.includes(candidate) || isSquare(candidate, guesses[0]))) return candidate;
	}
	let best = guesses[0] ?? each[0], least = Infinity;
	for (const guess of guesses) {
		// A joint can be anywhere in its pose, so one far off counts no more than one turned round.
		const sum = each.reduce((total, m) => total + Math.min(2, difference(guess, m, span)), 0);
		if (sum < least * 0.99) [best, least] = [guess, sum];
	}
	return best;
}

/** `moving`: nodes that clips move. Those that carry meshes become joints too. */
export function makeRig(tree: Tree, skins: Skin[], moving: Set<number>, meshes: Set<number>): Rig {
	const { parents, order, world, names } = tree;
	const rests = new Map<number, Mat4>();
	const wholes = skins.map((skin) => {
		const whole = toScene(skin.joints.map((node) => world[node]), skin.bind, skin.guesses);
		skin.joints.forEach((node, i) => {
			if (!rests.has(node)) rests.set(node, mul(whole, skin.bind[i]));
		});
		return whole;
	});
	const carries = new Uint8Array(names.length);
	for (let i = order.length - 1; i >= 0; i--) {
		const node = order[i];
		if (meshes.has(node)) carries[node] = 1;
		if (carries[node] && parents[node] >= 0) carries[parents[node]] = 1;
	}
	const joints: Joint[] = [], nodes: number[] = [];
	/** The joint a node is, or the nearest one above it. */
	const holder = new Int32Array(names.length).fill(-1);
	/** How the nearest joint above differs at rest from the scene as saved. */
	const offset = (joint: number, node: number): Mat4 => {
		const back = joint < 0 ? null : invert(world[nodes[joint]]);
		return back ? mul(mul(joints[joint].rest, back), world[node]) : world[node];
	};
	for (const node of order) {
		const parent = parents[node] < 0 ? -1 : holder[parents[node]];
		holder[node] = parent;
		const rest = rests.get(node) ?? (moving.has(node) && carries[node] ? offset(parent, node) : null);
		if (!rest || joints.length > 0xffff) continue;
		holder[node] = joints.push({ name: names[node], parent, rest }) - 1;
		nodes.push(node);
	}
	return {
		joints,
		nodes,
		skins: skins.map((skin, s) => {
			const span = Math.max(1e-6, ...skin.joints.map((node) => Math.hypot(world[node][12] - wholes[s][12], world[node][13] - wholes[s][13], world[node][14] - wholes[s][14])));
			const joint = skin.joints.map((node) => holder[node]);
			const each = joint.map((j, i) => {
				const back = invert(skin.bind[i]);
				return j >= 0 && back ? mul(joints[j].rest, back) : wholes[s];
			});
			return { joint, whole: wholes[s], each: each.every((m) => difference(m, wholes[s], span) < SAME) ? null : each };
		}),
		place: (node) => ({ matrix: offset(holder[node], node), joint: holder[node] }),
	};
}

/** `worldsAt` gives the matrices of all nodes in the scene at a time counted from the clip's own start. */
export const makeClip = (name: string, length: number, nodes: number[], worldsAt: (seconds: number) => Mat4[]): Clip => ({
	name,
	length,
	sample(seconds) {
		const worlds = worldsAt(Math.max(0, Math.min(length, seconds)));
		return nodes.map((node) => worlds[node]);
	},
});

/**
 * Degrees by which all clips start turned against the resting model, 0 when they do not agree on one. Some programs keep
 * the rest pose lying down and let every clip stand it up.
 */
export function leaning(joints: Joint[], clips: Clip[], up: 'x' | 'y' | 'z'): number {
	if (joints.length < 3 || !clips.length) return 0;
	// Limbs point anywhere, so only the trunk counts: the joints nearest to the root come first.
	const trunk = joints.slice(0, Math.ceil(joints.length / 4));
	const k = 'xyz'.indexOf(up), angles = clips.slice(0, 20).map((clip) => {
		const now = clip.sample(0), sum = [0, 0, 0];
		trunk.forEach(({ rest }, i) => {
			const back = invert(rest), turn = back && mul(now[i], back);
			const size = turn && Math.hypot(turn[k * 4], turn[k * 4 + 1], turn[k * 4 + 2]);
			if (size) for (let a = 0; a < 3; a++) sum[a] += turn[k * 4 + a] / size;
		});
		const length = Math.hypot(...sum);
		return length > trunk.length * 0.7 ? (Math.acos(Math.max(-1, Math.min(1, sum[k] / length))) * 180) / Math.PI : 0;
	});
	const least = Math.min(...angles);
	return least > 60 ? Math.round(least) : 0;
}

/** Parents before children. null when the nodes form a loop. */
export function orderOf(parents: Int32Array): number[] | null {
	const children: number[][] = Array.from(parents, () => []);
	const order: number[] = [];
	parents.forEach((parent, node) => (parent < 0 ? order : children[parent]).push(node));
	for (let i = 0; i < order.length; i++) for (const child of children[order[i]]) order.push(child);
	return order.length === parents.length ? order : null;
}
