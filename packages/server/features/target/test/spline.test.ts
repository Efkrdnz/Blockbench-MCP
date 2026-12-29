import type { Animation, Vec3 } from '@bbmcp/contract';
import { describe, expect, it } from 'vitest';
import { spline, type GameKey } from '../curves.ts';
import { playGeoAnimations, writeGeoAnimations } from '../geoAnimation.ts';
import { asLines, overSeam } from '../spline.ts';

const LENGTH = 24;
const wave = (t: number): Vec3 => [20 * Math.sin((t / LENGTH) * Math.PI * 2), 8 * Math.cos((t / LENGTH) * Math.PI * 4), 0];
const clip = (loop: 'loop' | 'once', length = LENGTH) => ({ name: 'move.walk', loop, length, tracks: [], ref: 'c', uuid: 'c' }) as unknown as Animation;
const smooth = (ticks: number[], curve = wave): GameKey[] => ticks.map((t) => ({ t, v: curve(t), into: 'catmullrom' }));
const every = (step: number) => Array.from({ length: LENGTH / step + 1 }, (_, i) => i * step);
const pace = (curve: (t: number) => Vec3, a: number, b: number) => curve(b).map((v, i) => (v - curve(a)[i]) / (b - a));
const jump = (curve: (t: number) => Vec3, t: number, h = 0.03) => Math.hypot(...pace(curve, t - 2 * h, t - h).map((v, i) => v - pace(curve, t + h, t + 2 * h)[i]));

/** Plays keys the way the game does after a trip through the file. */
function played(keys: GameKey[], animation: Animation, version: '1.20.1' | '1.21.1') {
	const file = JSON.parse(JSON.stringify(writeGeoAnimations([{ animation, tracks: [{ bone: 'leg', channel: 'rotation', keys }] }])));
	const player = playGeoAnimations(file, version);
	const at = (t: number) => player('move.walk', 'leg', 'rotation', animation.loop === 'loop' ? ((t % LENGTH) + LENGTH) % LENGTH : t)!;
	return { file, at, times: Object.keys(file.animations['move.walk'].bones.leg.rotation) };
}
/** What Blockbench draws: the round before and after count. */
const shown = (keys: GameKey[], t: number): Vec3 => {
	const last = keys.length - 1, i = Math.min(last - 1, keys.findLastIndex((key) => key.t <= t)), x = (t - keys[i].t) / (keys[i + 1].t - keys[i].t);
	return [0, 1, 2].map((k) => spline(x, ...([keys[i - 1] ?? keys[last - 1], keys[i], keys[i + 1], keys[i + 2] ?? keys[1]].map((key) => key.v[k]) as [number, number, number, number]))) as Vec3;
};

describe('splines in the game', () => {
	it.each([['1.21.1', (keys: GameKey[], of: Animation) => overSeam(keys, of, -0.002)], ['1.20.1', asLines]] as const)('%s draws what Blockbench shows, across the loop point too', (version, shape) => {
		const keys = smooth(every(2)), { at } = played(shape(keys, clip('loop')), clip('loop'), version);
		for (let t = 0; t < LENGTH; t += 0.25) shown(keys, t).forEach((v, k) => expect(at(t)[k], `${t}`).toBeCloseTo(v, 1));
		for (const { t } of keys) expect(jump(at, t), `pace at ${t}`).toBeLessThan(0.45);
	});
	it('without help both would limp', () => {
		const keys = smooth(every(2));
		expect(jump(played(keys, clip('loop'), '1.21.1').at, 0)).toBeGreaterThan(1.5);
		expect(jump(played(keys, clip('loop'), '1.20.1').at, 12)).toBeGreaterThan(1.5);
	});
	it('1.21.1 gets a neighbour on both sides of the seam, and no second key at 0, which GeckoLib refuses', () => {
		const { times } = played(overSeam(smooth(every(4)), clip('loop'), -0.002), clip('loop'), '1.21.1');
		expect(times).toEqual(['-0.2', '-0.0001', '0.2', '0.4', '0.6', '0.8', '1.0', '1.2', '1.4']);
	});
	it('leaves alone what is not smooth, does not repeat or is an expression', () => {
		const straight: GameKey[] = every(4).map((t) => ({ t, v: wave(t), into: 'linear' }));
		for (const shape of [overSeam, asLines]) expect(shape(straight, clip('loop'))).toBe(straight);
		expect(overSeam(smooth(every(4)), clip('once'))).toHaveLength(7);
		const formula: GameKey[] = [{ t: 0, v: ['math.sin(3)', 0, 0], into: 'linear' }, { t: 4, v: [0, 0, 0], into: 'catmullrom' }, { t: 24, v: [0, 0, 0], into: 'catmullrom' }];
		for (const shape of [overSeam, asLines]) expect(shape(formula, clip('loop'))).toBe(formula);
	});
	it('a straight way next to a curve stays straight', () => {
		const keys: GameKey[] = [{ t: 0, v: [0, 0, 0], into: 'linear' }, { t: 2, v: [2, 0, 0], into: 'catmullrom' }, { t: 4, v: [9, 0, 0], into: 'catmullrom' }, { t: 5, v: [20, 0, 0], into: 'linear' }, { t: 9, v: [20, 0, 0], into: 'linear' }, { t: 11, v: [15, 0, 0], into: 'catmullrom' }];
		const { at } = played(asLines(keys, clip('once', 11)), clip('once', 11), '1.20.1');
		expect(Math.abs(at(4.5)[0] - 14.5)).toBeLessThan(0.3);
		for (const t of [5.1, 6, 7.5, 8.9]) expect(at(t)[0], `${t}`).toBeCloseTo(20, 1);
		for (const { t, v } of keys) expect(at(t)[0], `${t}`).toBeCloseTo(v[0] as number, 1);
	});
});
