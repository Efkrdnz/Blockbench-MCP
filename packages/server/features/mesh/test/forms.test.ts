import type { Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { castAll, type Kind } from '../cast.ts';
import { openMesh } from '../open.ts';
import { edit, type Edits } from '../parts.ts';
import { dog, free, meshOf, placed, type Solid } from './make.ts';

const cast = (solids: Solid[], size: number, detail: 'standard' | 'detailed' | 'showpiece', kind: Kind, edits: Edits = {}) => {
	const opened = openMesh('x.glb', meshOf(solids), [], placed(size), { detail, kind, turning: free });
	if (Object.keys(edits).length) edit(opened, edits);
	return { opened, casts: castAll(opened.volume, opened.parts, { detail, kind, turning: free, middle: opened.stage.middle, symmetric: opened.symmetric }) };
};
const ends = (cubes: { box: { from: Vec3; size: Vec3 } }[], k: number) => [Math.min(...cubes.map(({ box }) => box.from[k])), Math.max(...cubes.map(({ box }) => box.from[k] + box.size[k]))];

/** A sabre in slices: a straight side towards +z, a belly towards -z, a point on top. */
const sabre: Solid[] = [
	...Array.from({ length: 40 }, (_, y): Solid => ({ from: [-0.8, y + 8, 2 - Math.max(0.3, 6 * Math.sqrt(1 - ((y - 8) / 32) ** 2 || 0) * (y < 8 ? 1 : 1))], to: [0.8, y + 9, 2], object: 'blade' })),
	{ from: [-1, -4, -1], to: [1, 8, 1], object: 'grip' },
	...[1.2, 2.2, 1.6, 0.8].map((r, k): Solid => ({ from: [-r, -5 - k, -r], to: [r, -4 - k, r], object: 'pommel' })),
];

describe('a sabre', () => {
	const { casts } = cast(sabre, 57, 'detailed', 'item'), of = (name: string) => casts.find(({ part }) => part.name === name)!;
	test('has one straight side in one line and a belly of several pieces', () => {
		const { cubes, why } = of('blade'), edge = cubes.filter(({ name }) => name!.includes('edge')), back = cubes.filter(({ name }) => !name!.includes('edge'));
		expect(why).toContain('blade');
		expect(back.length).toBeGreaterThan(1);
		const [rows] = [[edge, back]].map((two) => two.map((list) => list.map(({ frame }) => frame.rotation[0])));
		const straight = rows.filter((angles) => Math.max(...angles) - Math.min(...angles) < 3);
		expect(straight).toHaveLength(1);
	});
	test('ends in a point no thicker than two pixels', () => {
		const top = of('blade').cubes.reduce((a, b) => (b.box.from[1] + b.box.size[1] > a.box.from[1] + a.box.size[1] ? b : a));
		expect(top.box.size[2]).toBeLessThanOrEqual(2);
	});
	test('is held by a core with wraps, on a stepped pommel', () => {
		const grip = of('grip').cubes, pommel = of('pommel').cubes;
		expect(grip.filter(({ name }) => name!.includes('wrap')).length).toBeGreaterThanOrEqual(2);
		expect(Math.min(...grip.map(({ box }) => box.size[0]))).toBeGreaterThanOrEqual(2);
		expect(new Set(pommel.map(({ box }) => box.size[0])).size).toBeGreaterThanOrEqual(2);
	});
});

describe('a leg', () => {
	const leg = (x: number): Solid[] => [
		{ from: [x - 1.5, 9, -3], to: [x + 1.5, 16, 3] }, { from: [x - 1, 2, 0], to: [x + 1, 9, 2.4] }, { from: [x - 1, 0, -2], to: [x + 1, 2, 2.4] },
	];
	const beast: Solid[] = [{ from: [-5, 14, -10], to: [5, 24, 10] }, ...[-3.5, 3.5].flatMap(leg)];
	const { casts } = cast(beast, 24, 'detailed', 'entity', { cut: [{ part: '*', name: 'left_leg', from: [-6, 0, -4], to: [0, 14, 4] }], set: { left_leg: { as: 'limb' } } });
	const one = casts.find(({ part }) => part.name === 'left_leg')!;
	test('is thigh, shank and foot, each standing on the one below', () => {
		expect(one.cubes.length).toBeGreaterThanOrEqual(3);
		const up = one.cubes.map(({ box }) => box).sort((a, b) => a.from[1] - b.from[1]);
		expect(up[0].from[1]).toBe(0);
		for (let k = 1; k < up.length; k++) {
			expect(up[k].from[1]).toBe(up[k - 1].from[1] + up[k - 1].size[1]);
			expect(Math.min(up[k].from[2] + up[k].size[2], up[k - 1].from[2] + up[k - 1].size[2]) - Math.max(up[k].from[2], up[k - 1].from[2])).toBeGreaterThanOrEqual(2);
		}
		// The foot looks to the front.
		expect(up[0].from[2]).toBeLessThan(up[1].from[2]);
	});
	test('has a mirror image that hangs on its own side', () => {
		const other = casts.find(({ part }) => part.name === 'right_leg')!;
		expect(ends(other.cubes, 0)).toEqual(ends(one.cubes, 0).map((v) => -v || 0).reverse());
	});
});

test('what hangs on a left part hangs on the right one on the other side', () => {
	const { opened } = cast(dog, 40, 'detailed', 'entity'), left = opened.parts.filter(({ name }) => /^left_.*leg/.test(name)).map(({ name }) => name);
	expect(left.length).toBeGreaterThanOrEqual(2);
	edit(opened, { cut: [{ part: left[0], name: 'left_paw', from: [-20, 0, -40], to: [0, 2.5, 40] }], parent: { left_paw: left[0] } });
	expect(opened.parts.find(({ name }) => name === 'right_paw')!.parent).toBe(left[0].replace('left_', 'right_'));
});

test('nothing floats: every part touches what it hangs on', () => {
	for (const detail of ['standard', 'detailed', 'showpiece'] as const) for (const one of cast(dog, 40, detail, 'entity').casts) expect(one.gap ?? false).toBe(false);
});
