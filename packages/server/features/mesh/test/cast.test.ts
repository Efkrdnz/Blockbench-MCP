import type { Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { castAll, type Kind } from '../cast.ts';
import { columnsOf, type Turning } from '../frame.ts';
import { openMesh, type Opened } from '../open.ts';
import { edit } from '../parts.ts';
import type { Placement } from '../stage.ts';
import { block, dog, free, meshOf, placed, type Solid } from './make.ts';

type Detail = 'plain' | 'standard' | 'detailed' | 'showpiece';
const open = (solids: Solid[], place: Placement, detail: Detail = 'standard', kind: Kind = 'entity', turning: Turning = free) => openMesh('x.glb', meshOf(solids), [], place, { detail, kind, turning });
const build = (opened: Opened, detail: Detail = 'standard', kind: Kind = 'entity', turning: Turning = free) => castAll(opened.volume, opened.parts, { detail, kind, turning, middle: opened.stage.middle, symmetric: opened.symmetric });
const boxes = (casts: ReturnType<typeof build>) => casts.flatMap(({ cubes }) => cubes);
const reachOf = (casts: ReturnType<typeof build>) => [0, 1, 2].map((k) => [Math.min(...boxes(casts).map(({ box }) => box.from[k])), Math.max(...boxes(casts).map(({ box }) => box.from[k] + box.size[k]))]);

describe('a creature in one lump', () => {
	test('falls into body, head, legs in pairs and tail, and each becomes the box it was', () => {
		const opened = open(dog, placed(28)), casts = build(opened);
		expect(opened.symmetric).toBe(true);
		expect(opened.parts.length).toBeGreaterThanOrEqual(6);
		const legs = casts.filter(({ cubes }) => cubes.some(({ box }) => box.from[1] === 0));
		expect(legs).toHaveLength(4);
		expect(legs.filter(({ part }) => part.name.startsWith('left_')).map(({ part }) => part.twin).sort()).toEqual(legs.filter(({ part }) => part.name.startsWith('right_')).map(({ part }) => part.name).sort());
		// Its own left is where x is negative.
		for (const { part, cubes } of legs) expect(Math.sign(cubes[0].box.from[0] + 1)).toBe(part.name.startsWith('left_') ? -1 : 1);
		expect(boxes(casts).length).toBeLessThanOrEqual(10);
		expect(boxes(casts).every(({ frame }) => frame.rotation.every((v) => v === 0))).toBe(true);
		expect(boxes(casts).some(({ box }) => box.size.join() === '6,6,16')).toBe(true);
		expect(reachOf(casts)).toEqual([[-3, 3], [0, 17], [-14, 14]]);
	});

	test('twins are exact mirror images', () => {
		const casts = build(open(dog, placed(28), 'detailed'), 'detailed');
		const left = casts.filter(({ part }) => part.name.startsWith('left_'));
		expect(left.length).toBeGreaterThan(0);
		for (const { part, cubes } of left) {
			const other = casts.find((cast) => cast.part.name === part.twin)!;
			expect(other.cubes.map(({ box }) => [-box.from[0] - box.size[0], box.from[1], box.from[2], ...box.size])).toEqual(cubes.map(({ box }) => [...box.from, ...box.size]));
		}
	});

	test.each([['every face turned inside out', 1], ['half of the faces turned', 2]])('%s: the same model', (_name, every) => {
		const mesh = meshOf(dog), good = build(open(dog, placed(28)));
		for (let t = 0; t < mesh.index.length / 3; t += every) [mesh.index[t * 3], mesh.index[t * 3 + 1]] = [mesh.index[t * 3 + 1], mesh.index[t * 3]];
		const opened = openMesh('x.glb', mesh, [], placed(28), { detail: 'standard', kind: 'entity', turning: free });
		expect(boxes(build(opened)).length).toBe(boxes(good).length);
		expect(reachOf(build(opened))).toEqual(reachOf(good));
	});

	test('units, axes and place in the file do not matter', () => {
		// z up, a hundred times as large, far away from the middle, looking along +x.
		const far = dog.map((solid) => ({ ...solid, bend: ([x, y, z]: readonly number[]) => [-z * 100 + 5000, x * 100 - 700, y * 100 + 90] }));
		const mesh = meshOf(far), wanted = reachOf(build(open(dog, placed(28))));
		expect(reachOf(build(openMesh('x.fbx', mesh, [], placed(28, { up: 'z', front: 'x' }), { detail: 'standard', kind: 'entity', turning: free })))).toEqual(wanted);
	});
});

test('more detail never means fewer cubes, and plain means one per part', () => {
	const counts = (['plain', 'standard', 'detailed', 'showpiece'] as const).map((detail) => boxes(build(open(dog, placed(56), detail), detail)).length);
	expect([...counts].sort((a, b) => a - b)).toEqual(counts);
	const plain = build(open(dog, placed(28), 'plain'), 'plain');
	expect(plain.every(({ cubes }) => cubes.length <= 2)).toBe(true);
});

describe('thin things', () => {
	const tilt = (degrees: number) => ([x, y, z]: readonly number[]) => {
		const a = (degrees * Math.PI) / 180;
		return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
	};
	test('a leaning sheet is a plane at that angle', () => {
		const opened = open([{ from: [-10, -0.05, -6], to: [10, 0.05, 6], bend: tilt(30) }], placed(20)), [cast] = build(opened);
		expect(cast.form).toBe('sheet');
		const [{ box, frame }] = cast.cubes, thin = box.size.indexOf(0), normal = columnsOf(frame.rotation)[thin];
		expect(thin).toBeGreaterThanOrEqual(0);
		expect(Math.abs(normal[0] * -Math.sin(Math.PI / 6) + normal[1] * Math.cos(Math.PI / 6))).toBeGreaterThan(0.99);
	});

	test('a wing that bends is two planes', () => {
		const wing: Solid = { from: [0, -0.05, -8], to: [30, 0.05, 8], bend: ([x, y, z]) => [x, y + (x < 14 ? x * 0.6 : 14 * 0.6 - (x - 14) * 0.4), z] };
		const [cast] = build(open([wing], placed(32)));
		expect(cast.form).toBe('sheet');
		expect(cast.cubes).toHaveLength(2);
		expect(cast.cubes.every(({ box }) => box.size.includes(0))).toBe(true);
	});

	test('a plate of a pixel stays a plate', () => {
		const [cast] = build(open([{ from: [-10, 0, -6], to: [10, 1, 6] }], placed(20)));
		expect(cast.form).toBe('boxes');
		expect(cast.cubes[0].box.size).toEqual([20, 1, 12]);
	});
});

describe('bent things', () => {
	/** A quarter of a ring, 3 px thick, on a body. */
	const horn: Solid = { from: [-1.5, 0, 0], to: [1.5, 3, 24], object: 'horn', bend: ([x, y, z]) => { const a = (z / 24) * 1.7, r = 14 - y; return [x, 8 + Math.sin(a) * r, 14 - Math.cos(a) * r]; } };
	const body: Solid = { from: [-6, 0, -6], to: [6, 8, 6], object: 'body' };
	test('become a row of turned boxes, only about the axis across the bend', () => {
		const casts = build(open([body, horn], placed(26), 'detailed'), 'detailed'), cast = casts.find(({ part }) => part.name === 'horn')!;
		expect(cast.form).toBe('bent');
		expect(cast.cubes.length).toBeGreaterThanOrEqual(3);
		for (const { frame, box } of cast.cubes) {
			expect(frame.rotation.slice(1)).toEqual([0, 0]);
			expect(box.from[0] * 2 + box.size[0]).toBeCloseTo(0, 0);
		}
	});

	test('blocks and items of the game only get the angles they can have', () => {
		const opened = open([body, horn], placed(26, { middle: 8 }), 'detailed', 'block', block), casts = build(opened, 'detailed', 'block', block);
		for (const { frame } of boxes(casts)) {
			expect(frame.rotation.filter((v) => v).length).toBeLessThanOrEqual(1);
			for (const v of frame.rotation) expect(Math.abs(v) % 22.5).toBe(0);
		}
	});
});

describe('correcting parts', () => {
	const fresh = () => open([{ from: [-4, 0, -4], to: [4, 20, 4] }, { from: [-10, 12, -2], to: [10, 16, 2] }], placed(20));
	const cells = (opened: Opened) => opened.parts.reduce((sum, { cells }) => sum + cells.length, 0);

	test('cut takes a box out, and its twin on the other side', () => {
		const opened = fresh(), before = cells(opened);
		edit(opened, { cut: [{ part: '*', name: 'left_arm', from: [-20, 10, -5], to: [-4, 18, 5] }] });
		const [left, right] = ['left_arm', 'right_arm'].map((name) => opened.parts.find((part) => part.name === name)!);
		expect(left.twin).toBe('right_arm');
		expect(left.cells.length).toBe(right.cells.length);
		expect(cells(opened)).toBe(before);
		// A pixel inside the body, so that no gap opens when it moves.
		const cast = build(opened).find(({ part }) => part.name === 'left_arm')!;
		expect(cast.cubes.map(({ box }) => [box.from, box.size])).toEqual([[[-10, 12, -2], [7, 4, 4]]]);
	});

	test('split divides along lines, join and rename keep every cell, set decides form and number', () => {
		const opened = open([{ from: [-3, 0, -3], to: [3, 30, 3] }], placed(30)), before = cells(opened), [{ name }] = opened.parts;
		edit(opened, { split: [{ part: name, lines: { shaft: [[0, 0, 0], [0, 20, 0]], head: [[0, 22, 0], [0, 30, 0]] } }] });
		expect(opened.parts.map((part) => [part.name, part.parent])).toEqual([['shaft', null], ['head', 'shaft']]);
		expect(cells(opened)).toBe(before);
		edit(opened, { join: [['shaft', 'head']], rename: { shaft: 'pole' }, set: { pole: { cubes: 3, as: 'boxes', turn: 'straight' } } });
		expect(opened.parts.map((part) => [part.name, part.cells.length, part.form, part.boxes])).toEqual([['pole', before, 'boxes', 3]]);
	});

	test('a mistake is told and changes nothing', () => {
		const opened = fresh(), names = opened.parts.map(({ name, cells }) => [name, cells.length]);
		expect(() => edit(opened, { cut: [{ part: '*', name: 'arm', from: [-10, 12, -2], to: [-4, 16, 2] }, { part: '*', name: 'hat', from: [0, 90, 0], to: [1, 91, 1] }] })).toThrow(/Nothing of \* lies in the box for "hat"/);
		expect(() => edit(opened, { rename: { nose: 'snout' } })).toThrow(/no part "nose"/);
		expect(opened.parts.map(({ name, cells }) => [name, cells.length])).toEqual(names);
	});
});

test('objects of the file are parts, with their names', () => {
	const opened = open([{ from: [-1, 10, -3], to: [1, 40, 3], object: 'Blade_low' }, { from: [-2, 8, -8], to: [2, 10, 8], object: 'SM_Guard' }, { from: [-1, 0, -1], to: [1, 8, 1], object: 'Grip' }], placed(40), 'standard', 'item');
	expect(opened.parts.map(({ name }) => name).sort()).toEqual(['blade', 'grip', 'guard']);
	const casts = build(opened, 'standard', 'item');
	expect(boxes(casts).map(({ box }) => box.size as Vec3).sort()).toEqual([[2, 31, 6], [2, 9, 2], [4, 2, 16]]);
});
