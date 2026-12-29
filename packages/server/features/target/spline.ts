import type { Animation, Channel, KeyValue, Vec3 } from '@bbmcp/contract';
import { easing } from '../animation/easing.ts';
import { isExpression, JUMP, type GameKey } from './curves.ts';

type Num = Omit<GameKey, 'v'> & { v: Vec3 };
const curved = (key: GameKey | undefined) => key?.into === 'catmullrom';

/**
 * Games do not look across the loop point: a spline would slow down before it and start slowly after it, a hitch in every cycle. A key from the round
 * before and one from the round after give the curve the neighbours it needs. `zero`: time of the first key, where the game accepts no 0 after another key.
 */
export function overSeam(keys: GameKey[], { loop, length }: Animation, zero = 0): GameKey[] {
	const last = keys.length - 1;
	if (loop !== 'loop' || last < 2 || Math.abs(keys[0].t) > 1e-6 || Math.abs(keys[last].t - length) > 1e-6 || keys.some(isExpression)) return keys;
	const [first, final] = [curved(keys[1]), curved(keys[last])];
	if (!first && !final) return keys;
	return [
		...(first ? [{ t: keys[last - 1].t - length, v: keys[last - 1].v, into: 'linear' as const }, { ...keys[0], t: zero }] : [keys[0]]),
		...keys.slice(1),
		...(final ? [{ t: length + keys[1].t, v: keys[1].v, into: 'linear' as const }] : []),
	];
}

/** Largest change of pace that stays in the file, degrees or pixels per tick, and the largest distance from the curve. */
const PACE = 0.12, AWAY = { rotation: 0.02, position: 0.003, scale: 0.0005 };
/**
 * GeckoLib for 1.20.1 has Catmull-Rom, but takes the key itself for its left neighbour, so every key would brake. Two lines that cross, faded from one to the
 * other, are a parabola: with values such as `12 + 40 * (query.anim_time - 0.35)` plain linear keys draw the same curve. Where a parabola is not
 * enough, the stretch is divided.
 */
export function asLines(keys: GameKey[], { loop, length }: Animation, channel: Channel = 'rotation'): GameKey[] {
	if (!keys.some(curved) || keys.some(isExpression)) return keys;
	const list = keys as unknown as Num[], last = list.length - 1;
	const wrap = loop === 'loop' && last > 1 && Math.abs(list[0].t) < 1e-6 && Math.abs(list[last].t - length) < 1e-6;
	const out: GameKey[] = [];
	const line = (t: number, v: Vec3, slope: Vec3): GameKey => ({ t, v: v.map((p, k) => lineOf(p, slope[k] / 2, t)) as GameKey['v'], into: 'linear' });
	keys.forEach((key, i) => {
		const enters = i > 0 && curved(key), leaves = i < last && curved(list[i + 1]);
		if (!enters) {
			if (!leaves) return void out.push(key);
			// Straight up to here, a curve from here on: two keys at one moment.
			if (i) out.push(key);
		}
		if (!leaves) {
			// The line would bend the straight way that follows.
			if (enters && i < last) {
				const to = list[i + 1], share = easing(to.easing, to.easingArgs?.[0])(JUMP / (to.t - key.t));
				out.push({ t: key.t + JUMP, v: list[i].v.map((v, k) => v + (to.v[k] - v) * share) as Vec3, into: 'linear' });
			}
			return;
		}
		const from = list[i], to = list[i + 1], span = to.t - from.t;
		const before = list[i - 1] ?? (wrap ? list[last - 1] : from), after = list[i + 2] ?? (wrap ? list[1] : to);
		const [m0, m1] = [from.v.map((v, k) => (to.v[k] - before.v[k]) / 2 / span) as Vec3, from.v.map((v, k) => (after.v[k] - v) / 2 / span) as Vec3];
		// What is left of a cubic once its parabola is taken out.
		const rest = Math.max(...from.v.map((v, k) => Math.abs((m0[k] + m1[k]) * span - 2 * (to.v[k] - v))));
		const parts = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(rest / span / PACE)), Math.ceil(Math.cbrt((0.05 * rest) / AWAY[channel]))));
		const at = (x: number): [Vec3, Vec3] => {
			const value = from.v.map((v, k) => {
				const [s, e, way] = [m0[k] * span, m1[k] * span, to.v[k] - v];
				return v + (s + e - 2 * way) * x ** 3 + (3 * way - 2 * s - e) * x * x + s * x;
			}) as Vec3;
			const slope = from.v.map((v, k) => {
				const [s, e, way] = [m0[k] * span, m1[k] * span, to.v[k] - v];
				return (3 * (s + e - 2 * way) * x * x + 2 * (3 * way - 2 * s - e) * x + s) / span;
			}) as Vec3;
			return [value, slope];
		};
		for (let part = 0; part <= parts; part++) {
			const x = part / parts, t = from.t + span * x, [v, slope] = at(x);
			// Both stretches at a key use its one line. Where the pace on the two sides differs, the key is there twice.
			const twin = part === 0 && out.length && Math.abs(out[out.length - 1].t - t) < JUMP / 2;
			if (twin && (!enters || !same(out[out.length - 1], line(t, v, slope), AWAY[channel] * 1.2))) out.push(line(t + JUMP, v, slope));
			else if (!twin) out.push(line(t, v, slope));
		}
	});
	return out;
}
const same = (a: GameKey, b: GameKey, least: number) => a.v.every((v, k) => {
	const [p, q] = [lineIn(v), lineIn(b.v[k])];
	return !!p && !!q && Math.abs(p.slope - q.slope) < least;
});

const digits = (value: number) => String(Math.round(value * 1e4) / 1e4 || 0);
/** Value and pace per tick at a tick, as the game's expression. */
function lineOf(value: number, slope: number, tick: number): KeyValue {
	const pace = slope * 20;
	return Math.abs(pace) < 0.005 ? value : `${digits(value)} ${pace < 0 ? '-' : '+'} ${digits(Math.abs(pace))} * (query.anim_time - ${digits(tick / 20)})`;
}
const LINE = /^(-?[\d.]+) ([+-]) ([\d.]+) \* \(query\.anim_time - (-?[\d.]+)\)$/;
/** The same line for a file that counts the other way round. */
export const flipLine = (value: string): string | null => {
	const [, v, sign, pace, t] = LINE.exec(value) ?? [];
	return v === undefined ? null : `${digits(-Number(v))} ${sign === '+' ? '-' : '+'} ${pace} * (query.anim_time - ${t})`;
};
/** Reads such a value back: what it is at a tick, and its pace. */
export function lineIn(value: KeyValue): { at(tick: number): number; slope: number } | null {
	if (typeof value === 'number') return { at: () => value, slope: 0 };
	const found = LINE.exec(value);
	if (!found) return null;
	const [v, pace, t] = [Number(found[1]), Number(found[3]) * (found[2] === '-' ? -1 : 1), Number(found[4])];
	return { at: (tick) => v + pace * (tick / 20 - t), slope: pace / 20 };
}
