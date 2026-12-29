import type { Key, Vec3 } from '@bbmcp/contract';
import { easing } from './easing.ts';
import type { Curve } from './keys.ts';

/** A key that poses left behind. `soft`: nobody asked for the easing it has, so the way to it may be shaped by what comes before and after. */
export interface Mark extends Key {
	soft?: boolean;
	/** The blow lands here. Its stop stays a stop. */
	hit?: boolean;
	/** The way to this key, where no easing describes it. */
	via?: Curve;
}

const start = (key: Key) => (key.post ?? key.v) as Vec3;
/** Pace of a stretch at its ends, per tick. */
function pace(a: Key, b: Mark, at: 0 | 1): Vec3 {
	if (b.via) {
		const h = 0.01, [p, q] = at ? [b.via(b.t - h), b.via(b.t)] : [b.via(a.t), b.via(a.t + h)];
		return p.map((v, i) => (q[i] - v) / h) as Vec3;
	}
	const share = easing(b.easing, b.easingArgs?.[0]), d = 1e-4, slope = at ? (share(1) - share(1 - d)) / d : (share(d) - share(0)) / d;
	return start(a).map((v, i) => (((b.v[i] as number) - v) * slope) / (b.t - a.t)) as Vec3;
}

/**
 * Poses as one movement. Eased on its own, every pose is a full stop, and three poses in a row look like three machines. Here a bone slows down only
 * where it turns back or is held: through a pose on its way it keeps going, and what follows a blow starts at the pace of the blow.
 */
export function flow(keys: readonly Mark[], loop: boolean): Curve {
	const last = keys.length - 1;
	const none: Vec3 = [0, 0, 0];
	/** Pace in and out of every key. */
	const paces = keys.map((key, i): [Vec3, Vec3] => {
		const wrap = loop && last > 1 && (i === 0 || i === last) && keys[0].t === 0;
		const before = i ? keys[i - 1] : wrap ? { ...keys[last - 1], t: keys[last - 1].t - keys[last].t } : undefined;
		const after = i < last ? keys[i + 1] : wrap ? { ...keys[1], t: keys[1].t + keys[last].t } : undefined;
		const into = i ? key : wrap ? { ...keys[last], t: 0 } : undefined, from = i === last && wrap ? { ...keys[0], t: key.t } : key;
		const arrives = before && into ? pace(before, into, 1) : none, leaves = after ? pace(from, after, 0) : none;
		if (!before || !after || !into || key.post) return [arrives, leaves];
		const next = after as Mark, own = into as Mark;
		const [d0, d1] = [into.t - before.t, after.t - from.t];
		const chord = (k: number): [number, number] => [((into.v[k] as number) - start(before)[k]) / d0, ((after.v[k] as number) - start(from)[k]) / d1];
		if (own.soft && next.soft && !own.hit) {
			const through = [0, 1, 2].map((k) => {
				const [s0, s1] = chord(k);
				// Passes in one direction: the weighted harmonic mean never swings past either pose.
				return s0 * s1 <= 0 ? 0 : (3 * (d0 + d1)) / ((2 * d1 + d0) / s0 + (d1 + 2 * d0) / s1);
			}) as Vec3;
			return [through, through];
		}
		if (next.soft && Math.hypot(...arrives) > 1e-3) {
			// Carried on by the blow, as far as the way that is left allows it.
			return [arrives, arrives.map((v, k) => (v * chord(k)[1] > 0 ? Math.sign(v) * Math.min(Math.abs(v), 3 * Math.abs(chord(k)[1])) : 0)) as Vec3];
		}
		return [arrives, leaves];
	});
	return (t) => {
		const next = keys.findIndex((key) => key.t >= t - 1e-6);
		if (next === -1) return [...start(keys[last])];
		if (next === 0 || keys[next].t - t < 1e-6) return [...(keys[next].v as Vec3)];
		const [a, b] = [keys[next - 1], keys[next]], span = b.t - a.t, x = (t - a.t) / span, from = start(a);
		if (b.via) return b.via(t);
		if (!b.soft) {
			const share = easing(b.easing, b.easingArgs?.[0])(x);
			return from.map((v, i) => v + ((b.v[i] as number) - v) * share) as Vec3;
		}
		const [m0, m1] = [paces[next - 1][1], paces[next][0]];
		return from.map((v, i) => {
			const way = (b.v[i] as number) - v, [s, e] = [m0[i] * span, m1[i] * span];
			return v + (s + e - 2 * way) * x ** 3 + (3 * way - 2 * s - e) * x * x + s * x;
		}) as Vec3;
	};
}

/** Largest jump in pace at a key, per tick. Blows do not count. */
export function jolt(curve: Curve, keys: readonly Mark[], length: number, loop: boolean): number {
	const h = 0.02, speed = (a: number, b: number) => curve(b).map((v, i) => (v - curve(a)[i]) / (b - a));
	let most = 0;
	for (const { t, hit } of keys) {
		if (hit || ((t <= 0 || t >= length) && !loop)) continue;
		const left = t <= 0 ? speed(length - 2 * h, length - h) : speed(t - 2 * h, t - h), right = t >= length ? speed(h, 2 * h) : speed(t + h, t + 2 * h);
		most = Math.max(most, Math.hypot(...left.map((v, i) => v - right[i])));
	}
	return most;
}

/**
 * Spreads every change of pace over a moment: nothing with a weight starts or stops at once. The kernel narrows towards the ticks in `sharp`, so a blow
 * still lands on its tick at full speed, and towards the ends of a clip that does not repeat.
 */
export function soften(curve: Curve, length: number, loop: boolean, width: number, sharp: readonly number[]): Curve {
	if (width <= 0) return curve;
	const at = (t: number) => curve(loop ? ((t % length) + length) % length : Math.min(length, Math.max(0, t)));
	const known = new Map<number, Vec3>();
	return (t) => {
		const key = Math.round(t * 1000), old = known.get(key);
		if (old) return [...old];
		const near = Math.min(width, ...sharp.map((s) => Math.abs(t - s)), ...(loop ? [] : [t, length - t]));
		const out: Vec3 = [0, 0, 0];
		if (near < 0.05) out.splice(0, 3, ...at(t));
		else {
			const steps = 8;
			let sum = 0;
			for (let i = -steps; i <= steps; i++) {
				const weight = (1 - (i / (steps + 1)) ** 2) ** 2, v = at(t + (i / steps) * near);
				sum += weight;
				for (let k = 0; k < 3; k++) out[k] += v[k] * weight;
			}
			for (let k = 0; k < 3; k++) out[k] /= sum;
		}
		known.set(key, out);
		return [...out];
	};
}

const RING = 6, FADE = 3.2;
/** What a blow does to the arm that dealt it: thrown back a little, on again, still. Nothing when the bone just goes on. `by`: share of the usual strength. */
export function shock(curve: Curve, tick: number, length: number, by: number, cap: number, from = tick): Curve | null {
	const h = 0.25, at = (t: number) => curve(Math.min(length, Math.max(0, t)));
	const speed = (t: number) => at(t).map((v, i) => (v - at(t - h)[i]) / h);
	const before = speed(tick), after = speed(tick + 1 + h), fast = Math.hypot(...before);
	if (fast * 0.35 * by < cap / 30 || after.reduce((sum, v, i) => sum + v * before[i], 0) > 0.35 * fast * fast) return null;
	const size = Math.min(cap, fast * 0.35) * by;
	return (t) => {
		const late = t - from;
		if (late <= 0) return [0, 0, 0];
		const swing = -size * Math.sin((2 * Math.PI * late) / RING) * Math.exp(-late / FADE) * Math.min(1, (length - t) / 3);
		return before.map((v) => (v / fast) * swing) as Vec3;
	};
}
