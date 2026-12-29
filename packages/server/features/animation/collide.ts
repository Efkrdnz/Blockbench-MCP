import { add, apply, multiply, negate, rotation, subtract, translation, type Matrix, type Ref, type Vec3 } from '@bbmcp/contract';
import { direction, dot, invert, length, times, type Rig } from './space.ts';
import { SUB, type Stage } from './stage.ts';

/** A side of a box that something hangs in front of at rest. It stays on that side. */
interface Wall {
	bone: Ref | null;
	/** World to box at rest, box to its bone. */
	box: Matrix;
	half: Vec3;
	axis: 0 | 1 | 2;
	sign: 1 | -1;
	/** Point of the loose part, seen from its bone. */
	point: Vec3;
	/** How close it already is. */
	gap: number;
}

/** A push is felt this many samples early and late, and fades over so many. Shorter, and cloth in front of a knee flaps like a shutter. */
const HOLD = SUB * 2, EDGE = SUB * 3;
const REACH = /arm(?!o)|hand|wing|weapon|sword|hammer|axe|shield|staff|kol/i;
/** What a loose bone could run into, judged by where it hangs at rest. */
export function wallsFor(rig: Rig, bone: Ref, chain: readonly Ref[], avoid: readonly Ref[] | undefined): Wall[] {
	if (avoid && !avoid.length) return [];
	const own = rig.cubes(bone, false);
	if (!own.length) return [];
	// An arm that swings under a cloak would throw it over the shoulder. Who wants that names it.
	const allowed = avoid && new Set(avoid.flatMap((ref) => rig.inside(ref)));
	const loose = new Set(rig.inside(chain[0]));
	const reaching = new Set(allowed ? [] : rig.snapshot.bones.filter(({ name }) => REACH.test(name)).flatMap(({ ref }) => rig.inside(ref)));
	const { pivot } = rig.bone(bone), home = rig.world(bone);
	const corners = own.flatMap((cube) => rig.corners(cube));
	const reach = Math.max(...corners.map((p) => length(subtract(p, pivot))));
	// The far end and the middle of every box: what sits at the joint cannot get out of the way anyway.
	const points = [...corners, ...own.map((cube) => times(corners.length ? rig.corners(cube).reduce((sum, p) => add(sum, p), [0, 0, 0] as Vec3) : [0, 0, 0], 1 / 8))].filter((p) => length(subtract(p, pivot)) > reach * 0.4);
	const walls: Wall[] = [];
	for (const cube of rig.snapshot.cubes) {
		if (!cube.visible || !cube.parent || loose.has(cube.parent) || (allowed ? !allowed.has(cube.parent) : reaching.has(cube.parent))) continue;
		const size = subtract(cube.to, cube.from), half = times(size, 0.5) as Vec3;
		// Drawn planes and thin trim are no obstacle.
		if (Math.min(...size) < 0.5) continue;
		const centre = add(cube.from, half);
		const turned = multiply(multiply(translation(cube.origin), rotation(cube.rotation, rig.order)), translation(negate(cube.origin)));
		const box = multiply(turned, translation(centre));
		const inside = invert(multiply(rig.world(cube.parent), box));
		for (const point of points) {
			const at = apply(inside, apply(home, point));
			const gaps = at.map((v, i) => Math.abs(v) - half[i]), gap = Math.max(...gaps);
			// Already in it at rest: that is how it was built. Far away: it will not get there.
			if (gap < -0.05 || gap > reach * 1.2) continue;
			// The root of a tail between two thighs, a cloth that lies on a leg: every step would kick it.
			if (!allowed && gap < 0.75) continue;
			const axis = gaps.indexOf(gap) as 0 | 1 | 2;
			walls.push({ bone: cube.parent, box, half, axis, sign: at[axis] < 0 ? -1 : 1, point, gap: Math.max(0, gap) });
		}
	}
	return walls;
}

/**
 * How far the weight of a loose bone has to move so that no point of it is inside a box or under the floor, for every sample. Early and late enough that it
 * gives way instead of being kicked.
 */
export function giveWay(stage: Stage, bone: Ref, walls: Wall[], centre: Vec3, floor: number, points: Vec3[]): Vec3[] | null {
	const { rig } = stage, { pivot } = rig.bone(bone);
	const out: Vec3[] = [];
	let any = false;
	for (let s = 0; s < stage.count; s++) {
		const pose = stage.pose(s), world = rig.world(bone, pose), hinge = apply(world, pivot), far = length(subtract(apply(world, centre), hinge));
		let push: Vec3 = [0, 0, 0];
		const want = (point: Vec3, by: Vec3) => {
			// It hangs on a hinge: along its own length nothing can give way.
			const way = subtract(point, hinge), arm = Math.max(1, length(way)), along = times(way, dot(by, way) / Math.max(dot(way, way), 1e-6)), aside = subtract(by, along);
			if (length(aside) < 0.5 * length(by)) return;
			const share = times(aside, Math.min(3, far / arm));
			// The strongest push in each direction counts, not their sum.
			push = push.map((v, i) => (Math.abs(share[i]) > Math.abs(v) ? share[i] : v)) as Vec3;
			any = true;
		};
		const boxes = new Map<Wall['box'], { to: Matrix; from: Matrix }>();
		for (const { bone: parent, box, half, axis, sign, point } of walls) {
			let space = boxes.get(box);
			if (!space) {
				const to = multiply(rig.world(parent, pose), box);
				boxes.set(box, (space = { to, from: invert(to) }));
			}
			const at = apply(world, point), p = apply(space.from, at);
			if (p.some((v, i) => Math.abs(v) >= half[i] - 0.02)) continue;
			const normal: Vec3 = [0, 0, 0];
			normal[axis] = sign * (half[axis] - sign * p[axis] + 0.1);
			want(at, direction(space.to, normal));
		}
		for (const point of points) {
			const at = apply(world, point);
			if (at[1] < floor - 0.02) want(at, [0, floor - at[1] + 0.05, 0]);
		}
		out[s] = push;
	}
	if (!any) return null;
	const last = stage.count - 1, index = (s: number) => (stage.loop ? ((s % last) + last) % last : Math.min(last, Math.max(0, s)));
	// The strongest push nearby, then a soft edge.
	const wide = out.map((_v, s) => {
		let best: Vec3 = [0, 0, 0];
		for (let k = -HOLD; k <= HOLD; k++) if (dot(out[index(s + k)], out[index(s + k)]) > dot(best, best)) best = out[index(s + k)];
		return best;
	});
	return wide.map((_v, s) => {
		const sum: Vec3 = [0, 0, 0];
		let all = 0;
		for (let k = -EDGE; k <= EDGE; k++) {
			const weight = 1 + Math.cos((Math.PI * k) / (EDGE + 1));
			all += weight;
			wide[index(s + k)].forEach((v, i) => (sum[i] += v * weight));
		}
		return times(sum, 1 / all);
	});
}
