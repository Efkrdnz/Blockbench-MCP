import { add, apply, multiply, subtract, type Matrix, type Ref, type Vec3 } from '@bbmcp/contract';
import { giveWay, wallsFor } from './collide.ts';
import { around, axisAngle, between, direction, dot, invert, length, times } from './space.ts';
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
	/** Bones it does not go through. Left out: everything it does not touch at rest. Empty: none. */
	avoid?: Ref[];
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
 * A wide sheet hangs from its whole upper edge, not from a nail: it swings to and fro, but hardly turns in its own plane, or one corner would dig into the
 * floor while the other rises. Its normal, and how much of that turn is left.
 */
function sheetOf(stage: Stage, bone: Ref, centre: Vec3): { normal: Vec3; share: number } | null {
	const { rig } = stage, points = rig.cubes(bone, false).flatMap((cube) => rig.corners(cube));
	if (!points.length) return null;
	const size = [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i])) - Math.min(...points.map((p) => p[i])));
	const way = subtract(centre, rig.bone(bone).pivot).map(Math.abs), hang = way.indexOf(Math.max(...way));
	const [wide, thin] = [0, 1, 2].filter((i) => i !== hang).sort((a, b) => size[b] - size[a]);
	const share = 0.5 * (size[hang] / Math.max(size[wide], 1e-6)) ** 2;
	return share < 1 && size[thin] < size[wide] / 2 ? { normal: [0, 1, 2].map((i) => Number(i === thin)) as Vec3, share } : null;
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
	const floor = Math.min(0, ...rig.snapshot.cubes.filter((cube) => cube.visible && cube.parent).flatMap((cube) => rig.corners(cube).map((p) => apply(rig.world(cube.parent), p)[1])));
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
		const sheet = sheetOf(stage, bone, centre);
		const asked = offsets.map(({ rotation }) => [...rotation] as Vec3);
		const pull = (s: number) => {
			const own = rig.turn(bone, { ...offsets[s], rotation: asked[s] });
			return { own, ...between(direction(own, subtract(centre, pivot)), subtract(apply(invert(parents[s]), path[s]), add(pivot, offsets[s].position))) };
		};
		// In a wild swing everything would hang at its limit and flip from one side to the other. Then the whole answer gets smaller and keeps its shape.
		const wildest = Math.max(...path.map((_p, s) => pull(s).angle)) * plan.amount, calm = Math.min(1, (2 * limit) / Math.max(wildest, 1e-6));
		const turn = (most: number) => {
			for (let s = 0; s < stage.count; s++) {
				let { own, axis, angle } = pull(s);
				if (sheet) {
					const normal = direction(own, sheet.normal), swing = times(axis, angle / (length(axis) || 1)), flat = subtract(swing, times(normal, dot(swing, normal) * (1 - sheet.share)));
					angle = length(flat);
					axis = angle > 1e-6 ? times(flat, 1 / angle) : [1, 0, 0];
				}
				const fade = !returns ? 1 : Math.min(1, (stage.length - s / SUB) / settle);
				const eased = most * Math.tanh((angle * plan.amount * calm) / most) * fade * fade * (3 - 2 * fade);
				offsets[s].rotation = rig.offsetFor(bone, multiply(around(axis, eased), own), offsets[s].rotation);
			}
		};
		turn(limit);
		// What it would pass through pushes it aside. More than once, because the first push may lead into the next box.
		const walls = wallsFor(rig, bone, plan.bones, plan.avoid), points = plan.avoid?.length === 0 ? [] : rig.cubes(bone, false).flatMap((cube) => rig.corners(cube));
		const free = path.map((p) => [...p] as Vec3), pushed = path.map((): Vec3 => [0, 0, 0]);
		let given = false;
		for (let round = 0; round < 3 && (walls.length || points.length); round++) {
			const push = giveWay(stage, bone, walls, centre, floor, points);
			if (!push) break;
			given = true;
			push.forEach((by, s) => {
				pushed[s] = add(pushed[s], times(by, 1 / Math.max(0.3, plan.amount * calm)));
				path[s] = add(free[s], pushed[s]);
			});
			turn(limit);
		}
		if (!given) return finish(bone);
		// Between two boxes, or behind a leg that goes farther than its limit lets it, it would be thrown to and fro. Then it gives way less: a corner in a leg is seen by few, a flap by all.
		const fastest = () => Math.max(...offsets.slice(SUB).map(({ rotation }, s) => length(subtract(rotation, offsets[s].rotation))));
		const pushedOut = fastest();
		path.splice(0, path.length, ...free);
		turn(limit);
		const calmly = Math.max(14, 1.5 * fastest());
		for (const share of pushedOut <= calmly ? [1] : [0.6, 0.35, 0.15, 0]) {
			free.forEach((p, s) => (path[s] = add(p, times(pushed[s], share))));
			turn(limit);
			if (fastest() <= calmly) break;
		}
		finish(bone);
	});
	function finish(bone: Ref): void {
		stage.seal(bone);
		stage.touch(bone, 'rotation');
	}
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
