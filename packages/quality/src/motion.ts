import type { Animation, Bone, Key, Motion, MotionFrame, Ref, Snapshot, Vec3 } from './contract.ts';
import { apply, boneTransforms, cubeCorners, cubeTransform } from './contract.ts';
import type { CubeFacts, Facts } from './facts.ts';

export type ClipKind = 'attack' | 'walk' | 'idle' | 'other';
export interface BoneMotion {
	bone: Bone;
	/** Degrees per axis away from the rest pose, one entry per frame. */
	turn: Vec3[];
	/** Pixels away from the rest pose. */
	shift: Vec3[];
	/** Way travelled in each step, in pixels at the tip of the bone's own cubes (rotation and position together). */
	speed: number[];
	/** Sum of `speed`. */
	way: number;
}
export interface ClipFacts {
	clip: Animation;
	kind: ClipKind;
	motion?: Motion;
	/** Bones that visibly move. */
	moving: BoneMotion[];
	/** Tracks that contain at least two different values. */
	tracks: Animation['tracks'];
}

export function clipKind(name: string): ClipKind {
	const n = name.toLowerCase();
	if (/attack|melee|maul|lunge|bite|strike|slam|smash|swing|slash|stab|punch|kick|claw|headbutt|ram|swipe|chop|pounce|hit\b/.test(n)) return 'attack';
	if (/walk|run|sprint|trot|gallop|crawl|stride/.test(n)) return 'walk';
	if (/idle|breath|stand$|rest|hover/.test(n)) return 'idle';
	return 'other';
}

export function clipFacts(facts: Facts, clip: Animation): ClipFacts {
	const { snapshot } = facts;
	const motion = snapshot.motion?.find((m) => m.animation === clip.ref);
	const moving: BoneMotion[] = [];
	if (motion && motion.frames.length > 1) {
		for (const bone of snapshot.bones) {
			if (!motion.frames.some((frame) => frame.bones[bone.ref])) continue;
			const rest = restOf(snapshot, bone);
			const poses = motion.frames.map((frame) => frame.bones[bone.ref] ?? rest);
			const turn = poses.map((p) => p.rotation.map((v, i) => v - rest.rotation[i]) as Vec3);
			const shift = poses.map((p) => p.position.map((v, i) => v - rest.position[i]) as Vec3);
			const arm = reach(facts, bone);
			const speed = turn.slice(1).map((r, i) => {
				const angle = Math.hypot(r[0] - turn[i][0], r[1] - turn[i][1], r[2] - turn[i][2]) * (Math.PI / 180) * arm;
				return angle + Math.hypot(shift[i + 1][0] - shift[i][0], shift[i + 1][1] - shift[i][1], shift[i + 1][2] - shift[i][2]);
			});
			const way = speed.reduce((a, b) => a + b, 0);
			if (way > 0.3) moving.push({ bone, turn, shift, speed, way });
		}
	}
	return { clip, kind: clipKind(clip.name), motion, moving, tracks: clip.tracks.filter(({ keys }) => keys.some((key) => JSON.stringify(key.v) !== JSON.stringify(keys[0].v) || (key.post && JSON.stringify(key.post) !== JSON.stringify(key.v)) || key.v.some((v) => typeof v === 'string'))) };
}
export function restOf(snapshot: Snapshot, bone: Bone): MotionFrame['bones'][Ref] {
	const parent = bone.parent && snapshot.bones.find((b) => b.ref === bone.parent);
	return { position: bone.pivot.map((v, i) => v - (parent ? parent.pivot[i] : 0)) as Vec3, rotation: bone.rotation, scale: [1, 1, 1] };
}
/** Distance from the pivot to the farthest corner of what hangs on the bone, at least 1. */
function reach(facts: Facts, bone: Bone): number {
	const own = facts.inBone.get(bone.ref) ?? [];
	let most = 1;
	for (const { cube } of own) for (let i = 0; i < 8; i++) {
		const corner = [i & 4 ? cube.from[0] : cube.to[0], i & 2 ? cube.from[1] : cube.to[1], i & 1 ? cube.from[2] : cube.to[2]];
		most = Math.max(most, Math.hypot(...corner.map((v, k) => v - bone.pivot[k])));
	}
	return most;
}

/** Way of a bone's far end through the world, one point per frame: a hammer that hardly turns in the hand still swings with the arm. */
export function farEnd(facts: Facts, motion: Motion, bone: Bone): Vec3[] {
	const held = (ref: Ref | null): boolean => !!ref && (ref === bone.ref || held(facts.bones.get(ref)?.parent ?? null));
	const own = facts.inBone.get(bone.ref) ?? [], cubes = own.length ? own : facts.cubes.filter(({ cube }) => held(cube.parent));
	const rest = boneTransforms(facts.snapshot), hinge = apply(rest.get(bone.ref)!, bone.pivot);
	const corners = cubes.flatMap(({ cube }) => cubeCorners(cube, cubeTransform(facts.snapshot, cube, rest)).map((at, i) => ({ cube, i, far: Math.hypot(...at.map((v, k) => v - hinge[k])) })));
	const tip = corners.reduce<(typeof corners)[number] | null>((best, corner) => (best && best.far >= corner.far ? best : corner), null);
	return motion.frames.map((frame) => {
		const bones = boneTransforms(facts.snapshot, frame);
		return tip ? cubeCorners(tip.cube, cubeTransform(facts.snapshot, tip.cube, bones))[tip.i] : apply(bones.get(bone.ref)!, bone.pivot);
	});
}

/** Key times apart from the first and last moment of the clip. */
export function innerTimes(clip: Animation, keys: readonly Key[]): number[] {
	return keys.map((key) => key.t).filter((t) => t > 0.01 && t < clip.length - 0.01);
}
/** Share of the moving bones whose keys sit on exactly the same ticks as those of the largest group. */
export function twins(c: ClipFacts): { share: number; bones: Ref[]; times: number[]; groups: number } | null {
	const byBone = new Map<Ref, Set<number>>();
	for (const track of c.tracks) {
		const times = innerTimes(c.clip, track.keys).map((t) => Math.round(t * 10) / 10);
		if (times.length) byBone.set(track.bone, new Set([...(byBone.get(track.bone) ?? []), ...times]));
	}
	if (byBone.size < 4) return null;
	const groups = new Map<string, Ref[]>();
	for (const [bone, times] of byBone) {
		const key = [...times].sort((a, b) => a - b).join();
		groups.set(key, [...(groups.get(key) ?? []), bone]);
	}
	const [times, bones] = [...groups].sort((a, b) => b[1].length - a[1].length)[0];
	return { share: bones.length / byBone.size, bones, times: times.split(',').map(Number), groups: groups.size };
}
/** How many of the moving bones speed up and slow down in the same moments. */
export function inStep(c: ClipFacts): number | null {
	if (c.moving.length < 4) return null;
	const curves = c.moving.map((m) => m.speed);
	let pairs = 0, same = 0;
	for (let i = 0; i < curves.length; i++) for (let j = i + 1; j < curves.length; j++) {
		pairs++;
		if (correlation(curves[i], curves[j]) > 0.97) same++;
	}
	return same / pairs;
}
export function correlation(a: readonly number[], b: readonly number[]): number {
	const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
	let ab = 0, aa = 0, bb = 0;
	for (let i = 0; i < n; i++) {
		ab += (a[i] - ma) * (b[i] - mb);
		aa += (a[i] - ma) ** 2;
		bb += (b[i] - mb) ** 2;
	}
	return aa > 1e-9 && bb > 1e-9 ? ab / Math.sqrt(aa * bb) : aa <= 1e-9 && bb <= 1e-9 ? 1 : 0;
}

/** World corners of a cube in a posed frame. */
export function posed(facts: Facts, frame: MotionFrame): { matrices: Map<CubeFacts, ReturnType<typeof cubeTransform>> } {
	const bones = boneTransforms(facts.snapshot, frame);
	return { matrices: new Map(facts.cubes.map((cube) => [cube, cubeTransform(facts.snapshot, cube.cube, bones)])) };
}
export function lowest(cube: CubeFacts, matrix: ReturnType<typeof cubeTransform>): Vec3 {
	return cubeCorners(cube.cube, matrix).reduce((low, corner) => (corner[1] < low[1] ? corner : low));
}

/** Parts that trail, blink or carry. They can be the fastest thing in a clip without being what hits. */
const LOOSE = /^(tail|ears?|mane|hair|fur|fern|moss|lea(f|ves)|crest|whiskers?|cloth|cape|cloak|scarf|belt|straps?|feathers?|antennae?|eyes?|lids?|brows?)$/;
const LEG = /^(legs?|foot|feet|paws?|hoof|hooves|shins?|toes?|calf|thighs?|knees?)$/;
const KICK = /kick|stomp|trample|stamp|paw|claw|swipe|pounce|foot|leg/;
/** `leftEar_01` is an ear, a forearm is not. */
const words = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
export interface Mover {
	bone: Pick<Bone, 'ref' | 'name'>;
	/** How far it moves its own far end when it is fastest. */
	power: number;
}
/**
 * The bone that carries the blow, and everything it hangs on, root first. Ears and tails whip around faster than the head they sit on, and legs only
 * follow the body, so they count only when the clip is named after them. Of the rest it is the outermost bone that still adds a good part of the
 * swing: the head with the tusks, not the jaw that opens a little.
 */
export function strikingChain<T extends Mover>(movers: readonly T[], parentOf: (ref: Ref) => Ref | null, clip: string): { striker: T; chain: T[] } | null {
	const said = words(clip.replace(/^animation\./, ''));
	const hits = ({ bone }: T) => words(bone.name).every((word) => !(LOOSE.test(word) && !said.includes(word)) && !(LEG.test(word) && !KICK.test(clip.toLowerCase())));
	const able = movers.filter(hits).length ? movers.filter(hits) : movers;
	const strong = able.filter((m) => m.power > 0 && m.power >= 0.35 * Math.max(...able.map((other) => other.power)));
	const above = (ref: Ref) => {
		const out: Ref[] = [];
		for (let at = parentOf(ref); at; at = parentOf(at)) out.push(at);
		return out;
	};
	const outer = strong.filter((m) => !strong.some((other) => other !== m && above(other.bone.ref).includes(m.bone.ref)));
	if (!outer.length) return null;
	const striker = outer.reduce((best, m) => (m.power > best.power ? m : best));
	const line = [striker.bone.ref, ...above(striker.bone.ref)].reverse();
	return { striker, chain: line.flatMap((ref) => movers.find((m) => m.bone.ref === ref) ?? []) };
}

export interface Stutter {
	/** Frame on which it had come forward, and the one to which it drifted back before going on. */
	from: number;
	to: number;
	/** Values along the strike on these frames. */
	reached: number;
	back: number;
}
/**
 * Does a strike turn back half way and start again? Looks along the line of the fastest step, from the end of the wind-up to a few frames after the
 * farthest point. Going back more than half of the swing is a second blow, and nobody's mistake.
 */
export function stutterOf(values: readonly Vec3[], least: number): Stutter | null {
	const steps = values.slice(1).map((v, i) => v.map((x, k) => x - values[i][k]) as Vec3);
	const speed = steps.map((step) => Math.hypot(...step));
	const top = Math.max(...speed), axis = steps[speed.indexOf(top)];
	if (!axis || top < 1e-6) return null;
	const line = values.map((v) => v.reduce((sum, x, k) => sum + (x * axis[k]) / top, 0));
	const range = Math.max(...line) - Math.min(...line);
	// The way back can be faster than the blow. The blow is what comes first.
	const [blow] = [1, -1].map((sign) => {
		const along = line.map((x) => x * sign), end = along.indexOf(Math.max(...along));
		const before = along.slice(0, end + 1);
		return { along, end, start: before.lastIndexOf(Math.min(...before)) };
	}).filter(({ along, start, end }) => along[end] - along[start] > range / 2).sort((a, b) => a.end - b.end);
	const { along, start, end } = blow;
	const size = along[end] - along[start], limit = Math.max(least, size * 0.03);
	let peak = start, low = start, worst: Stutter | null = null;
	for (let i = start; i < Math.min(values.length, end + 6); i++) {
		const back = along[peak] - along[low];
		if (back >= limit && back < size / 2 && along[i] - along[low] >= limit && back > (worst ? worst.reached - worst.back : 0)) worst = { from: peak, to: low, reached: along[peak], back: along[low] };
		if (along[i] >= along[peak]) peak = low = i;
		else if (along[i] < along[low]) low = i;
	}
	return worst;
}
