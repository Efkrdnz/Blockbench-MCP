import { apply, boneTransforms, cubeTransform, IDENTITY, multiply, ToolError, type Cube, type Matrix, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { ancestry } from '../vision/scene.ts';

/** Turns and moves only, so the inverse is the turn read the other way round. */
export function inverse(m: Matrix): Matrix {
	const turn = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
	const at = [0, 1, 2].map((r) => -(turn[r * 3] * m[3] + turn[r * 3 + 1] * m[7] + turn[r * 3 + 2] * m[11]));
	return [turn[0], turn[1], turn[2], at[0], turn[3], turn[4], turn[5], at[1], turn[6], turn[7], turn[8], at[2]];
}

export interface Solid {
	name: string;
	/** From the space of the effect into the straight box. */
	into: Matrix;
	out: Matrix;
	min: Vec3;
	max: Vec3;
}
/** What the effect plays on, and everything else it must not cut through, in the space of the bone that will hold it. */
export interface Body {
	/** The parts that carry the effect. */
	own: Solid[];
	all: Solid[];
	/** Around `own`. */
	min: Vec3;
	max: Vec3;
	/** Bone that holds the effect, or null. */
	bone: Ref | null;
	/** From the space of that bone into the model. */
	world: Matrix;
}
export const cornersOf = ({ min, max, out }: Solid): Vec3[] => Array.from({ length: 8 }, (_, i) => apply(out, [i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]]));

export function measure(snapshot: Snapshot, around: readonly string[] | undefined, bone: Ref | null | undefined): Body {
	const above = ancestry(snapshot), bones = boneTransforms(snapshot);
	const flat = (cube: Cube) => cube.to.some((v, i) => v - cube.from[i] + 2 * cube.inflate < 0.05);
	const solids = snapshot.cubes.filter((cube) => !flat(cube));
	const chosen = around ? pick(snapshot, around) : [];
	const thick = chosen.filter((cube) => !flat(cube));
	if (around && !thick.length) throw new ToolError('BAD_INPUT', `${around.join(', ')}: ${chosen.length ? 'only flat planes' : 'no cubes'}, so there is no body to fit the effect to.`, 'Name cubes with thickness, or give at and size.');
	const chains = thick.map((cube) => above(cube.parent));
	const holder = bone !== undefined ? bone : chains.length ? (chains[0].find((ref) => chains.every((chain) => chain.includes(ref))) ?? null) : null;
	const world = (snapshot.project.boneRig && holder && bones.get(holder)) || IDENTITY, back = inverse(world);
	const solid = (cube: Cube): Solid => {
		const out = multiply(back, cubeTransform(snapshot, cube, bones));
		return { name: cube.name, out, into: inverse(out), min: cube.from.map((v) => v - cube.inflate) as Vec3, max: cube.to.map((v) => v + cube.inflate) as Vec3 };
	};
	const all = solids.map(solid), own = thick.map(solid), points = own.flatMap(cornersOf);
	return {
		own, all, bone: holder, world,
		min: [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i]))) as Vec3,
		max: [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i]))) as Vec3,
	};
}

/** Handles, names, patterns; a bone stands for everything in it. */
function pick(snapshot: Snapshot, wanted: readonly string[]): Cube[] {
	const above = ancestry(snapshot), out = new Set<Cube>();
	for (const word of wanted) {
		const pattern = new RegExp(`^${word.split('*').map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
		const fits = (node: { name: string; ref: Ref }) => pattern.test(node.name) || node.ref === word;
		const bones = snapshot.bones.filter(fits).map(({ ref }) => ref);
		const found = snapshot.cubes.filter((cube) => fits(cube) || above(cube.parent).some((ref) => bones.includes(ref)));
		if (!found.length) throw new ToolError('NOT_FOUND', `No cube or bone matches "${word}".`, 'Call bb_context for the current names.');
		for (const cube of found) out.add(cube);
	}
	return [...out];
}

export const inside = (solids: readonly Solid[], point: Vec3, grow = 0): boolean =>
	solids.some(({ into, min, max }) => {
		const p = apply(into, point);
		return p[0] > min[0] - grow && p[0] < max[0] + grow && p[1] > min[1] - grow && p[1] < max[1] + grow && p[2] > min[2] - grow && p[2] < max[2] + grow;
	});

/** Whether a line through the point along an axis meets the body: its shadow in that direction. */
export function shadow(solids: readonly Solid[], point: Vec3, way: Vec3): boolean {
	return solids.some(({ into, min, max }) => {
		const p = apply(into, point), q = apply(into, [point[0] + way[0], point[1] + way[1], point[2] + way[2]]);
		let [near, far] = [-Infinity, Infinity];
		for (const i of [0, 1, 2]) {
			const d = q[i] - p[i];
			if (Math.abs(d) < 1e-6) {
				if (p[i] <= min[i] || p[i] >= max[i]) return false;
				continue;
			}
			const [a, b] = [(min[i] - p[i]) / d, (max[i] - p[i]) / d];
			near = Math.max(near, Math.min(a, b));
			far = Math.min(far, Math.max(a, b));
		}
		return far - near > 1e-3;
	});
}
