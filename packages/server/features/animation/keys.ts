import { ToolError, type Channel, type Key, type KeyValue, type Snapshot, type TargetId, TARGETS, type Vec3 } from '@bbmcp/contract';
import { easing } from './easing.ts';

export type Curve = (t: number) => Vec3;
type Loop = 'once' | 'loop' | 'hold';

/** What the game can play between two keys. Everything else is turned into keys it can play. */
export interface Playback {
	id: 'geckolib' | 'vanilla' | 'plain';
	label: string;
	easings: readonly string[];
	molang: boolean;
}
export function playbackOf(snapshot: Snapshot): Playback {
	const { format, animated } = snapshot.project;
	const target = snapshot.meta.target ? TARGETS[snapshot.meta.target as TargetId] : undefined;
	if (!animated || target?.animation === false) {
		throw new ToolError('TARGET_LIMIT', `${target?.label ?? `The format ${format}`} has no animations.`, 'Animated blocks and items need the target geckolib4.block or geckolib4.item.');
	}
	if (format === 'geckolib_model') return { id: 'geckolib', label: 'GeckoLib 4', easings: FITTING, molang: true };
	if (format === 'modded_entity') return { id: 'vanilla', label: 'vanilla Java keyframes', easings: ['linear'], molang: false };
	return { id: 'plain', label: format, easings: ['linear'], molang: true };
}
/** Curves the fitter may use. Few and gentle ones, so that a person can still edit the result. */
const FITTING = ['linear', 'easeInOutSine', 'easeInSine', 'easeOutSine', 'easeInOutQuad', 'easeInQuad', 'easeOutQuad', 'easeInCubic', 'easeOutCubic'];

export const TOLERANCE: Record<Channel, number> = { rotation: 0.35, position: 0.05, scale: 0.004 };
const DECIMALS: Record<Channel, number> = { rotation: 2, position: 3, scale: 4 };
export const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits || 0;
export const roundFor = (channel: Channel, v: ArrayLike<number>): Vec3 => [0, 1, 2].map((i) => round(v[i], DECIMALS[channel])) as Vec3;

export const isNumeric = (v: readonly KeyValue[]): v is Vec3 => v.every((x) => typeof x === 'number');
export const numericTrack = (keys: readonly Key[]) => keys.every((key) => isNumeric(key.v) && (!key.post || isNumeric(key.post)));

export function byTime(keys: readonly Key[]): Key[] {
	return [...keys].sort((a, b) => a.t - b.t);
}

/** The value of a track at any time, by Blockbench's rules. Keys must be sorted and hold numbers only. */
export function curveOf(keys: readonly Key[], loop: Loop = 'once'): Curve {
	const start = (key: Key) => (key.post ?? key.v) as Vec3;
	return (t) => {
		const next = keys.findIndex((key) => key.t >= t - 1e-6);
		if (next === -1) return [...start(keys[keys.length - 1])];
		const b = keys[next];
		if (next === 0 || b.t - t < 1e-6) return [...(b.v as Vec3)];
		const a = keys[next - 1];
		const [from, to] = [start(a), b.v as Vec3];
		if (a.interp === 'step') return [...from];
		const x = (t - a.t) / (b.t - a.t);
		if (a.interp === 'catmullrom' || b.interp === 'catmullrom') {
			const wrap = loop === 'loop' && keys.length >= 3;
			const before = keys[next - 2] ?? (wrap ? keys[keys.length - 2] : a), after = keys[next + 1] ?? (wrap ? keys[1] : b);
			return from.map((p1, i) => {
				const p0 = a.post ? p1 : (start(before)[i] as number), p2 = to[i], p3 = b.post ? p2 : (after.v[i] as number);
				const v0 = (p2 - p0) / 2, v1 = (p3 - p1) / 2;
				return (2 * p1 - 2 * p2 + v0 + v1) * x ** 3 + (-3 * p1 + 3 * p2 - 2 * v0 - v1) * x * x + v0 * x + p1;
			}) as Vec3;
		}
		if (a.interp === 'bezier' || b.interp === 'bezier') return bezier(a, b, from, to, t);
		const share = easing(b.easing, b.easingArgs?.[0])(x);
		return from.map((v, i) => v + (to[i] - v) * share) as Vec3;
	};
}
function bezier(a: Key, b: Key, from: Vec3, to: Vec3, t: number): Vec3 {
	const gap = b.t - a.t;
	return from.map((v, i) => {
		const x1 = a.interp === 'bezier' ? Math.min(Math.max(a.handles?.right.t[i] ?? 0, 0), gap) : 0;
		const x2 = gap + (b.interp === 'bezier' ? Math.max(Math.min(b.handles?.left.t[i] ?? 0, 0), -gap) : 0);
		const y1 = v + (a.interp === 'bezier' ? (a.handles?.right.v[i] ?? 0) : 0), y2 = to[i] + (b.interp === 'bezier' ? (b.handles?.left.v[i] ?? 0) : 0);
		const at = (p0: number, p1: number, p2: number, p3: number, s: number) => (1 - s) ** 3 * p0 + 3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s * s * p2 + s ** 3 * p3;
		let [lo, hi] = [0, 1];
		for (let n = 0; n < 24; n++) {
			const mid = (lo + hi) / 2;
			if (at(0, x1, x2, gap, mid) < t - a.t) lo = mid;
			else hi = mid;
		}
		return at(v, y1, y2, to[i], lo);
	}) as Vec3;
}

/**
 * The fewest keys on whole ticks whose playback stays within the tolerance of a curve. Returns the keys after `from`
 * up to `to`. Checks every half tick, because the game draws between ticks too.
 */
export function fit(curve: Curve, from: number, to: number, channel: Channel, playback: Pick<Playback, 'easings'>, tolerance = TOLERANCE[channel]): Key[] {
	const count = to - from;
	if (count <= 0) return [];
	const samples = Array.from({ length: count * 2 + 1 }, (_, i) => curve(from + i / 2));
	const at = (tick: number) => roundFor(channel, samples[tick * 2]);
	const best: { cost: number; prev: number; easing: string }[] = [{ cost: 0, prev: -1, easing: 'linear' }];
	for (let j = 1; j <= count; j++) {
		best[j] = { cost: Infinity, prev: j - 1, easing: 'linear' };
		const b = at(j);
		for (let i = j - 1; i >= Math.max(0, j - 48); i--) {
			// One more key costs 1. The error only decides between equally short solutions.
			if (best[i].cost + 1 >= best[j].cost) continue;
			const a = at(i);
			for (const name of playback.easings) {
				const share = easing(name);
				let worst = 0;
				for (let s = i * 2 + 1; s < j * 2 && worst <= 1; s++) {
					const x = share((s / 2 - i) / (j - i));
					for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(a[k] + (b[k] - a[k]) * x - samples[s][k]) / tolerance);
				}
				// Neighbouring ticks are always allowed: finer than a tick there is nothing to choose.
				if (worst > 1 && j - i > 1) continue;
				const cost = best[i].cost + 1 + Math.min(worst, 1) * 0.3 + (name === 'linear' ? 0 : 0.05);
				if (cost < best[j].cost) best[j] = { cost, prev: i, easing: name };
			}
		}
	}
	const keys: Key[] = [];
	for (let j = count; j > 0; j = best[j].prev) {
		const key: Key = { t: from + j, v: at(j), interp: 'linear' };
		if (best[j].easing !== 'linear') key.easing = best[j].easing;
		keys.unshift(key);
	}
	return keys;
}
/** A whole track out of a curve. Drops keys that say nothing. */
export function fitTrack(curve: Curve, length: number, channel: Channel, playback: Pick<Playback, 'easings'>, tolerance?: number): Key[] {
	const keys: Key[] = [{ t: 0, v: roundFor(channel, curve(0)), interp: 'linear' }, ...fit(curve, 0, length, channel, playback, tolerance)];
	const flat = keys.every((key) => key.v.every((v, i) => Math.abs((v as number) - (keys[0].v[i] as number)) < 1e-6));
	return flat ? keys.slice(0, 1) : keys;
}

/** Keys that the target plays exactly as Blockbench shows them. Tracks with Molang are returned as they are. */
export function playable(keys: readonly Key[], channel: Channel, playback: Playback, loop: Loop): { keys: Key[]; baked: boolean } {
	if (!numericTrack(keys)) return { keys: [...keys], baked: false };
	const curve = curveOf(keys, loop);
	const out: Key[] = [];
	let baked = false;
	keys.forEach((key, i) => {
		const last = keys[i - 1];
		const plain = (): Key => {
			const { easing: _easing, easingArgs: _args, handles: _handles, ...rest } = key;
			return { ...rest, interp: 'linear' };
		};
		if (!last) return void out.push(plain());
		// Steps are lost in GeckoLib exports and rounded in vanilla ones. A key with two values survives in both.
		if (last.interp === 'step') {
			baked = true;
			return void out.push({ ...plain(), v: [...(last.post ?? last.v)], post: [...(key.post ?? key.v)] });
		}
		const spline = last.interp !== 'linear' || key.interp !== 'linear';
		const eased = !!key.easing && key.easing !== 'linear';
		if (!spline && (!eased || playback.id === 'geckolib')) return void out.push(eased ? { ...key } : plain());
		baked = true;
		const pieces = Number.isInteger(last.t) && Number.isInteger(key.t) ? fit(curve, last.t, key.t, channel, playback, TOLERANCE[channel] * 1.5) : [plain()];
		if (key.post) pieces[pieces.length - 1].post = [...key.post];
		out.push(...pieces);
	});
	return { keys: out, baked };
}

/** Moves a looping track in time. What leaves at the end comes back at the start, and the seam gets keys of its own. */
export function shiftLoop(keys: readonly Key[], by: number, length: number, channel: Channel, playback: Pick<Playback, 'easings'>): Key[] {
	const cycle = closeLoop(keys, length);
	const shift = ((Math.round(by) % length) + length) % length;
	if (!shift) return cycle;
	const curve = curveOf(cycle, 'loop');
	const moved = (t: number) => curve((((t - shift) % length) + length) % length);
	// The key at 0 is the same moment as the one at the end; the latter knows how it is reached.
	const later = cycle.filter((key) => key.t > 0).map((key) => ({ ...key, t: key.t + shift }));
	const out = [...later.filter((key) => key.t > length).map((key) => ({ ...key, t: key.t - length })), ...later.filter((key) => key.t < length)];
	const ending = later.find((key) => key.t === length);
	if (ending) return [{ t: 0, v: [...(ending.post ?? ending.v)], interp: 'linear' }, ...out, ending];
	// The segment across the seam is cut in two. Each half gets the keys it needs to look the same.
	const [first, last] = [out[0], out[out.length - 1]];
	const head = fit((t) => (t >= first.t ? (first.v as Vec3) : moved(t)), 0, first.t, channel, playback);
	const tail = fit((t) => moved(Math.min(t, length - 1e-4)), last.t, length, channel, playback);
	const seam = roundFor(channel, moved(0));
	tail[tail.length - 1].v = [...seam];
	const joined: Key[] = [{ t: 0, v: seam, interp: 'linear' }, ...head.slice(0, -1), { ...first, easing: head[head.length - 1].easing, easingArgs: undefined }, ...out.slice(1), ...tail];
	return joined.map(tidy);
}
/** Gives a loop equal first and last keys. */
export function closeLoop(keys: readonly Key[], length: number): Key[] {
	const sorted = byTime(keys).filter((key) => key.t <= length);
	if (!sorted.length) return [];
	const first = sorted[0], last = sorted[sorted.length - 1];
	if (first.t === 0 && last.t === length) return sorted;
	if (first.t === 0) return [...sorted, tidy({ t: length, v: [...first.v], interp: 'linear', easing: sorted.length > 1 ? (sorted[1].easing ?? 'linear') : undefined })];
	if (last.t === length) return [{ t: 0, v: [...(last.post ?? last.v)], interp: 'linear' }, ...sorted];
	// Neither end has a key: the way from the last to the first key runs across the seam.
	const span = first.t + length - last.t;
	const share = easing(first.easing, first.easingArgs?.[0]);
	const [from, to] = [(last.post ?? last.v) as Vec3, first.v as Vec3];
	const across = (t: number): Vec3 => from.map((v, i) => v + (to[i] - v) * share((t - last.t) / span)) as Vec3;
	const seam = roundFor('scale', across(length));
	const head = fit((t) => across(t + length), 0, first.t, 'scale', { easings: ['linear', first.easing ?? 'linear', 'easeOutSine', 'easeOutQuad'] }, 0.05);
	const tail = fit(across, last.t, length, 'scale', { easings: ['linear', 'easeInSine', 'easeInQuad'] }, 0.05);
	return [{ t: 0, v: seam, interp: 'linear' }, ...head.slice(0, -1), tidy({ ...first, easing: head[head.length - 1].easing, easingArgs: undefined }), ...sorted.slice(1), ...tail];
}
export function tidy(key: Key): Key {
	const out = { ...key };
	if (!out.easing || out.easing === 'linear') delete out.easing;
	if (!out.easingArgs?.length) delete out.easingArgs;
	if (!out.post) delete out.post;
	if (!out.handles) delete out.handles;
	return out;
}
