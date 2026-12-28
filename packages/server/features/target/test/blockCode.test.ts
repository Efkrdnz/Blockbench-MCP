import { FACES, type Cube, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { cube, fixture, model } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { blockCode, fillsBlock, outline, type Box } from '../blockCode.ts';
import { explain, shortCubes } from '../causes.ts';
import type { Destination } from '../placement.ts';
import { otherSide } from '../sides.ts';

const to: Destination = { folder: '.', mod: true, resources: '', java: '', modId: 'frogs', name: 'chest', package: 'x', minecraft: '1.20.1', mappings: 'mojmap' };
const made = (...boxes: Box[]) => model({ cubes: boxes.map(([a, b, c, d, e, f], i) => cube(i + 1, `part${i}`, { from: [a, b, c], to: [d, e, f] })) });
const covered = (boxes: Box[], [x, y, z]: Vec3) => boxes.some((b) => x >= b[0] && y >= b[1] && z >= b[2] && x <= b[3] && y <= b[4] && z <= b[5]);

describe('the shape of a block', () => {
	test('a box, a table and a lamp get one, two and three boxes', () => {
		expect(outline(made([0, 0, 1, 16, 12, 15], [2, 12, 2, 14, 12.02, 14]))).toEqual([[0, 0, 1, 16, 12, 15]]);
		expect(outline(made([6, 0, 6, 10, 13, 10], [0, 13, 0, 16, 16, 16]))).toEqual([[6, 0, 6, 10, 13, 10], [0, 13, 0, 16, 16, 16]]);
		expect(outline(made([2, 0, 2, 14, 2, 14], [7, 2, 7, 9, 12, 9], [3, 12, 3, 13, 16, 13]))).toHaveLength(3);
	});
	test('everything inside the block is covered, turned parts too, and nothing reaches out of it', () => {
		for (const snapshot of [fixture('block'), made([-4, 0, 6, 20, 3, 10], [7, 3, 7, 9, 24, 9])]) {
			const boxes = outline(snapshot);
			for (const part of snapshot.cubes) {
				const middle = part.from.map((v, i) => Math.min(16, Math.max(0, (v + part.to[i]) / 2))) as Vec3;
				expect(covered(boxes, middle)).toBe(true);
			}
			expect(Math.min(...boxes.flat())).toBeGreaterThanOrEqual(0);
			expect(Math.max(...boxes.flat())).toBeLessThanOrEqual(16);
		}
	});
	test('a flat plane can be hit, a model around x/z 0 is moved into the block', () => {
		expect(outline(made([0, 0, 0, 16, 0, 16]))).toEqual([[0, 0, 0, 16, 0.5, 16]]);
		expect(outline(made([-8, 0, -4, 8, 8, 4]), true)).toEqual([[0, 0, 4, 16, 8, 12]]);
	});
	test('full means all six sides without a gap', () => {
		expect(fillsBlock(made([0, 0, 0, 16, 16, 16]))).toBe(true);
		expect(fillsBlock(made([0, 0, 0, 16, 8, 16], [0, 8, 0, 16, 16, 16]))).toBe(true);
		expect(fillsBlock(made([0, 0, 0, 16, 15, 16]))).toBe(false);
		const open = made([0, 0, 0, 16, 16, 16]);
		open.cubes[0].faces.up.enabled = false;
		expect(fillsBlock(open)).toBe(false);
	});
	test('a full cube needs no code, a cage only its property', () => {
		expect(blockCode({ to, facing: false, full: true, boxes: [[0, 0, 0, 16, 16, 16]] })).toEqual([]);
		expect(blockCode({ to: { ...to, mappings: 'yarn' }, facing: false, full: false, boxes: [[0, 0, 0, 16, 16, 16]] })).toEqual([expect.stringContaining('.nonOpaque()')]);
	});
	test('a shape that a quarter turn does not change is written once', () => {
		expect(blockCode({ to, facing: true, full: false, boxes: [[2, 0, 2, 14, 9, 14]] }).filter((line) => line.includes('VoxelShape '))).toHaveLength(2);
	});
});

/** A chest whose four sides carry the same grain, and on the front a mark if wanted. */
function chest(mark: boolean, size: Vec3 = [14, 12, 14]): Snapshot {
	const from = size.map((v, i) => (i === 1 ? 0 : 8 - v / 2)) as Vec3;
	const box = cube(1, 'box', { from, to: from.map((v, i) => v + size[i]) as Vec3 });
	FACES.forEach((side, i) => (box.faces[side] = { uv: [i * 16, 0, i * 16 + 16, 16], texture: 't~000009', rotation: 0, enabled: true }));
	const pixels = new Uint8Array(96 * 16 * 4);
	let seed = 7;
	for (let i = 0; i < pixels.length; i += 4) {
		seed = (seed * 1103515245 + 12345) >>> 0;
		const grain = ((seed >>> 16) % 41) - 20, x = (i / 4) % 96, y = Math.floor(i / 4 / 96);
		const dark = mark && FACES[Math.floor(x / 16)] === 'north' && x % 16 > 3 && x % 16 < 12 && y > 4 && y < 11 ? -70 : 0;
		pixels.set([150 + grain + dark, 120 + grain + dark, 80 + grain + dark, 255], i);
	}
	return model({ cubes: [box], pixels: { 't~000009': pixels }, textures: [{ kind: 'texture', ref: 't~000009', uuid: '00000900-0000-0000-0000-000000000000', name: 't', width: 96, height: 16, uvWidth: 96, uvHeight: 16, renderMode: 'default', hash: 'x' }] });
}
test('grain is no front, a mark is one, and so is another width', () => {
	expect(otherSide(chest(false))).toBeUndefined();
	expect(otherSide(chest(true))).toMatch(/left|right|back/);
	expect(otherSide(chest(false, [16, 12, 6]))).toMatch(/left|right/);
});

describe('causes', () => {
	const boxed = (size: Vec3, laid: Vec3): Cube => {
		const part = cube(5, 'tusk', { from: [1, 2, 3], to: [1 + size[0], 2 + size[1], 3 + size[2]] });
		part.boxUv = true;
		part.faces.north.uv = [0, 0, laid[0], laid[1]];
		part.faces.east.uv = [0, 0, laid[2], laid[1]];
		return part;
	};
	test('a hair under a whole size is named with the call that repairs it, a real half pixel is not', () => {
		const [{ message }] = shortCubes([boxed([4.99999, 1, 1], [4, 1, 1])]);
		expect(message).toContain('a hair short of 5 px along x');
		expect(message).toContain('bb_edit change [{"ref":"tusk~000005","from":[1,2,3],"size":[5,1,1]}]');
		expect(shortCubes([boxed([5, 1, 1], [5, 1, 1]), boxed([4.5, 1, 1], [4, 1, 1])])).toEqual([]);
	});
	test('faces of one cube share a line, a cube turned inside out says so', () => {
		const snapshot = made([0, 0, 0, 1, 1, 1]);
		snapshot.cubes[0].to = [-5, 1, 1];
		const { ref } = snapshot.cubes[0], wrong = 'right place, wrong part of the texture';
		expect(explain(snapshot, [`${ref} north: ${wrong}`, 'something else', `${ref} up: ${wrong}`])).toEqual([
			`${ref} north, up: ${wrong}. Cause: its size is -5,1,1, "to" lies before "from", and the game lays out its texture the other way. Fix: bb_edit change [{"ref":"${ref}","from":[-5,0,0],"size":[5,1,1]}]`, 'something else',
		]);
	});
});
