import { faceToUv, FACES, type Cube, type Vec4 } from '@bbmcp/contract';
import { cube, fixture, FIXTURES } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { sharedIslands, uvProblems } from './check.ts';
import { CLEAR, Colors, toHex, type Rgba } from './color.ts';
import type { Form, Plot } from './form.ts';
import { applyOps, linePixels, readPixel, type Bitmap, type PaintOp } from './ops.ts';
import { mirrorPairs, pack, place, projectedUv } from './pack.ts';
import { faceSurface, ringSurface, sheetOf, sheetSurface, type Sheet, type Surface } from './surface.ts';
import { splitTarget } from './targets.ts';

const PALETTE = { locked: false, ramps: [{ name: 'bark', colors: ['#201008', '#5a3a20', '#a07040'] }, { name: 'moss', colors: ['#204020', '#508040'] }] };
const sheet = (width: number, height = width): Sheet => ({ width, height, uvWidth: width, uvHeight: height, frames: 1 });

describe('surface', () => {
	test.each(FIXTURES)('%s: every pixel agrees with the shared UV maths', (name) => {
		const model = fixture(name);
		const texture = model.textures[0];
		let checked = 0;
		for (const part of model.cubes) {
			for (const face of FACES) {
				for (const rotation of [0, 90, 180, 270] as const) {
					for (const flip of [false, true]) {
						const [x1, y1, x2, y2] = part.faces[face].uv;
						const data = { ...part.faces[face], rotation, uv: (flip ? [x2, y1, x1, y2] : [x1, y1, x2, y2]) as Vec4 };
						const surface = faceSurface({ ...part, faces: { ...part.faces, [face]: data } }, face, sheetOf(texture))!;
						for (let y = 0; y < surface.height; y++) {
							for (let x = 0; x < surface.width; x++) {
								const [u, v] = faceToUv(data, (x + 0.5) / surface.width, (y + 0.5) / surface.height);
								const scale = texture.width / texture.uvWidth;
								expect(surface.at(x, y)).toBe(Math.floor(v * scale) * texture.width + Math.floor(u * scale));
								checked++;
							}
						}
					}
				}
			}
		}
		expect(checked).toBeGreaterThan(1000);
	});
	test('around joins east, north, west, south', () => {
		const model = fixture('creature');
		const torso = model.cubes.find((c) => c.name === 'torso')!;
		const s = sheetOf(model.textures[0]);
		const ring = ringSurface(torso, s)!;
		expect([ring.width, ring.height]).toEqual([42, 6]);
		expect(ring.at(11, 2)).toBe(faceSurface(torso, 'north', s)!.at(0, 2));
		expect(ring.at(41, 5)).toBe(faceSurface(torso, 'south', s)!.at(9, 5));
	});
	test('frames, switched off faces, faces outside the bitmap', () => {
		const part = cube(1, 'c', { to: [4, 4, 4] });
		part.faces.north.uv = [0, 0, 4, 4];
		part.faces.south.uv = [14, 0, 18, 4];
		part.faces.east.enabled = false;
		const s: Sheet = { width: 16, height: 48, uvWidth: 16, uvHeight: 16, frames: 3 };
		expect(faceSurface(part, 'north', s, 2)!.at(1, 1)).toBe(33 * 16 + 1);
		expect(faceSurface(part, 'south', s)!.at(3, 0)).toBe(-1);
		expect(faceSurface(part, 'east', s)).toBeNull();
	});
});

describe('colors', () => {
	test('shades, letters and legends', () => {
		const colors = new Colors(PALETTE);
		expect(toHex(colors.parse('bark.1'))).toBe('#201008');
		expect(toHex(colors.parse('d'))).toBe('#204020');
		expect(colors.parse('none')).toEqual(CLEAR);
		expect(() => colors.parse('bark.4')).toThrow(/shades 1 to 3/);
		expect(() => colors.parse('leaf.1')).toThrow(/no ramp "leaf"/);
		expect(() => colors.parse('#ff000080')).toThrow(/half transparent/);
		const legend = colors.legend({ xyz: 'bark', o: '#ff8800' });
		expect(toHex(legend.get('d')!)).toBe('#204020');
		expect(toHex(legend.get('z')!)).toBe('#a07040');
		expect(legend.get('.')).toBeNull();
		expect(() => colors.legend({ xy: 'bark' })).toThrow(/2 characters.*3 shades/);
		expect(() => colors.legend({ '.': '#ffffff' })).toThrow(/keeps a pixel/);
	});
	test('a locked palette names the closest shade', () => {
		const colors = new Colors({ ...PALETTE, locked: true });
		expect(() => colors.parse('#a27142')).toThrow(/not in the locked palette/);
		try {
			colors.parse('#a27142');
		} catch (error) {
			expect((error as { next: string }).next).toContain('bark.3 #a07040');
		}
	});
	test('shading stays on the ramp of the pixel', () => {
		const colors = new Colors(PALETTE);
		expect(toHex(colors.step(colors.parse('moss.1'), 1)!)).toBe('#508040');
		expect(toHex(colors.step(colors.parse('moss.2'), 5)!)).toBe('#508040');
		expect(colors.step([1, 2, 3, 255], 1)).toBeNull();
	});
});

describe('ops', () => {
	const run = (steps: Partial<PaintOp>[], options: { size?: [number, number]; start?: Rgba } = {}) => {
		const [w, h] = options.size ?? [6, 4];
		const bitmap: Bitmap = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
		if (options.start) for (let i = 0; i < w * h; i++) bitmap.data.set(options.start, i * 4);
		const colors = new Colors(PALETTE), touched = new Set<number>(), notes: string[] = [];
		const surface: Surface = sheetSurface('s', sheet(w, h));
		applyOps(steps.map((step) => ({ on: ['s'], ...step }) as PaintOp), { bitmap, colors, touched, notes, surfaces: () => [surface], plot: () => ({}) as Plot, form: () => ({ turn: () => 1 }) as unknown as Form, face: () => null });
		const writer = colors.writer();
		return { notes, touched, rows: Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => writer.char(readPixel(bitmap, y * w + x))).join('')) };
	};
	test('fill, grid, stamp with flip, line, dots', () => {
		const { rows } = run([
			{ op: 'fill', color: 'bark.2' },
			{ op: 'grid', rows: ['a.', '_c'], at: [1, 1] },
			{ op: 'stamp', rows: ['de'], points: [[4, 0], [5, 3]], flip: 'x' },
			{ op: 'line', color: 'bark.3', points: [[3, 1], [5, 3]] },
			{ op: 'dots', color: 'bark.1', points: [[0, 0]] },
		]);
		expect(rows).toEqual(['abbbed', 'babcbb', 'b_cbcb', 'bbbbbc']);
	});
	test('shade: once per pixel, by mask, and it says what it could not do', () => {
		const { rows, notes } = run([{ op: 'fill', color: 'bark.2' }, { op: 'shade', by: 1, points: [[0, 0], [0, 0]] }, { op: 'shade', by: -1, rows: ['x.x'], at: [3, 2] }, { op: 'dots', color: '#123456', points: [[1, 1]] }, { op: 'shade', by: 1, rect: [0, 0, 2, 2] }]);
		expect(rows).toEqual(['ccbbbb', 'c0bbbb', 'bbbaba', 'bbbbbb']);
		expect(notes.join(' ')).toMatch(/1 px on s are in no ramp.*1 px on s were already at the end/);
	});
	test('planes: lighter on top', () => {
		expect(run([{ op: 'planes', ramp: 'bark' }]).rows[0]).toBe('cccccc');
	});
	test('mistakes are named with step, place and size', () => {
		expect(() => run([{ op: 'fill', color: 'bark.1' }, { op: 'grid', rows: ['aaa', 'aa'] }])).toThrow(/Step 2 \(grid on s\): the rows have different lengths \(3, 2\)/);
		expect(() => run([{ op: 'grid', rows: ['aaa'], at: [4, 0] }])).toThrow(/3x1 at 4,0 does not fit, s is 6x4/);
		expect(() => run([{ op: 'grid', rows: ['aQ'] }])).toThrow(/"Q" at column 2, row 1/);
		expect(() => run([{ op: 'fill' }])).toThrow(/needs "color"/);
		expect(() => run([{ op: 'dots', color: 'bark.1', points: [[6, 0]] }])).toThrow(/outside/);
	});
	test('lines have no doubled corners', () => {
		expect(linePixels([0, 0], [5, 2])).toEqual([[0, 0], [1, 0], [2, 1], [3, 1], [4, 2], [5, 2]]);
	});
});

describe('pack', () => {
	const overlaps = (cubes: Cube[], size: number) => uvProblems(cubes, sheet(size));
	const apply = (cubes: Cube[], packed: ReturnType<typeof pack>): Cube[] =>
		cubes.map((c) => {
			const change = packed.cubes.find((p) => p.uuid === c.uuid)!;
			const faces = structuredClone(c.faces);
			for (const [face, uv] of Object.entries(change.faces ?? {})) faces[face as 'up'].uv = uv;
			return { ...c, faces };
		});
	test('places nothing on top of each other and respects what is there', () => {
		const spots = place([{ id: 'a', width: 8, height: 8 }, { id: 'b', width: 8, height: 4 }, { id: 'c', width: 4, height: 4 }], [16, 16], [{ x: 0, y: 0, width: 5, height: 16 }])!;
		expect(Object.fromEntries(spots)).toEqual({ a: [5, 0], b: [5, 8], c: [5, 12] });
		expect(place([{ id: 'a', width: 17, height: 1 }], [16, 16])).toBeNull();
	});
	test('per-face cubes: one pixel per pixel, no overlap, smallest square', () => {
		const { cubes } = fixture('block');
		const packed = pack({ cubes, all: cubes, groups: [], square: true });
		expect(packed.size).toEqual([64, 64]);
		expect(overlaps(apply(cubes, packed), 64)).toEqual([]);
	});
	test('says which size would do', () => {
		const { cubes } = fixture('creature');
		expect(() => pack({ cubes, all: cubes, groups: [], square: false, size: [32, 32] })).toThrow(/do not fit into 32x32/);
	});
	test('finds twins across the middle', () => {
		const { cubes } = fixture('creature');
		expect(mirrorPairs(cubes, 0).map((pair) => pair.map((c) => c.name))).toEqual([['right_eye', 'left_eye'], ['right_front_leg', 'left_front_leg'], ['right_back_leg', 'left_back_leg']]);
	});
	test('projection wraps parts outside the block and never leaves the picture', () => {
		expect(projectedUv({ from: [0, 0, 0], to: [16, 8, 16] }, 'north')).toEqual([0, 8, 16, 16]);
		expect(projectedUv({ from: [6, 16, 6], to: [10, 20, 10] }, 'north')).toEqual([6, 12, 10, 16]);
		for (const face of FACES) for (const v of projectedUv({ from: [-3, 14, 2], to: [5, 21, 9] }, face)) expect(v >= 0 && v <= 16).toBe(true);
	});
});

describe('check', () => {
	test('planted faults are found, the clean model is silent about them', () => {
		const model = fixture('block');
		const s = sheetOf(model.textures[0]);
		expect(uvProblems(model.cubes, s)).toEqual([]);
		const broken = fixture('block').cubes;
		broken[0].faces.north.uv = [60, 0, 72, 2];
		broken[1].faces.up.uv = [0, 0, 4, 4];
		const [x1, y1, x2, y2] = broken[3].faces.north.uv;
		broken[2].faces.north.uv = [x1 + 1, y1, x2 + 1, y2];
		expect(new Set(uvProblems(broken, s).map((p) => p.kind))).toEqual(new Set(['outside', 'density', 'overlap']));
	});
	test('box UV cubes with half pixels', () => {
		const part = cube(1, 'thin', { to: [2.5, 4, 4], boxUv: true });
		expect(uvProblems([part], sheet(16)).map((p) => p.kind)).toContain('fraction');
		expect(uvProblems([{ ...part, boxUv: false }], sheet(16)).map((p) => p.kind)).not.toContain('fraction');
	});
	test('identical islands are shared, not faulty', () => {
		const { cubes, textures } = fixture('creature');
		expect(sharedIslands(cubes).map((group) => group.map((c) => c.name))).toEqual([['right_eye', 'left_eye'], ['right_front_leg', 'left_front_leg'], ['right_back_leg', 'left_back_leg']]);
		expect(uvProblems(cubes, sheetOf(textures[0]))).toEqual([]);
	});
});

test('targets', () => {
	expect(splitTarget('left.leg~3f9a2c.north')).toEqual({ name: 'left.leg~3f9a2c', faces: ['north'], exact: true });
	expect(splitTarget('head').faces).toHaveLength(6);
	expect(splitTarget('leg*.sides').faces).toEqual(['east', 'north', 'west', 'south']);
	expect(() => splitTarget('.north')).toThrow(/names no cube/);
});
