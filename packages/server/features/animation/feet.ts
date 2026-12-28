import { add, apply, multiply, rotation, subtract, type Cube, type Matrix, type Ref, type Vec3 } from '@bbmcp/contract';
import type { Curve } from './keys.ts';
import { around, between, direction, invert, length, type Rig } from './space.ts';
import { SUB, type Stage } from './stage.ts';

/** Pixels over which a straight knee softens. */
const SOFT = 1.2;

export type Knee = 'forward' | 'back';
export interface Leg {
	bone: Ref;
	/** Shin, when the leg has a knee. */
	lower?: Ref;
	knee: 1 | -1;
	/** Middle of the sole in editor coordinates. */
	sole: Vec3;
	foot: Cube[];
	/** Length of the sole from heel to toe. */
	depth: number;
	/** Hip to sole. */
	reach: number;
	/** Rest position of the sole in the world, and the height of its lowest corner. */
	ground: Vec3;
	floor: number;
}

export function legOf(rig: Rig, bone: Ref, knee: Knee = 'forward'): Leg | null {
	const cubes = rig.cubes(bone);
	if (!cubes.length) return null;
	const low = Math.min(...cubes.flatMap((cube) => rig.corners(cube).map((p) => p[1])));
	const foot = cubes.filter((cube) => Math.min(...rig.corners(cube).map((p) => p[1])) < low + 0.01);
	const points = foot.flatMap((cube) => rig.corners(cube));
	const middle = (i: number) => (Math.min(...points.map((p) => p[i])) + Math.max(...points.map((p) => p[i]))) / 2;
	const sole: Vec3 = [middle(0), low, middle(2)];
	const own = rig.cubes(bone, false);
	const lower = own.some((cube) => foot.includes(cube)) || !own.length ? undefined : rig.children(bone).find((child) => rig.cubes(child.ref).some((cube) => foot.includes(cube)))?.ref;
	const world = rig.world(foot[0].parent);
	return {
		depth: Math.max(...points.map((p) => p[2])) - Math.min(...points.map((p) => p[2])),
		bone, lower, knee: knee === 'forward' ? 1 : -1, sole, foot,
		reach: length(subtract(sole, rig.bone(bone).pivot)),
		ground: apply(world, sole),
		floor: lowest(rig, foot, world),
	};
}
/** The way of nature: on four legs the front knees point forward and the hocks behind them back, as on a horse or a dog. Every other body has knees that point forward. */
export function kneesOf(rig: Rig, legs: Ref[]): Map<Ref, Knee> {
	const at = legs.map((bone) => ({ bone, z: apply(rig.world(bone), rig.bone(bone).pivot)[2] })).sort((a, b) => a.z - b.z);
	const four = at.length === 4 && at[2].z - at[1].z > 1;
	return new Map(at.map(({ bone }, i) => [bone, four && i > 1 ? 'back' : 'forward']));
}
function lowest(rig: Rig, cubes: Cube[], world: Matrix): number {
	return Math.min(...cubes.flatMap((cube) => rig.corners(cube).map((p) => apply(world, p)[1])));
}

/**
 * Turns and shifts a leg so that its sole follows `path` (an offset from where it stands at rest), whatever the body
 * above it does. Straight Minecraft legs slide up into the body when the way is short; legs with a knee bend.
 * Returns how far the leg had to be pulled out of its hip, per sample.
 */
export function plant(stage: Stage, leg: Leg, path: Curve): number[] {
	const { rig } = stage;
	const { bone, lower, sole, foot, knee } = leg;
	const { pivot, parent } = rig.bone(bone);
	const rest = rig.turn(bone, undefined);
	const out = stage.at(bone);
	const shin = lower ? stage.at(lower) : null;
	const holder = foot[0].parent!;
	const pulls: number[] = [];
	for (let s = 0; s < stage.count; s++) {
		const pose = stage.pose(s);
		const above = rig.world(parent, pose);
		const down = invert(above);
		const offset = path(s / SUB);
		const goal = add(leg.ground, offset);
		let way = subtract(apply(down, goal), pivot);
		let arm = direction(rest, subtract(sole, pivot));
		if (lower && shin) {
			const joint = rig.bone(lower);
			const a = length(subtract(joint.pivot, pivot)), b = length(subtract(sole, joint.pivot));
			const straight = length(arm), short = Math.max(0, straight - length(way));
			// A straight knee snaps by 15 degrees when the hip drops a tenth of a pixel. The first bit slides into the hip instead.
			const bent = (short * short) / (short + SOFT);
			const angle = (d: number) => Math.acos(Math.min(1, Math.max(-1, (a * a + b * b - d * d) / (2 * a * b))));
			const bend = angle(straight) - angle(Math.max(straight - bent, Math.abs(a - b) + 0.05));
			const turn = multiply(around([1, 0, 0], -knee * bend), rotation(joint.rotation, rig.order));
			shin[s].rotation = rig.offsetFor(lower, turn);
			arm = direction(rest, add(subtract(joint.pivot, pivot), direction(turn, subtract(sole, joint.pivot))));
		}
		// A turned box stands on its edge, so the leg slides up until its lowest corner touches the floor.
		for (let round = 0; round < 3; round++) {
			// The turn puts the sole at the right place seen from above; what is left is height, and that is a slide, not a kick.
			const level = Math.hypot(way[0], way[2]), size = length(arm), reachable = Math.min(1, (size * 0.96) / Math.max(level, 1e-6));
			const aim: Vec3 = [way[0] * reachable, 0, way[2] * reachable];
			aim[1] = Math.sign(arm[1] || -1) * Math.sqrt(size * size - aim[0] ** 2 - aim[2] ** 2);
			const { axis, angle } = between(arm, aim);
			const swing = around(axis, angle);
			out[s].rotation = rig.offsetFor(bone, multiply(swing, rest), out[Math.max(0, s - 1)].rotation);
			const left = subtract(way, direction(swing, arm));
			out[s].position = left;
			pulls[s] = -left[1];
			const gap = lowest(rig, foot, rig.world(holder, pose)) - (leg.floor + offset[1]);
			if (Math.abs(gap) < 0.002) break;
			goal[1] -= gap;
			way = subtract(apply(down, goal), pivot);
		}
	}
	for (const ref of [bone, lower]) {
		if (!ref) continue;
		stage.seal(ref);
		stage.touch(ref, 'rotation');
	}
	stage.touch(bone, 'position');
	return pulls;
}
