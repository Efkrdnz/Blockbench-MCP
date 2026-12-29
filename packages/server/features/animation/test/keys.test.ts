import type { Key, Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { easing } from '../easing.ts';
import { closeLoop, curveOf, fit, fitTrack, playable, shiftLoop, type Playback } from '../keys.ts';
import { key } from './helpers.ts';

const gecko: Playback = { id: 'geckolib', label: 'GeckoLib', molang: true, easings: ['linear', 'easeInOutSine', 'easeInSine', 'easeOutSine', 'easeInQuad', 'easeOutQuad', 'easeInOutQuad'] };
const vanilla: Playback = { id: 'vanilla', label: 'vanilla', molang: false, easings: ['linear'] };
const sine = (length: number, size: number) => (t: number): Vec3 => [Math.sin((t / length) * 2 * Math.PI) * size, 0, 0];
const worst = (a: (t: number) => Vec3, b: (t: number) => Vec3, from: number, to: number) => {
	let out = 0;
	for (let t = from; t <= to; t += 0.25) a(t).forEach((v, i) => (out = Math.max(out, Math.abs(v - b(t)[i]))));
	return out;
};

test('easings run from 0 to 1 and unknown names are refused', () => {
	for (const family of ['Quad', 'Cubic', 'Sine', 'Back', 'Elastic', 'Bounce', 'Circ']) {
		for (const side of ['In', 'Out', 'InOut']) {
			expect(easing(`ease${side}${family}`)(0)).toBeCloseTo(0, 6);
			expect(easing(`ease${side}${family}`)(1)).toBeCloseTo(1, 6);
		}
	}
	expect(easing('easeInQuad')(0.5)).toBe(0.25);
	expect(() => easing('easeMaybe')).toThrow(/no easing called/);
});

describe('fitting', () => {
	/** Largest change of pace at a key, per tick. */
	const jolts = (keys: Key[], from: number, to: number, loop: 'once' | 'loop' = 'once') => {
		const curve = curveOf(keys, loop), slope = (t: number) => (curve(t + 0.01)[0] - curve(t)[0]) / 0.01;
		return Math.max(...keys.filter(({ t }) => t > from && t < to).map(({ t }) => Math.abs(slope(t) - slope(t - 0.011))));
	};
	test('a slow sine needs few smooth keys: close to the curve, even in pace, also across the seam', () => {
		const wave = sine(60, 10), keys = fitTrack(wave, 60, 'rotation', true);
		expect(keys.length).toBeLessThanOrEqual(8);
		expect(keys.every((k) => k.interp === 'catmullrom' && !k.easing)).toBe(true);
		expect(worst(curveOf(keys, 'loop'), wave, 0, 60)).toBeLessThan(0.5);
		expect(jolts(keys, 0, 60, 'loop')).toBeLessThan(0.05);
		const curve = curveOf(keys, 'loop');
		expect((curve(0.01)[0] - curve(0)[0]) * 100).toBeCloseTo((curve(60)[0] - curve(59.99)[0]) * 100, 1);
	});
	test('fast and slow in one curve: the keys stand closer where it turns, and the pace still does not jump', () => {
		const wave = (t: number): Vec3 => [20 * Math.sin(2 * Math.PI * (t / 40) ** 1.6), 0, 0], keys = fitTrack(wave, 40, 'rotation', false);
		expect(keys.length).toBeLessThan(24);
		expect(worst(curveOf(keys), wave, 0, 40)).toBeLessThan(0.7);
		expect(jolts(keys, 0, 40)).toBeLessThan(0.6);
	});
	test('a corner of the movement stays one: a blow is not rounded off, and nothing swings past it', () => {
		const blow = (t: number): Vec3 => [t < 10 ? 0.4 * t * t : 40, 0, 0], keys = fitTrack(blow, 20, 'rotation', false), curve = curveOf(keys);
		expect(keys.find(({ t }) => t === 10)).toMatchObject({ v: [40, 0, 0], interp: 'linear' });
		for (let t = 10; t <= 20; t += 0.25) expect(curve(t)[0]).toBeCloseTo(40, 1);
		expect(worst(curve, blow, 0, 20)).toBeLessThan(0.8);
	});
	test('with easings only, neighbouring pieces meet at the same pace where one curve can do that', () => {
		const wave = sine(40, 20), keys = [key(0, [0, 0, 0]), ...fit(wave, 0, 40, 'rotation', gecko)];
		expect(keys.length).toBeLessThan(14);
		expect(jolts(keys, 0, 40)).toBeLessThan(1);
	});
	test('a still curve is one key', () => {
		expect(fitTrack(() => [3, 0, 0], 40, 'rotation', true)).toEqual([key(0, [3, 0, 0])]);
	});
	test('a jump inside one tick costs one tick, not an endless search', () => {
		const keys = fit((t) => (t < 5 ? [0, 0, 0] : [40, 0, 0]), 0, 10, 'rotation', gecko);
		expect(keys.map((k) => k.t)).toContain(5);
		expect(curveOf([key(0, [0, 0, 0]), ...keys])(4)).toEqual([0, 0, 0]);
	});
});

describe('playable keys', () => {
	test('GeckoLib keeps its easings, vanilla gets keys instead', () => {
		const keys = [key(0, [0, 0, 0]), key(8, [40, 0, 0], 'easeInCubic')];
		expect(playable(keys, 'rotation', gecko, 'once').keys).toEqual(keys);
		const plain = playable(keys, 'rotation', vanilla, 'once').keys;
		expect(plain.length).toBeGreaterThan(3);
		expect(worst(curveOf(plain), curveOf(keys), 0, 8)).toBeLessThan(0.8);
	});
	test('steps become keys with two values, because exports lose them', () => {
		const keys: Key[] = [{ ...key(0, [0, 0, 0]), interp: 'step' }, key(6, [20, 0, 0])];
		const { keys: out } = playable(keys, 'rotation', gecko, 'once');
		expect(out[1]).toMatchObject({ t: 6, v: [0, 0, 0], post: [20, 0, 0], interp: 'linear' });
	});
	test('smooth keys stay: the export writes them in the way each game draws them', () => {
		const keys = [0, 10, 20, 30].map((t, i): Key => ({ ...key(t, [[0, 12, -5, 0][i], 0, 0]), interp: 'catmullrom' }));
		for (const game of [vanilla, gecko]) expect(playable(keys, 'rotation', game, 'loop')).toEqual({ keys, baked: false });
		expect(playable([keys[0], { ...keys[1], interp: 'bezier' }, keys[2]], 'rotation', gecko, 'once').baked).toBe(true);
	});
	test('Molang is left alone', () => {
		const keys: Key[] = [{ t: 0, v: ['math.sin(query.anim_time * 90)', 0, 0], interp: 'linear' }];
		expect(playable(keys, 'rotation', gecko, 'loop').keys).toEqual(keys);
	});
});

describe('loops', () => {
	const keys = [key(0, [0, 0, 0]), key(9, [20, 0, 0], 'easeInOutSine'), key(24, [0, 0, 0], 'easeInOutSine')];
	test.each([1, 3, 9, 15, 23, -2, 24, 30])('shifted by %i ticks it is the same movement, later', (by) => {
		const moved = shiftLoop(keys, by, 24, 'rotation', gecko);
		const old = curveOf(keys);
		expect(moved[0].t).toBe(0);
		expect(moved[moved.length - 1].t).toBe(24);
		expect(moved[0].v).toEqual(moved[moved.length - 1].v);
		expect(new Set(moved.map((k) => k.t)).size).toBe(moved.length);
		expect(worst(curveOf(moved), (t) => old((((t - by) % 24) + 24) % 24), 0, 24)).toBeLessThan(0.4);
	});
	test('smooth keys stay smooth when they are shifted', () => {
		const wave = sine(40, 15), moved = shiftLoop(fitTrack(wave, 40, 'rotation', true), 7, 40, 'rotation', gecko);
		expect(moved.every((k) => k.interp === 'catmullrom')).toBe(true);
		expect(worst(curveOf(moved, 'loop'), (t) => wave(t - 7), 0, 40)).toBeLessThan(0.7);
	});
	test('keys that miss both ends are joined across the seam', () => {
		const closed = closeLoop([key(6, [10, 0, 0]), key(18, [-10, 0, 0])], 24);
		expect(closed[0].v[0]).toBeCloseTo(0, 5);
		expect(closed[closed.length - 1].v).toEqual(closed[0].v);
		expect(curveOf(closed)(3)[0]).toBeCloseTo(5, 1);
	});
});
