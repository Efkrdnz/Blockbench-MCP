import {
	apply, boneTransforms, cubeCorners, cubeTransform, rotation, subtract,
	type Animation, type Matrix, type Motion, type MotionFrame, type Ref, type Snapshot, type Vec3,
} from '@bbmcp/contract';
import { ancestry } from './scene.ts';

/** How one bone moves by itself, not counting what the bones above it do. */
export interface Lane {
	ref: Ref;
	name: string;
	/** Ticks with a key. */
	keys: number[];
	/** Way of the bone's far end between sampled frame i and i+1, in px per tick. */
	speed: number[];
	/** Fastest part. */
	peak: number;
	peakAt: number;
	/** Sum of all ways, px. */
	travel: number;
	/** World position of the far end at every sampled frame. */
	trail: Vec3[];
}

const distance = (a: Vec3, b: Vec3) => Math.hypot(...subtract(a, b));

export function lanes(snapshot: Snapshot, clip: Animation, motion: Motion): Lane[] {
	const above = ancestry(snapshot);
	const rest = boneTransforms({ ...snapshot, bones: snapshot.bones.map((bone) => ({ ...bone, rotation: [0, 0, 0] })) });
	const corners = snapshot.cubes.map((cube) => ({ bones: above(cube.parent), points: cubeCorners(cube, cubeTransform(snapshot, cube, rest)) }));
	const worlds = motion.frames.map((frame) => boneTransforms(snapshot, frame));
	const pivots = new Map(snapshot.bones.map((bone) => [bone.ref, bone.pivot]));

	return snapshot.bones.flatMap((bone): Lane[] => {
		const home: Pose = { position: subtract(bone.pivot, (bone.parent && pivots.get(bone.parent)) || [0, 0, 0]), rotation: bone.rotation, scale: [1, 1, 1] };
		const poses = motion.frames.map((frame) => frame.bones[bone.ref] ?? home);
		// The far end: of the bone's own cubes, or else of whatever hangs on it.
		const own = corners.filter(({ bones }) => bones[0] === bone.ref), inside = corners.filter(({ bones }) => bones.includes(bone.ref));
		const points = (own.length ? own : inside).flatMap((c) => c.points);
		const tip = points.reduce<Vec3>((best, p) => (distance(p, bone.pivot) > distance(best, bone.pivot) + 1e-6 ? p : best), bone.pivot);
		const reach = Math.max(1, distance(tip, bone.pivot));
		const speed: number[] = [];
		for (let i = 1; i < poses.length; i++) {
			const step = motion.frames[i].t - motion.frames[i - 1].t || 1;
			speed.push(way(poses[i - 1], poses[i], reach, snapshot.project.eulerOrder) / step);
		}
		const peak = Math.max(0, ...speed);
		if (peak < 1e-3) return [];
		const tracks = clip.tracks.filter((track) => track.bone === bone.ref);
		return [{
			ref: bone.ref, name: bone.name, speed, peak, peakAt: motion.frames[speed.indexOf(peak)].t,
			keys: [...new Set(tracks.flatMap((track) => track.keys.map((key) => key.t)))].sort((a, b) => a - b),
			travel: speed.reduce((sum, v, i) => sum + v * (motion.frames[i + 1].t - motion.frames[i].t), 0),
			trail: worlds.map((world) => apply(world.get(bone.ref)!, tip)),
		}];
	});
}

interface Pose {
	position: Vec3;
	rotation: Vec3;
	scale: Vec3;
}
function way(a: Pose, b: Pose, reach: number, order: 'XYZ' | 'ZYX'): number {
	const [m, n] = [rotation(a.rotation, order), rotation(b.rotation, order)];
	const trace = [0, 1, 2, 4, 5, 6, 8, 9, 10].reduce((sum, i) => sum + (m as Matrix)[i] * (n as Matrix)[i], 0);
	const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
	return (angle < 1e-6 ? 0 : angle) * reach + distance(a.position, b.position) + distance(a.scale, b.scale) * reach;
}

/** Lowest point of the visible model at every sampled frame. */
export function lowest(snapshot: Snapshot, frames: readonly MotionFrame[]): number[] {
	return frames.map((frame) => {
		const bones = boneTransforms(snapshot, frame);
		return Math.min(...snapshot.cubes.filter((cube) => cube.visible).flatMap((cube) => cubeCorners(cube, cubeTransform(snapshot, cube, bones)).map((p) => p[1])));
	});
}
/** Largest distance any corner travels between two poses. */
export function gap(snapshot: Snapshot, a: MotionFrame, b: MotionFrame): number {
	const [first, second] = [a, b].map((frame) => boneTransforms(snapshot, frame));
	return Math.max(0, ...snapshot.cubes.filter((cube) => cube.visible).flatMap((cube) => {
		const [p, q] = [first, second].map((bones) => cubeCorners(cube, cubeTransform(snapshot, cube, bones)));
		return p.map((corner, i) => distance(corner, q[i]));
	}));
}

/**
 * The moments that tell the most: every key pose first, then the middle of whatever stretch has the most movement.
 * Evenly spaced frames would miss the peak of a fast strike.
 */
export function tellingFrames(times: readonly number[], keys: readonly number[], all: readonly Lane[], count: number, loop: boolean): number[] {
	const last = times.length - 1;
	if (last <= 0) return [0];
	const total = [0];
	for (let i = 0; i < last; i++) total.push(total[i] + all.reduce((sum, lane) => sum + lane.speed[i] * (times[i + 1] - times[i]), 0) + 1e-3);
	const nearest = (t: number) => times.reduce((best, time, i) => (Math.abs(time - t) < Math.abs(times[best] - t) ? i : best), 0);
	// The end of a loop is its beginning.
	const end = loop && last > 1 ? last - 1 : last;
	const picked = new Set([0, ...keys.map(nearest).filter((i) => i <= end)]);
	if (!loop) picked.add(last);
	const sorted = () => [...picked].sort((a, b) => a - b);
	while (picked.size > count) {
		const list = sorted();
		let worst = -1, least = Infinity;
		for (let k = 1; k < list.length - (loop ? 0 : 1); k++) {
			const way = Math.min(total[list[k]] - total[list[k - 1]], total[list[k + 1] ?? last] - total[list[k]]);
			if (way < least) [worst, least] = [list[k], way];
		}
		if (worst < 0) break;
		picked.delete(worst);
	}
	while (picked.size < count) {
		const list = [...sorted(), ...(loop ? [last] : [])];
		let best = -1, most = 0;
		for (let k = 1; k < list.length; k++) {
			if (list[k] - list[k - 1] < 2) continue;
			const way = total[list[k]] - total[list[k - 1]];
			if (way > most) [best, most] = [Math.round((list[k] + list[k - 1]) / 2), way];
		}
		if (best < 0 || picked.has(best)) break;
		picked.add(best);
	}
	return sorted();
}
