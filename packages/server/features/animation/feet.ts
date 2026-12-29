import { add, apply, multiply, rotation, subtract, type Cube, type Matrix, type Ref, type Vec3 } from '@bbmcp/contract';
import type { Curve } from './keys.ts';
import { around, between, direction, invert, length, turnOnly, type Pose, type Rig } from './space.ts';
import { SUB, type Stage } from './stage.ts';

/** Pixels over which a straight knee softens. */
const SOFT = 1;

export type Knee = 'forward' | 'back';
export interface Leg {
	bone: Ref;
	/** Shin, when the leg has a knee. */
	lower?: Ref;
	/** Foot, when it is a bone of its own. It stays level while the leg turns. */
	ankle?: Ref;
	knee: 1 | -1;
	/** Middle of the sole in editor coordinates. */
	sole: Vec3;
	foot: Cube[];
	/** Length of the sole from heel to toe. */
	depth: number;
	/** Hip to sole. */
	reach: number;
	/** What the leg itself brings to its place, the ankle or else the sole: at rest in the world, seen from the bone above it, and how far from the hip. */
	tip: Vec3;
	end: Vec3;
	span: number;
	/** Rest position of the sole in the world, and the height of its lowest corner. */
	ground: Vec3;
	floor: number;
}

const FOOT = /foot(?!er)|feet|paw|hoof|talon|toe|ankle|ayak/i, SHIN = /shin|knee|calf|lower|thigh/i;
/**
 * The bone that turns the sole alone: by its name, or because its joint sits in the lowest third of the leg. Something of the leg has to be above it,
 * or it is the leg.
 */
function ankleOf(rig: Rig, bone: Ref, foot: Cube[], low: number): Ref | undefined {
	const line = (ref: Ref) => [ref, ...rig.ancestors(ref)];
	const holder = line(foot[0].parent!).find((ref) => foot.every((cube) => line(cube.parent!).includes(ref)))!;
	const chain = line(holder);
	const below = chain.slice(0, Math.max(0, chain.indexOf(bone))).reverse();
	const height = (ref: Ref) => (rig.bone(ref).pivot[1] - low) / (rig.bone(bone).pivot[1] - low || 1);
	const found = below.find((ref) => FOOT.test(rig.bone(ref).name) && height(ref) < 0.6) ?? below.slice(-1).find((ref) => !SHIN.test(rig.bone(ref).name) && height(ref) < 0.34);
	return found && rig.cubes(bone).length > rig.cubes(found).length ? found : undefined;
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
	const ankle = ankleOf(rig, bone, foot, low);
	const child = own.some((cube) => foot.includes(cube)) || !own.length ? undefined : rig.children(bone).find((child) => rig.cubes(child.ref).some((cube) => foot.includes(cube)))?.ref;
	const lower = child === ankle ? undefined : child;
	const world = rig.world(foot[0].parent), ground = apply(world, sole);
	const { pivot } = rig.bone(bone), above = ankle && rig.bone(ankle).parent;
	const tip = above ? apply(rig.world(above), rig.bone(ankle!).pivot) : ground;
	return {
		depth: Math.max(...points.map((p) => p[2])) - Math.min(...points.map((p) => p[2])),
		bone, lower, ankle, knee: knee === 'forward' ? 1 : -1, sole, foot, ground, tip,
		reach: length(subtract(sole, pivot)),
		// Bones between the two may be turned at rest.
		end: ankle ? apply(invert(rig.world(lower ?? bone)), tip) : sole,
		span: ankle ? length(subtract(tip, apply(rig.world(bone), pivot))) : length(subtract(sole, pivot)),
		floor: lowest(points, world),
	};
}
/** A sole so long that a tilt shows: a boot, a paw. The end of a plain Minecraft leg is none. */
export const flatFoot = (leg: Leg) => !!leg.ankle || leg.depth > leg.reach / 2;
/** Corners of the sole's boxes in a pose. */
export const soleAt = (rig: Rig, leg: Leg, pose?: Pose): Vec3[] => {
	const worlds = new Map([...new Set(leg.foot.map((cube) => cube.parent!))].map((ref) => [ref, rig.world(ref, pose)]));
	return leg.foot.flatMap((cube) => rig.corners(cube).map((p) => apply(worlds.get(cube.parent!)!, p)));
};
/**
 * Which way each knee points. A leg that is bent at rest says so itself. Otherwise nature does: every body on two legs has knees that point forward. On four
 * legs a joint high in the leg is an elbow in front, which points back, and a knee behind, which points forward. One low in the leg is a wrist or a hock.
 */
export function kneesOf(rig: Rig, legs: Ref[]): Map<Ref, Knee> {
	const at = legs.map((bone) => ({ bone, z: apply(rig.world(bone), rig.bone(bone).pivot)[2] })).sort((a, b) => a.z - b.z);
	const four = at.length === 4 && at[2].z - at[1].z > 1;
	return new Map(at.map(({ bone }, i): [Ref, Knee] => {
		const leg = legOf(rig, bone);
		if (!leg?.lower) return [bone, 'forward'];
		const hip = apply(rig.world(bone), rig.bone(bone).pivot), knee = apply(rig.world(bone), rig.bone(leg.lower).pivot), share = (hip[1] - knee[1]) / (hip[1] - leg.tip[1] || 1);
		const off = knee[2] - (hip[2] + (leg.tip[2] - hip[2]) * share);
		if (Math.abs(off) > Math.max(0.4, 0.05 * leg.reach)) return [bone, off < 0 ? 'forward' : 'back'];
		const high = (knee[1] - leg.floor) / (hip[1] - leg.floor || 1) > 0.55;
		return [bone, four && high === i < 2 ? 'back' : 'forward'];
	}));
}
function lowest(points: Vec3[], world: Matrix): number {
	return Math.min(...points.map((p) => apply(world, p)[1]));
}

/** Turns that poses and waves already gave the foot. They tilt it on the floor instead of getting lost. Copied, because planting writes over them. */
export function tiltOf(stage: Stage, leg: Leg): Curve {
	if (!leg.ankle) return () => [0, 0, 0];
	const list = stage.at(leg.ankle).map(({ rotation }) => [...rotation] as Vec3);
	return (t) => list[Math.min(list.length - 1, Math.round(t * SUB))];
}

/**
 * Turns and shifts a leg so that its sole follows `path` (an offset from where it stands at rest), whatever the body
 * above it does. Straight Minecraft legs slide up into the body when the way is short; legs with a knee bend.
 * A foot with a bone of its own stays level but for `tilt`, in degrees, and then stands on its toes or its heel.
 * Returns how far the leg had to be pulled out of its hip, per sample.
 */
export function plant(stage: Stage, leg: Leg, path: Curve, tilt: Curve = tiltOf(stage, leg)): number[] {
	const { rig } = stage;
	const { bone, lower, ankle, end, foot, knee } = leg;
	const { pivot, parent } = rig.bone(bone);
	const rest = rig.turn(bone, undefined);
	const out = stage.at(bone);
	const shin = lower ? stage.at(lower) : null, flat = ankle ? stage.at(ankle) : null;
	const holder = foot[0].parent!, points = foot.flatMap((cube) => rig.corners(cube));
	const home = ankle ? turnOnly(rig.world(ankle)) : null, corners = soleAt(rig, leg);
	const [toe, heel] = [Math.min, Math.max].map((most) => most(...corners.map((p) => p[2])));
	const pulls: number[] = [];
	for (let s = 0; s < stage.count; s++) {
		const pose = stage.pose(s);
		const above = rig.world(parent, pose);
		const down = invert(above);
		const offset = path(s / SUB);
		const angles = tilt(s / SUB), lean = rotation(angles, rig.order);
		const goal = add(leg.tip, offset);
		if (ankle) {
			// It rolls over the edge it stands on, and that edge stays where the sole was sent.
			const edge: Vec3 = [leg.ground[0], leg.floor, angles[0] < 0 ? toe : heel];
			const turned = add(add(edge, offset), direction(lean, subtract(leg.tip, edge)));
			const under = Math.min(...corners.map((p) => direction(lean, subtract(p, leg.tip))[1]));
			goal.splice(0, 3, turned[0], leg.floor + offset[1] - under, turned[2]);
		}
		let way = subtract(apply(down, goal), pivot);
		let arm = direction(rest, subtract(end, pivot));
		if (lower && shin) {
			const joint = rig.bone(lower);
			const a = length(subtract(joint.pivot, pivot)), b = length(subtract(end, joint.pivot));
			const straight = length(add(subtract(joint.pivot, pivot), direction(rig.turn(lower, undefined), subtract(end, joint.pivot)))), short = Math.max(0, straight - length(way));
			// A straight knee snaps by 15 degrees when the hip drops a tenth of a pixel. The first bit slides into the hip instead.
			const bent = short ** 4 / (short ** 3 + SOFT ** 3 || 1);
			const angle = (d: number) => Math.acos(Math.min(1, Math.max(-1, (a * a + b * b - d * d) / (2 * a * b))));
			const bend = angle(straight) - angle(Math.max(straight - bent, Math.abs(a - b) + 0.05));
			const turn = multiply(around([1, 0, 0], -knee * bend), rotation(joint.rotation, rig.order));
			shin[s].rotation = rig.offsetFor(lower, turn);
			arm = direction(rest, add(subtract(joint.pivot, pivot), direction(turn, subtract(end, joint.pivot))));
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
			if (ankle) break;
			const gap = lowest(points, rig.world(holder, pose)) - (leg.floor + offset[1]);
			if (Math.abs(gap) < 0.002) break;
			goal[1] -= gap;
			way = subtract(apply(down, goal), pivot);
		}
		if (ankle && flat && home) {
			const carried = invert(turnOnly(rig.world(rig.bone(ankle).parent, pose)));
			flat[s].rotation = rig.offsetFor(ankle, multiply(carried, multiply(lean, home)), flat[Math.max(0, s - 1)].rotation);
		}
	}
	for (const ref of [bone, lower, ankle]) {
		if (!ref) continue;
		stage.seal(ref);
		stage.touch(ref, 'rotation');
	}
	stage.touch(bone, 'position');
	return pulls;
}
