import { apply, ToolError, type Ref } from '@bbmcp/contract';
import { spine, trunkOf } from './body.ts';
import { flatFoot, legOf, plant, tiltOf, type Knee, type Leg } from './feet.ts';
import type { Curve } from './keys.ts';
import { round } from './keys.ts';
import type { Rig } from './space.ts';
import { SUB, type Stage } from './stage.ts';

export type Gait = 'biped' | 'trot' | 'walk' | 'pace' | 'bound';
export interface WalkPlan {
	gait?: Gait;
	legs: { bone: Ref; phase?: number; knee?: Knee }[];
	body?: Ref;
	stride?: number;
	/** Blocks per tick. Decides the stride. */
	speed?: number;
	lift?: number;
	bob?: number;
	sway?: number;
	roll?: number;
	yaw?: number;
	arms: { bone: Ref; amount: number }[];
	uneven?: number;
	backwards?: boolean;
	/** Pixels the body rides lower than the stride asks for. */
	crouch?: number;
	/** Bones of the trunk above the hips. Left out: found by their names. */
	spine?: Ref[];
	/** Bones with a movement of their own, which the trunk's wave leaves alone. */
	taken?: Set<Ref>;
}

const TAU = Math.PI * 2;
const frac = (x: number) => x - Math.floor(x);
/** Share of the cycle a foot stays down. */
const DUTY: Record<Gait, number> = { biped: 0.56, trot: 0.53, walk: 0.68, pace: 0.55, bound: 0.4 };
/** When each foot lands: left back, left front, right back, right front. The small offsets keep pairs from landing as one. */
const LANDS: Record<Exclude<Gait, 'biped'>, [number, number, number, number]> = {
	trot: [0.5, 0.03, 0, 0.53],
	walk: [0, 0.25, 0.5, 0.75],
	pace: [0, 0.05, 0.5, 0.55],
	bound: [0, 0.48, 0.07, 0.56],
};

export interface WalkReport {
	gait: Gait;
	stride: number;
	/** What legs of this length do by themselves. */
	natural: number;
	/** Ground covered in one cycle, in blocks. */
	blocks: number;
	lands: { bone: Ref; tick: number; lifts: number }[];
	dropped: number;
	pulled: { bone: Ref; by: number }[];
	legs: Leg[];
	body: Ref;
	/** Bones of the trunk that move with the steps. */
	trunk: Ref[];
	/** Puts the feet back in their places after something above them has changed. */
	replant(): void;
}

/**
 * How far a foot travels on the ground, and with a speed also how many ticks a cycle takes. Fast entities first step quicker, then further.
 * With `ticks` given only the stride is left to choose.
 */
export function steps(legs: Leg[], plan: Pick<WalkPlan, 'gait' | 'stride' | 'speed'>, ticks?: number): { gait: Gait; stride: number; natural: number; ticks?: number } {
	const gait = plan.gait ?? (legs.length === 2 ? 'biped' : 'trot');
	const reach = Math.min(...legs.map((leg) => leg.reach));
	// A long flat foot shovels the ground when it swings far. One with an ankle stays level, and only the leg above it swings.
	const easy = (leg: Leg) => (leg.ankle ? leg.span * 0.85 : flatFoot(leg) ? leg.reach * Math.min(0.62, (0.5 * leg.reach) / leg.depth) * (leg.lower ? 0.7 : 1) : Infinity);
	const natural = round(Math.min(reach * 0.95, ...legs.map(easy)), 1);
	if (!plan.speed) return { gait, natural, stride: plan.stride ?? natural, ticks };
	const perTick = plan.speed * 16 * DUTY[gait];
	if (ticks === undefined) {
		// A hurry stretches a plain leg. A flat foot would tip, and a leg above an ankle already swings as far as it can.
		const own = (plan.stride ?? natural) / perTick, stretch = legs.some(flatFoot) ? 1.1 : 1.25;
		// An even number: half a cycle later the other side lands on a tick too.
		ticks = Math.min(80, Math.max(6, plan.stride ? 2 * Math.round(own / 2) : 2 * Math.floor(Math.max(own, Math.min(16, own * stretch)) / 2)));
	}
	return { gait, natural, stride: round(perTick * ticks, 2), ticks };
}

/** Share of a leg's length that a body with knees rides lower. */
const KNEES = 0.05;
/** Share of the swing after which a foot only sinks and moves with the ground. */
const SET_DOWN = 0.86;
/** Height of a foot in the air: up quickly, highest before the middle, set down softly. A foot that drops at full speed kicks the knee straight. */
export const rise = (w: number) => Math.sin(Math.PI * w ** 0.8) ** 1.9;
const ease = (x: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, x)))) / 2;
/** From the ankle to the toes. */
const forefoot = (leg: Leg) => Math.max(1, leg.tip[2] - (leg.ground[2] - leg.depth / 2));
/**
 * Pitch of a foot over a cycle, toes up positive: level while it carries, the heel leaves first, the toes come up before it lands. How far the heel
 * rises is what the leg lacks at the end of the stride and a little more, so a long paw on a short leg barely tips.
 */
function footRoll(leg: Leg, stride: number, duty: number): (u: number) => number {
	const off = Math.min(22, Math.max(6, Math.asin(Math.min(1, (Math.hypot(leg.span, stride / 2) - leg.span + 0.08 * leg.reach) / forefoot(leg))) * 57.3)), up = off / 2;
	return (u) => {
		if (u < duty) return -off * ease((u / duty - 0.7) / 0.3);
		const w = (u - duty) / (1 - duty);
		return w < 0.7 ? -off + (off + up) * ease(w / 0.7) : up * (1 - ease((w - 0.7) / 0.3));
	};
}

/** Lowest common parent of the legs: moving it moves everything the legs carry. */
export function carrier(rig: Rig, legs: Pick<Leg, 'bone'>[]): Ref {
	const chains = legs.map((leg) => rig.ancestors(leg.bone));
	const shared = chains[0].find((ref) => chains.every((chain) => chain.includes(ref)));
	if (!shared) throw new ToolError('BAD_INPUT', 'The legs have no common parent bone, so nothing can carry the weight.', 'Pass walk.body, or put the legs under one root bone.');
	return shared;
}

export function walkers(rig: Rig, plan: WalkPlan['legs']): Leg[] {
	const legs = plan.map(({ bone, knee }) => {
		const leg = legOf(rig, bone, knee);
		if (!leg) throw new ToolError('BAD_INPUT', `${bone} contains no visible cube, so it has no foot.`);
		return leg;
	});
	if (legs.length < 2) throw new ToolError('BAD_INPUT', 'A walk needs at least two legs.', 'Pass walk.legs with the bones that hold the legs.');
	return legs;
}

/**
 * One walk cycle on the spot. Feet are planned first: on the floor they move back at one constant speed, in the air
 * they swing forward and start slowing down before they land. The body then sinks after each landing and rises over
 * the standing leg, and the legs are solved so that the feet stay where they were planned.
 */
export function walk(stage: Stage, plan: WalkPlan): WalkReport {
	const { rig, length: ticks } = stage;
	if (!stage.loop) throw new ToolError('BAD_INPUT', 'A walk has to be a loop.', 'Set loop to "loop". One clip is one full cycle: every foot lands once.');
	const legs = walkers(rig, plan.legs);
	const { gait, stride, natural } = steps(legs, plan, ticks);
	const duty = DUTY[gait];
	const x = (leg: Leg) => leg.ground[0], z = (leg: Leg) => leg.ground[2];
	const middle = legs.reduce((sum, leg) => sum + z(leg), 0) / legs.length;
	const phases = legs.map((leg, i) => {
		const own = plan.legs[i].phase;
		if (own !== undefined) return own;
		const right = x(leg) > 0;
		if (gait === 'biped') return right ? 0.5 : 0;
		if (legs.length === 4) return LANDS[gait][(right ? 2 : 0) + (z(leg) < middle ? 1 : 0)];
		// Six or eight legs: neighbours take turns, both sides opposed.
		const row = legs.filter((other) => x(other) > 0 === right && z(other) < z(leg)).length;
		return frac((right ? 0.5 : 0) + row * 0.5 + row * 0.04);
	});
	const reach = Math.min(...legs.map((leg) => leg.reach));
	const lift = plan.lift ?? Math.max(1, round(reach * 0.22, 1));
	const uneven = plan.uneven ?? 0;
	const way = plan.backwards ? -1 : 1;

	const cycleAt = (leg: Leg, i: number, t: number) => frac(t / ticks - phases[i] - (x(leg) > 0 ? uneven * 0.08 : 0) + 1e-9);
	const pitches = legs.map((leg, i) => {
		const pitch = footRoll(leg, stride, duty);
		// Backwards the same happens the other way round: toes land first.
		return (t: number) => pitch(way < 0 ? frac(duty - cycleAt(leg, i, t)) : cycleAt(leg, i, t));
	});
	const paths = legs.map((leg, i): Curve => {
		const weak = x(leg) > 0 ? 1 - uneven : 1;
		return (t) => {
			const u = cycleAt(leg, i, t);
			if (u < duty) return [0, 0, way * stride * (u / duty - 0.5)];
			const w = (u - duty) / (1 - duty);
			// Leaves the ground at the speed of the ground and has that speed again a little before it lands, so it neither brakes against the floor nor stamps.
			const slope = (stride * (1 - duty)) / duty, x = Math.min(1, w / SET_DOWN);
			const [from, to, pull] = [0.5 * stride, -0.5 * stride - slope * (1 - SET_DOWN), slope * SET_DOWN];
			const at = w < SET_DOWN ? (2 * x ** 3 - 3 * x * x + 1) * from + (x ** 3 - 2 * x * x + x) * pull + (3 * x * x - 2 * x ** 3) * to + (x ** 3 - x * x) * pull : to + slope * (w - SET_DOWN);
			const high = lift * weak * rise(w);
			// Toes that hang down have the ankle up already.
			const hangs = leg.ankle ? forefoot(leg) * Math.sin(Math.max(0, -pitches[i](t)) / 57.3) : 0;
			return [0, Math.max(0.35 * high, high - hangs), way * at];
		};
	});

	const tilts = legs.map((leg, i): Curve => {
		const own = tiltOf(stage, leg);
		return (t) => {
			const [x, y, z] = own(t);
			return [x + pitches[i](t), y, z];
		};
	});

	const body = plan.body ?? carrier(rig, legs);
	const first = phases[legs.findIndex((leg) => x(leg) <= 0)] ?? phases[0];
	const beats = gait === 'bound' ? 1 : 2;
	const bob = plan.bob ?? Math.min(0.9, Math.max(0.3, reach * 0.06));
	const upright = gait === 'biped';
	const sway = plan.sway ?? (upright || gait === 'walk' ? Math.min(0.8, reach * 0.05) : 0.15);
	const roll = plan.roll ?? (upright ? 2.5 : 1.5), yaw = plan.yaw ?? (upright ? 4 : 1.5);
	/** Falls quickly onto the foot, rises slowly: 1 at the deepest point, just after a landing. */
	const sink = (t: number) => {
		const a = TAU * beats * (t / ticks - first - 0.11);
		return Math.cos(a + 0.45 * Math.sin(a));
	};
	const side = (t: number, early = 0) => Math.cos(TAU * (t / ticks - first - duty / 2 + early));
	let drop = 0;
	const position: Curve = (t) => [-sway * side(t), -bob * sink(t) - drop, 0];
	stage.add(body, 'position', position);
	stage.add(body, 'rotation', (t) => [-(gait === 'bound' ? 4 : 1) * sink(t - 1), -yaw * Math.cos(TAU * (t / ticks - first)), -roll * side(t, 0.04)]);
	for (const { bone, amount } of plan.arms) {
		const right = apply(rig.world(bone), rig.bone(bone).pivot)[0] > 0;
		const phase = first + (right ? 0.5 : 0) + 0.06;
		stage.add(bone, 'rotation', (t) => {
			const c = Math.cos(TAU * (t / ticks - phase));
			// Arms reach further forward than back.
			return [amount * (-c * 0.95 + 0.12), 0, 0];
		});
	}

	const trunk = trunkOf(rig, body), bones = plan.spine ?? trunk.torso;
	const moved = plan.spine && !plan.spine.length ? [] : spine(stage, { bones, neck: plan.spine ? undefined : trunk.neck, amount: 1, taken: plan.taken ?? new Set() }, { upright, yaw, roll, middle, beat: (t) => t / ticks - first, sink });

	const solve = () => legs.map((leg, i) => plant(stage, leg, paths[i], tilts[i]).reduce((most, pull, s) => (frac(s / SUB / ticks - phases[i]) < duty ? Math.max(most, pull) : most), 0));
	let pulls = solve();
	const carried = legs.every((leg) => rig.ancestors(leg.bone).includes(body));
	// Nobody walks on straight knees: with a little bend in reserve they never snap. A long foot without an ankle would tip with every bend.
	const spare = plan.crouch ?? Math.max(0, ...legs.map((leg) => (leg.lower && (leg.ankle || !flatFoot(leg)) ? KNEES * leg.span : 0)));
	if (carried && Math.max(...pulls) + spare > 0.1) {
		// The stride may also be longer than the legs reach from this height: real bodies ride lower then.
		drop = Math.min(Math.max(0, ...pulls) + spare, reach * (plan.crouch ? 0.5 : 0.2));
		const offsets = stage.at(body);
		for (const offset of offsets) offset.position[1] -= drop;
		pulls = solve();
	}
	return {
		gait, stride, natural, body, legs, trunk: moved, replant: () => void solve(),
		blocks: round(stride / duty / 16, 3),
		lands: legs.map((leg, i) => ({ bone: leg.bone, tick: Math.round(frac(phases[i]) * ticks) % ticks, lifts: Math.round(frac(phases[i] + duty) * ticks) % ticks })),
		dropped: round(drop, 2),
		pulled: legs.map((leg, i) => ({ bone: leg.bone, by: round(pulls[i], 2) })).filter(({ by }) => by > 0.5),
	};
}

/** Legs by name, the topmost bone of each: `left_leg`, `leg_front_right`, `hind_paw`. */
export function findLegs(rig: Rig): Ref[] {
	const named = rig.snapshot.bones.filter((bone) => /leg|paw|hoof|foot(?!er)|bacak/i.test(bone.name) && rig.cubes(bone.ref).length);
	return named.filter((bone) => !rig.ancestors(bone.ref).some((ref) => named.some((other) => other.ref === ref))).map((bone) => bone.ref);
}
