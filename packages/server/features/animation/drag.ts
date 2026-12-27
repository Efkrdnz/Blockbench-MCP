import { add, apply, multiply, subtract, type Matrix, type Ref, type Vec3 } from '@bbmcp/contract';
import { around, axisAngle, between, direction, invert, length, times } from './space.ts';
import { SUB, type Stage } from './stage.ts';

export interface DragPlan {
	/** From the root of the chain to its tip. */
	bones: Ref[];
	/** Ticks the first bone trails behind what pulls it. */
	lag: number;
	/** 0 comes to rest at once, 1 swings on for a while. */
	bounce: number;
	/** Share of the physical result that is used. */
	amount: number;
	/** Degrees no bone goes beyond. */
	max: number;
}

/**
 * Where the weight of a part sits. The direction comes from its cubes, the distance is at least half the chain: a link
 * two pixels long would otherwise spin like a propeller whenever its pivot moves by one.
 */
function weight(stage: Stage, bone: Ref, chain: number): Vec3 {
	const { rig } = stage;
	const { pivot } = rig.bone(bone);
	const points = rig.cubes(bone, false).flatMap((cube) => rig.corners(cube));
	const all = points.length ? points : rig.cubes(bone).flatMap((cube) => rig.corners(cube));
	const next = rig.children(bone)[0];
	const centre: Vec3 = all.length ? times(all.reduce((sum, p) => add(sum, p), [0, 0, 0] as Vec3), 1 / all.length) : (next?.pivot ?? add(pivot, [0, -4, 0]));
	const way = subtract(centre, pivot), far = length(way);
	return far < 0.5 ? add(pivot, [0, -Math.max(4, chain / 2), 0]) : add(pivot, times(way, Math.max(far * 2, chain / 2, 3) / far));
}

/**
 * Loose parts. Each bone's weight hangs on a damped spring to the place where the skeleton wants it, and lives in the
 * world, not in its parent: it stays behind when the body starts, passes it when the body stops, then settles.
 * Turning, stepping and falling all pull on it, without a key being written for any of them.
 * `returns`: a one-shot clip hands over in the pose its keys ask for.
 */
export function drag(stage: Stage, plan: DragPlan, returns: boolean): void {
	const { rig } = stage;
	const chain = rig.radius(plan.bones[0]);
	plan.bones.forEach((bone, link) => {
		const { pivot, parent } = rig.bone(bone);
		const centre = weight(stage, bone, chain);
		const offsets = stage.at(bone);
		const parents: Matrix[] = [], goals: Vec3[] = [];
		for (let s = 0; s < stage.count; s++) {
			const pose = stage.pose(s);
			parents[s] = rig.world(parent, pose);
			goals[s] = apply(multiply(parents[s], rig.local(bone, offsets[s])), centre);
		}
		const damping = 1.1 - 0.85 * plan.bounce;
		// A spring damped against the air trails a steady movement by 2 * damping / frequency.
		const pace = (2 * damping) / Math.max(0.25, plan.lag * (1 + link * 0.12));
		const dt = 1 / SUB / 2;
		let at = [...goals[0]] as Vec3, speed: Vec3 = [0, 0, 0];
		const path: Vec3[] = [];
		const steps = stage.count - 1;
		for (let cycle = 0; cycle < (stage.loop ? 12 : 1); cycle++) {
			const from = [...at];
			path[0] = [...at];
			for (let s = 0; s < steps; s++) {
				for (let half = 0; half < 2; half++) {
					const f = (half + 1) / 2;
					for (let i = 0; i < 3; i++) {
						const goal = goals[s][i] + (goals[s + 1][i] - goals[s][i]) * f;
						speed[i] += (pace * pace * (goal - at[i]) - 2 * damping * pace * speed[i]) * dt;
						at[i] += speed[i] * dt;
					}
				}
				path[s + 1] = [...at];
			}
			// A loop has arrived when one more round changes nothing.
			if (stage.loop && cycle > 0 && Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]) < 1e-3) break;
		}
		if (stage.loop) path[steps] = [...path[0]];
		const limit = (plan.max * Math.PI) / 180;
		const settle = Math.min(4, stage.length / 4);
		for (let s = 0; s < stage.count; s++) {
			const hinge = add(pivot, offsets[s].position);
			const own = rig.turn(bone, offsets[s]);
			const wanted = direction(own, subtract(centre, pivot));
			const { axis, angle } = between(wanted, subtract(apply(invert(parents[s]), path[s]), hinge));
			const fade = !returns ? 1 : Math.min(1, (stage.length - s / SUB) / settle);
			const eased = limit * Math.tanh((angle * plan.amount) / limit) * fade * fade * (3 - 2 * fade);
			offsets[s].rotation = rig.offsetFor(bone, multiply(around(axis, eased), own), offsets[s].rotation);
		}
		stage.seal(bone);
		stage.touch(bone, 'rotation');
	});
}

/** Lets a bone keep its direction in the world while its parents turn. 1 holds it perfectly, which looks like a drone. */
export function steady(stage: Stage, bone: Ref, amount: number, late: number): void {
	const { rig } = stage;
	const { parent } = rig.bone(bone);
	const offsets = stage.at(bone);
	const calm = rig.world(parent);
	const result = offsets.map((offset, s) => {
		const then = stage.loop ? (s - late * SUB + (stage.count - 1) * 4) % (stage.count - 1) : Math.max(0, s - late * SUB);
		const moved = multiply(invert(rig.world(parent, stage.pose(Math.round(then)))), calm);
		const { axis, angle } = axisAngle(moved);
		return rig.offsetFor(bone, multiply(around(axis, angle * amount), rig.turn(bone, offset)), offset.rotation);
	});
	result.forEach((turn, s) => (offsets[s].rotation = turn));
	stage.seal(bone);
	stage.touch(bone, 'rotation');
}
