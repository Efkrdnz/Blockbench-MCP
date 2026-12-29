import type { FaceName } from '@bbmcp/contract';
import { expect, test } from 'vitest';
import { cube, gecko, vanilla } from '../../flat/test/help.ts';
import { cloudOf, reduce, sample, type FaceMap } from '../bake.ts';
import { openMesh } from '../open.ts';
import { free, meshOf, placed, type Solid } from './make.ts';

const map = (w: number, h: number, colour: (x: number, y: number) => readonly number[], stuff = -1): FaceMap => ({ cube: { uuid: `${w}${h}${stuff}` } as never, face: 'north', fine: 1, kind: 'soft', w, h, rgb: Float32Array.from({ length: w * h }, (_, i) => i).length ? Float32Array.from(Array.from({ length: w * h }, (_, i) => colour(i % w, Math.floor(i / w))).flat()) : new Float32Array(), solid: new Uint8Array(w * h).fill(1), stuff: new Int16Array(w * h).fill(stuff) });
const hexes = ({ pictures }: ReturnType<typeof reduce>) => [...pictures.values()].flatMap((faces) => Object.values(faces).flatMap(({ w, h, data }) => Array.from({ length: w * h }, (_, i) => [...data.subarray(i * 4, i * 4 + 3)].map((v) => v.toString(16).padStart(2, '0')).join(''))));

test('two paints with noise become two ramps, and every pixel is one of their shades', () => {
	const noise = (x: number, y: number) => ((x * 7 + y * 13) % 11) - 5;
	const made = reduce([map(16, 16, (x, y) => (x < 10 ? [190, 90, 40] : [60, 70, 160]).map((v) => v + noise(x, y) * 3))], { ramps: 5 });
	expect(made.palette.ramps).toHaveLength(2);
	const known = new Set(made.palette.ramps.flatMap(({ colors }) => colors.map((hex) => hex.slice(1))));
	expect(hexes(made).every((hex) => known.has(hex))).toBe(true);
	expect(made.share.map(({ pixels }) => pixels)).toEqual([160, 96]);
});
test('one stray pixel of a close colour goes, a bright eye stays', () => {
	const made = reduce([map(12, 12, (x, y) => (x === 3 && y === 3 ? [150, 150, 60] : x === 8 && y === 4 ? [255, 255, 255] : [120, 110, 60])), map(8, 8, () => [150, 150, 60]), map(6, 6, () => [255, 255, 255])], { ramps: 4 });
	const face = [...made.pictures.values()][0].north!, at = (x: number, y: number) => [...face.data.subarray((y * 12 + x) * 4, (y * 12 + x) * 4 + 3)];
	expect(at(3, 3)).toEqual(at(4, 4));
	expect(at(8, 4)[0]).toBeGreaterThan(220);
});
test('dark leather and dark iron stay two, when the file keeps them apart, under the names it has', () => {
	const made = reduce([map(8, 8, (x) => [44 + x * 3, 24 + x * 2, 18 + x], 0), map(9, 8, (x) => [30 + x * 3, 29 + x * 3, 36 + x * 3], 1)], { ramps: 5, materials: ['Leather', 'Iron_mat'] });
	expect(made.palette.ramps.map(({ name }) => name).sort()).toEqual(['iron', 'leather']);
});

/** Red to the left, green to the right, blue on top. */
const box: Solid[] = [{ from: [-4, 0, -4], to: [0, 6, 4], color: [200, 30, 30] }, { from: [0, 0, -4], to: [4, 6, 4], color: [30, 180, 40] }, { from: [-4, 6, -4], to: [4, 8, 4], color: [40, 60, 210] }];
const opened = (solids: Solid[]) => openMesh('x.glb', meshOf(solids), [], placed(8), { detail: 'standard', kind: 'entity', turning: free });
const look = (maps: FaceMap[], face: FaceName, x: number, y: number) => { const m = maps.find((one) => one.face === face)!, [r, g, b] = m.rgb.subarray((y * m.w + x) * 3, (y * m.w + x) * 3 + 3); return r > 120 ? 'red' : g > 120 ? 'green' : b > 120 ? 'blue' : `${r},${g},${b}`; };

test('colours land on the side, and at the end of that side, where the file has them', () => {
	const source = opened(box), snapshot = gecko({ cubes: [cube(1, 'block', { from: [-4, 0, -4], to: [4, 8, 4] })] });
	const maps = sample(source, cloudOf(source), snapshot, snapshot.cubes);
	expect([look(maps, 'west', 3, 5), look(maps, 'east', 3, 5), look(maps, 'up', 3, 3), look(maps, 'west', 3, 0)]).toEqual(['red', 'green', 'blue', 'blue']);
	// North is seen from the front: what lies at +x is on its left there.
	expect([look(maps, 'north', 0, 6), look(maps, 'north', 7, 6), look(maps, 'south', 0, 6), look(maps, 'south', 7, 6)]).toEqual(['green', 'red', 'red', 'green']);
});
test('a plane gets holes where the file has nothing, both sides in GeckoLib and one in vanilla', () => {
	const leaf: Solid[] = [{ from: [-4, 0.45, -4], to: [4, 0.55, 0], color: [30, 180, 40] }], source = opened(leaf);
	const part = [cube(2, 'leaf', { from: [-4, 0, -4], to: [4, 0, 4], boxUv: true })];
	const [both, one] = [gecko({ cubes: part }), vanilla({ cubes: part })].map((snapshot) => sample(source, cloudOf(source), snapshot, snapshot.cubes));
	expect(both.map(({ face }) => face).sort()).toEqual(['down', 'up']);
	expect(one.map(({ face }) => face)).toEqual(['up']);
	const holes = one[0].solid.reduce((sum, v) => sum + (v ? 0 : 1), 0);
	expect(holes).toBeGreaterThanOrEqual(24);
	expect(holes).toBeLessThanOrEqual(40);
});
