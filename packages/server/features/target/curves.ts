import type { Animation, Bone, Channel, Key, KeyValue, Motion, MotionFrame, Ref, Snapshot, Track, Vec3 } from '@bbmcp/contract';

/**
 * Keys as games understand them: every key says how it is reached from the one before. Blockbench keeps the
 * interpolation on both ends of a segment, holds with `step`, and may store two values at one time.
 */
export interface GameKey {
	/** Ticks. */
	t: number;
	v: [KeyValue, KeyValue, KeyValue];
	into: 'linear' | 'catmullrom';
	easing?: string;
	easingArgs?: number[];
}
export interface GameTrack {
	bone: string;
	channel: Channel;
	keys: GameKey[];
	/** Set when the curve had to be written as one key per tick. */
	baked?: string;
}
/** Two keys this close are a jump: 1/1000 second, the value GeckoLib itself uses. */
export const JUMP = 0.02;

const same = (a: readonly KeyValue[], b: readonly KeyValue[]) => a.every((v, i) => v === b[i]);
export const isExpression = (key: { v: readonly KeyValue[] }) => key.v.some((v) => typeof v === 'string');

export function gameKeys(track: Track): GameKey[] {
	const out: GameKey[] = [];
	const push = (key: GameKey) => {
		const last = out.at(-1);
		if (!last || key.t > last.t + JUMP / 4) out.push(key);
	};
	const sorted = [...track.keys].sort((a, b) => a.t - b.t);
	sorted.forEach((key, i) => {
		const before = sorted[i - 1] as Key | undefined;
		const held = before?.interp === 'step';
		if (held) push({ t: key.t - JUMP, v: before.post ?? before.v, into: 'linear' });
		const curved = !!before && !held && (before.interp === 'catmullrom' || key.interp === 'catmullrom');
		const reached: Omit<GameKey, 't' | 'v'> = { into: curved ? 'catmullrom' : 'linear' };
		if (key.easing && before && !held && !curved) {
			reached.easing = key.easing;
			if (key.easingArgs?.length) reached.easingArgs = key.easingArgs;
		}
		if (key.post && !same(key.v, key.post)) {
			if (key.t > JUMP && !held) push({ t: key.t - JUMP, v: key.v, ...reached });
			push({ t: key.t, v: key.post, into: 'linear' });
		} else push({ t: key.t, v: key.v, ...(held ? { into: 'linear' } : reached) });
	});
	return out;
}

/** What Blockbench shows for one channel, as the difference from the rest pose. `null`: the frame leaves the bone at rest. */
export function channelValue(bone: Bone, parent: Bone | undefined, frame: MotionFrame, channel: Channel): Vec3 {
	const pose = frame.bones[bone.ref];
	if (channel === 'scale') return pose?.scale ?? [1, 1, 1];
	if (!pose) return [0, 0, 0];
	const rest = channel === 'rotation' ? bone.rotation : (bone.pivot.map((v, i) => v - (parent?.pivot[i] ?? 0)) as Vec3);
	return pose[channel].map((v, i) => v - rest[i]) as Vec3;
}

export const boneOf = (snapshot: Snapshot, ref: Ref | null): Bone | undefined => (ref ? snapshot.bones.find((bone) => bone.ref === ref) : undefined);

/** Ticks where a channel jumps, with the value just before the jump. */
function jumps(track: Track): Map<number, [KeyValue, KeyValue, KeyValue]> {
	const sorted = [...track.keys].sort((a, b) => a.t - b.t);
	const out = new Map<number, [KeyValue, KeyValue, KeyValue]>();
	sorted.forEach((key, i) => {
		const before = sorted[i - 1];
		if (before?.interp === 'step') out.set(key.t, before.post ?? before.v);
		else if (key.post && !same(key.v, key.post)) out.set(key.t, key.v);
	});
	return out;
}

/** One key per tick from Blockbench's own playback, thinned out where the line is straight anyway. */
export function bakedKeys(snapshot: Snapshot, track: Track, motion: Motion): GameKey[] {
	const bone = boneOf(snapshot, track.bone);
	if (!bone) return [];
	const parent = boneOf(snapshot, bone.parent);
	const jump = jumps(track);
	const keys: GameKey[] = [];
	for (const frame of motion.frames) {
		const before = jump.get(frame.t);
		if (before && !isExpression({ v: before }) && frame.t > JUMP) keys.push({ t: frame.t - JUMP, v: before, into: 'linear' });
		keys.push({ t: frame.t, v: channelValue(bone, parent, frame, track.channel).map((v) => Math.round(v * 1e4) / 1e4) as Vec3, into: 'linear' });
	}
	return thin(keys, LIMITS[track.channel] / 4);
}

function thin(keys: GameKey[], tolerance: number): GameKey[] {
	if (keys.length < 3) return keys;
	const keep = new Set([0, keys.length - 1]);
	const visit = (from: number, to: number) => {
		let worst = 0, at = -1;
		const a = keys[from], b = keys[to];
		for (let i = from + 1; i < to; i++) {
			const part = (keys[i].t - a.t) / (b.t - a.t);
			const off = Math.max(...keys[i].v.map((v, axis) => Math.abs((v as number) - ((a.v[axis] as number) + ((b.v[axis] as number) - (a.v[axis] as number)) * part))));
			if (off > worst) [worst, at] = [off, i];
		}
		if (worst <= tolerance) return;
		keep.add(at);
		visit(from, at);
		visit(at, to);
	};
	visit(0, keys.length - 1);
	return keys.filter((_key, i) => keep.has(i));
}

/** Largest difference that nobody can see: degrees, pixels, factor. */
export const LIMITS: Record<Channel, number> = { rotation: 0.1, position: 0.01, scale: 0.002 };

/** Plays an exported file: value of a channel at a tick in Blockbench's terms. NaN where an expression decides. */
export type Player = (animation: string, bone: string, channel: Channel, tick: number) => Vec3 | null;

export interface TrackCheck {
	track: Track;
	/** Largest difference over all ticks. */
	off: number;
	at: number;
	/** Expressions can only be evaluated by the game. */
	unknown: boolean;
}

export function checkTracks(snapshot: Snapshot, animation: Animation, motion: Motion, play: Player): TrackCheck[] {
	return animation.tracks.flatMap((track): TrackCheck[] => {
		const bone = boneOf(snapshot, track.bone);
		if (!bone) return [];
		const parent = boneOf(snapshot, bone.parent);
		const jump = jumps(track);
		const check: TrackCheck = { track, off: 0, at: 0, unknown: false };
		for (const frame of motion.frames) {
			// At the very moment of a jump both values are right.
			if (jump.has(frame.t) || (frame.t === 0 && track.keys.some((key) => key.t === 0 && key.post))) continue;
			const shown = channelValue(bone, parent, frame, track.channel);
			const played = play(animation.name, bone.name, track.channel, frame.t);
			shown.forEach((value, axis) => {
				const other = played ? played[axis] : track.channel === 'scale' ? 1 : 0;
				if (Number.isNaN(other)) check.unknown = true;
				else if (Math.abs(value - other) > check.off) [check.off, check.at] = [Math.abs(value - other), frame.t];
			});
		}
		return [check];
	});
}

/** Catmull-Rom through p1 and p2, the same formula in both games' animation code. */
export function spline(t: number, p0: number, p1: number, p2: number, p3: number): number {
	return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);
}
