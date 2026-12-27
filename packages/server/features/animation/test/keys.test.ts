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
	test('a slow sine needs few keys with easings and more without, and both stay close', () => {
		const wave = sine(60, 10);
		const [soft, hard] = [fitTrack(wave, 60, 'rotation', gecko), fitTrack(wave, 60, 'rotation', vanilla)];
		expect(soft.length).toBeLessThanOrEqual(6);
		expect(hard.length).toBeGreaterThan(soft.length);
		expect(hard.every((k) => !k.easing)).toBe(true);
		for (const keys of [soft, hard]) expect(worst(curveOf(keys), wave, 0, 60)).toBeLessThan(0.4);
	});
	test('a still curve is one key', () => {
		expect(fitTrack(() => [3, 0, 0], 40, 'rotation', gecko)).toEqual([key(0, [3, 0, 0])]);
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
	test('splines are rewritten: the game bends them by other rules than Blockbench', () => {
		const keys = [0, 10, 20, 30].map((t, i): Key => ({ ...key(t, [[0, 12, -5, 0][i], 0, 0]), interp: 'catmullrom' }));
		const { keys: out } = playable(keys, 'rotation', vanilla, 'loop');
		expect(out.every((k) => k.interp === 'linear')).toBe(true);
		expect(worst(curveOf(out), curveOf(keys, 'loop'), 0, 30)).toBeLessThan(0.7);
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
	test('keys that miss both ends are joined across the seam', () => {
		const closed = closeLoop([key(6, [10, 0, 0]), key(18, [-10, 0, 0])], 24);
		expect(closed[0].v[0]).toBeCloseTo(0, 5);
		expect(closed[closed.length - 1].v).toEqual(closed[0].v);
		expect(curveOf(closed)(3)[0]).toBeCloseTo(5, 1);
	});
});
