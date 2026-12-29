import { ToolError, type Channel, type Key, type KeyValue, type Snapshot, type TargetId, TARGETS, type Vec3 } from '@bbmcp/contract';
import { easing } from './easing.ts';

const easingOf = easing;

export type Curve = (t: number) => Vec3;
type Loop = 'once' | 'loop' | 'hold';

/** What the game can play between two keys. Everything else is turned into keys it can play. */
export interface Playback {
	id: 'geckolib' | 'vanilla' | 'plain';
	label: string;
	easings: readonly string[];
	molang: boolean;
	/** Draws Catmull-Rom between keys that ask for it, and does it right. */
	spline?: boolean;
}
export function playbackOf(snapshot: Snapshot): Playback {
	const { format, animated } = snapshot.project;
	const target = snapshot.meta.target ? TARGETS[snapshot.meta.target as TargetId] : undefined;
	if (!animated || target?.animation === false) {
		throw new ToolError('TARGET_LIMIT', `${target?.label ?? `The format ${format}`} has no animations.`, 'Animated blocks and items need the target geckolib4.block or geckolib4.item.');
	}
	if (format === 'geckolib_model') return { id: 'geckolib', label: 'GeckoLib 4', easings: FITTING, molang: true };
	if (format === 'modded_entity') return { id: 'vanilla', label: 'vanilla Java keyframes', easings: ['linear'], molang: false, spline: true };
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

/** What the fitter has to know: the easings it may use, or that the game draws splines instead. */
export type Fits = Pick<Playback, 'easings'> & { spline?: boolean };

/**
 * Few keys on whole ticks whose playback stays close to a curve, in place and in speed. Speed is what the eye follows between two ticks: a path that is
 * right to a tenth of a pixel still ticks like a clock when every key changes the pace. Returns the keys after `from` up to `to`.
 * `tolerance` is in the unit of the channel. Four times per tick, because games draw between ticks too.
 */
export function fit(curve: Curve, from: number, to: number, channel: Channel, playback: Fits, tolerance = TOLERANCE[channel]): Key[] {
	const count = to - from;
	if (count <= 0) return [];
	const samples = Array.from({ length: count * FINE + 1 }, (_, i) => curve(from + i / FINE));
	return (playback.spline ? splines(samples, count, channel, tolerance, false).slice(1) : pieces(samples, count, channel, playback, tolerance)).map((key) => ({ ...key, t: key.t + from }));
}
const FINE = 4;
/** Speed right before and right after a tick. They differ where the movement itself has a corner, such as a blow or a foot that lands. */
const speedBefore = (samples: Vec3[], tick: number): Vec3 => apart(samples[tick * FINE - 1], samples[tick * FINE], FINE);
const speedAfter = (samples: Vec3[], tick: number): Vec3 => apart(samples[tick * FINE], samples[tick * FINE + 1], FINE);
const apart = (a: Vec3, b: Vec3, k: number): Vec3 => [(b[0] - a[0]) * k, (b[1] - a[1]) * k, (b[2] - a[2]) * k];
/** A change of pace this many times the tolerance per tick is worth a key. */
const PACE = 1.2;

/** Easings: every stretch has one curve for all three axes. The search weighs keys against errors over the whole track. */
function pieces(samples: Vec3[], count: number, channel: Channel, { easings }: Fits, tolerance: number): Key[] {
	const at = Array.from({ length: count + 1 }, (_, tick) => roundFor(channel, samples[tick * FINE]));
	const best: { cost: number; prev: number; way: Way }[] = [{ cost: 0, prev: -1, way: LINEAR }];
	for (let j = 1; j <= count; j++) {
		best[j] = { cost: Infinity, prev: j - 1, way: LINEAR };
		const b = at[j], arrives = speedBefore(samples, j);
		for (let i = j - 1; i >= Math.max(0, j - 48); i--) {
			// One more key costs 1.
			if (best[i].cost + 1 >= best[j].cost) continue;
			const a = at[i], span = j - i, way: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], leaves = speedAfter(samples, i);
			for (const ease of waysFor(easings, way, span, leaves, arrives)) {
				let off = 0;
				for (let s = i * FINE + 1; s < j * FINE && off <= 1; s++) {
					const x = ease.share((s / FINE - i) / span);
					for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(a[k] + way[k] * x - samples[s][k]) / tolerance);
				}
				// Neighbouring ticks are always allowed: finer than a tick there is nothing to choose.
				if (off > 1 && span > 1) continue;
				const jolt = (speed: Vec3, slope: number) => (Math.hypot(speed[0] - (way[0] * slope) / span, speed[1] - (way[1] * slope) / span, speed[2] - (way[2] * slope) / span) / (tolerance * PACE)) ** 2;
				const cost = best[i].cost + 1 + Math.min(off, 1) * 0.3 + Math.min(40, jolt(leaves, ease.start)) + Math.min(40, jolt(arrives, ease.end)) + ease.odd;
				if (cost < best[j].cost) best[j] = { cost, prev: i, way: ease };
			}
		}
	}
	const keys: Key[] = [];
	for (let j = count; j > 0; j = best[j].prev) keys.unshift(tidy({ t: j, v: at[j], interp: 'linear', easing: best[j].way.easing, easingArgs: best[j].way.args }));
	return keys;
}

/** One way to get from key to key, with its pace at both ends relative to an even one. `odd`: costs a little, so that plain curves win a draw. */
interface Way {
	easing?: string;
	args?: number[];
	share: (x: number) => number;
	start: number;
	end: number;
	odd: number;
}
const LINEAR: Way = { share: (x) => x, start: 1, end: 1, odd: 0 };
const named = (easing: string): Way => {
	const share = easingOf(easing), slope = (a: number, b: number) => (share(b) - share(a)) / (b - a);
	return { easing, share, start: Math.round(slope(0, 1e-5) * 100) / 100, end: Math.round(slope(1 - 1e-5, 1) * 100) / 100, odd: 0.05 };
};
const waysNamed = new Map<string, Way>();
/** Back with a parameter is a cubic that is still at one end and has any pace at the other. That joins two stretches without a jolt. */
const cubic = (side: 'In' | 'Out', pace: number): Way => {
	const args = [round((pace - 3) / 1.70158, 2)], easing = `ease${side}Back`, real = args[0] * 1.70158 + 3;
	return { easing, args, share: easingOf(easing, args[0]), start: side === 'In' ? 0 : real, end: side === 'In' ? real : 0, odd: 0.15 };
};
function waysFor(easings: readonly string[], way: Vec3, span: number, leaves: Vec3, arrives: Vec3): Way[] {
	const list = easings.map((name) => {
		if (name === 'linear') return LINEAR;
		if (!waysNamed.has(name)) waysNamed.set(name, named(name));
		return waysNamed.get(name)!;
	});
	const far = way[0] ** 2 + way[1] ** 2 + way[2] ** 2;
	if (easings.length < 2 || span < 2 || far < 1e-8) return list;
	const pace = (speed: Vec3) => ((speed[0] * way[0] + speed[1] * way[1] + speed[2] * way[2]) * span) / far;
	const [first, last] = [pace(leaves), pace(arrives)];
	if (last > 0.1 && last <= 3) list.push(cubic('In', last));
	if (first > 0.1 && first <= 3) list.push(cubic('Out', first));
	return list;
}

/** Longest way between two smooth keys, in ticks. */
const WIDEST = 16;
/**
 * Smooth keys: Catmull-Rom, which Blockbench and vanilla draw and bb_export writes for each GeckoLib version in its own way. A spline changes its pace at a
 * key by as much as the distances to its neighbours differ, so the search weighs three things: few keys, a path that is right, and even steps wherever
 * something moves. A corner of the movement itself (a blow, a dead stop) splits the track: next to it the pieces are straight, or the spline would swing
 * past it. `loop`: the last sample is the first one again.
 */
function splines(samples: Vec3[], count: number, channel: Channel, tolerance: number, loop: boolean): Key[] {
	const at = Array.from({ length: count + 1 }, (_, tick) => roundFor(channel, samples[tick * FINE]));
	const pace = tolerance * PACE, corner = corners(samples, count, pace, loop);
	const speeds = at.map((_v, tick): Vec3 => {
		const [a, b] = loop ? [tick ? tick * FINE - 1 : count * FINE - 1, tick < count ? tick * FINE + 1 : 1] : [Math.max(0, tick * FINE - 1), Math.min(count * FINE, tick * FINE + 1)];
		return apart(samples[a], samples[b], loop || (tick && tick < count) ? FINE / 2 : FINE);
	});
	/** Error of the way between two keys, 1 is just allowed. */
	const known = new Map<number, number>();
	const error = (a: number, b: number): number => {
		const id = a * 4096 + b, old = known.get(id);
		if (old !== undefined) return old;
		const span = b - a, hard = corner.has(a) || corner.has(b);
		// The first and the last key of a clip have no neighbour outside, and there the spline takes half the way as its slope.
		let off = 0;
		for (let k = 0; k < 3; k++) {
			const flat = at[b][k] - at[a][k], v0 = hard ? flat : !loop && !a ? flat / 2 : speeds[a][k] * span, v1 = hard ? flat : !loop && b === count ? flat / 2 : speeds[b][k] * span;
			for (let s = a * FINE + 1; s < b * FINE; s++) {
				const x = (s / FINE - a) / span;
				off = Math.max(off, Math.abs((v0 + v1 - 2 * flat) * x ** 3 + (3 * flat - 2 * v0 - v1) * x * x + v0 * x + at[a][k] - samples[s][k]));
			}
		}
		known.set(id, off / tolerance);
		return off / tolerance;
	};
	/** What key b costs between its neighbours a and c: the change of pace there, and how far its slope, which the spline takes from them, bends the way off course. */
	const hard = Uint8Array.from({ length: count + 1 }, (_, tick) => Number(corner.has(tick)));
	const strain = (a: number, b: number, c: number): number => {
		if (hard[b]) return 0;
		const left = at[a < 0 ? a + count : a], mid = at[b], right = at[c], speed = speeds[b];
		const l = a >= 0 && hard[a], r = hard[c], d0 = b - a, d1 = c - b;
		let sum = 0, off = 0;
		for (let k = 0; k < 3; k++) {
			const bow = (right[k] - left[k]) / 2;
			// A wrong slope moves the middle of the way by 4/27 of what it is wrong.
			if (!l) off = Math.max(off, Math.abs(bow - speed[k] * d0));
			if (!r) off = Math.max(off, Math.abs(bow - speed[k] * d1));
			const jump = (l ? mid[k] - left[k] : bow) / d0 - (r ? right[k] - mid[k] : bow) / d1;
			sum += jump * jump;
		}
		return Math.min(400, (0.7 * sum) / pace ** 2 + ((off * 4) / 27 / tolerance) ** 2);
	};
	const fine = (a: number, b: number) => b - a === 1 || error(a, b) <= 1;
	const weigh = (a: number, b: number) => 1 + 0.4 * Math.min(4, error(a, b)) ** 2;
	const widest = Math.min(WIDEST, loop ? Math.floor(count / 3) : count) || 1;
	const wrap = loop && !corner.has(0) && count > 3;
	let best: { cost: number; ticks: number[] } = { cost: Infinity, ticks: [0, count] };
	// In a loop the step across the seam has to fit as well, so every last step is tried as the one before the first.
	for (const seam of wrap ? Array.from({ length: widest }, (_, i) => i + 1).filter((step) => fine(count - step, count)) : [0]) {
		/** Cheapest way to stand on `to` with a last step of `step`. */
		const costs = Array.from({ length: count + 1 }, () => new Map<number, { cost: number; before: number }>());
		costs[0].set(seam, { cost: 0, before: 0 });
		for (let to = 0; to < count; to++) {
			for (let next = to + 1; next <= Math.min(count, to + widest); next++) {
				if (corner.has(next - 1) && next - 1 > to) break;
				if (!fine(to, next)) continue;
				const base = weigh(to, next);
				let least = Infinity, before = 0;
				for (const [step, { cost }] of costs[to]) {
					if (cost + base >= least) continue;
					const total = cost + base + (step ? strain(to - step, to, next) : 0);
					if (total < least) [least, before] = [total, step];
				}
				if (least < best.cost) costs[next].set(next - to, { cost: least, before });
			}
		}
		const ends = wrap ? [seam].filter((step) => costs[count].has(step)) : [...costs[count].keys()];
		for (const end of ends) {
			const { cost } = costs[count].get(end)!;
			if (cost >= best.cost) continue;
			const ticks = [count];
			for (let step = end; ticks[0] > 0; ) {
				const { before } = costs[ticks[0]].get(step)!;
				ticks.unshift(ticks[0] - step);
				step = before;
			}
			best = { cost, ticks };
		}
	}
	const list = best.ticks, straight = (a: number, b: number) => corner.has(a) || corner.has(b);
	return list.map((tick, i): Key => ({ t: tick, v: at[tick], interp: (i > 0 && straight(list[i - 1], tick)) || (i < list.length - 1 && straight(tick, list[i + 1])) ? 'linear' : 'catmullrom' }));
}
/** Ticks on which the movement itself changes its pace at once. */
function corners(samples: Vec3[], count: number, pace: number, loop: boolean): Set<number> {
	const last = samples.length - 1;
	const bend = (s: number): number => {
		if (!loop && (s <= 0 || s >= last)) return 0;
		const [a, b, c] = [s - 1, s, s + 1].map((i) => samples[loop ? ((i % last) + last) % last : i]);
		return Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1], a[2] - 2 * b[2] + c[2]) * FINE;
	};
	const out = new Set<number>();
	for (let tick = loop ? 0 : 1; tick < count; tick++) {
		const s = tick * FINE, here = bend(s), near = Math.max(bend(s - 2), bend(s - 1), bend(s + 1), bend(s + 2));
		if (here > pace * 4 && here > near * 3) out.add(tick);
	}
	if (out.has(0)) out.add(count);
	return out;
}
/** A whole track out of a curve, with smooth keys. Drops keys that say nothing. */
export function fitTrack(curve: Curve, length: number, channel: Channel, loop: boolean, tolerance: number = TOLERANCE[channel]): Key[] {
	const samples = Array.from({ length: length * FINE + 1 }, (_, i) => curve(i / FINE));
	const start = samples[0];
	if (samples.every((v) => v.every((x, i) => Math.abs(x - start[i]) < tolerance / 10))) return [{ t: 0, v: roundFor(channel, start), interp: 'linear' }];
	if (loop) samples[samples.length - 1] = [...start];
	return splines(samples, length, channel, tolerance, loop);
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
			return { ...rest, interp: key.interp === 'catmullrom' ? 'catmullrom' : 'linear' };
		};
		if (!last) return void out.push(plain());
		// Steps are lost when the GeckoLib plugin exports and rounded in vanilla. A key with two values survives in both.
		if (last.interp === 'step') {
			baked = true;
			return void out.push({ ...plain(), v: [...(last.post ?? last.v)], post: [...(key.post ?? key.v)] });
		}
		const bent = last.interp === 'bezier' || key.interp === 'bezier', smooth = !bent && (last.interp === 'catmullrom' || key.interp === 'catmullrom');
		const eased = !smooth && !!key.easing && key.easing !== 'linear';
		if (!bent && (!eased || playback.id === 'geckolib')) return void out.push(eased ? { ...key } : plain());
		baked = true;
		const pieces = Number.isInteger(last.t) && Number.isInteger(key.t) ? fit(curve, last.t, key.t, channel, playback, TOLERANCE[channel] * 1.5) : [plain()];
		if (key.post) pieces[pieces.length - 1].post = [...key.post];
		out.push(...pieces);
	});
	return { keys: out, baked };
}

/** Moves a looping track in time. What leaves at the end comes back at the start, and the seam gets keys of its own. */
export function shiftLoop(keys: readonly Key[], by: number, length: number, channel: Channel, playback: Fits): Key[] {
	const cycle = closeLoop(keys, length);
	const shift = ((Math.round(by) % length) + length) % length;
	if (!shift) return cycle;
	const curve = curveOf(cycle, 'loop');
	const moved = (t: number) => curve((((t - shift) % length) + length) % length);
	if (cycle.some((key) => key.interp === 'catmullrom')) return fitTrack(moved, length, channel, true, TOLERANCE[channel] / 2);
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
	const joined: Key[] = [{ t: 0, v: seam, interp: 'linear' }, ...head.slice(0, -1), { ...first, easing: head[head.length - 1].easing, easingArgs: head[head.length - 1].easingArgs }, ...out.slice(1), ...tail];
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
	return [{ t: 0, v: seam, interp: 'linear' }, ...head.slice(0, -1), tidy({ ...first, easing: head[head.length - 1].easing, easingArgs: head[head.length - 1].easingArgs }), ...sorted.slice(1), ...tail];
}
export function tidy(key: Key): Key {
	const out = { ...key };
	if (!out.easing || out.easing === 'linear') delete out.easing;
	if (!out.easingArgs?.length) delete out.easingArgs;
	if (!out.post) delete out.post;
	if (!out.handles) delete out.handles;
	return out;
}
