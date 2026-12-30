import { boxUvFaces, FACES, type Cube, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { cube, fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { Colors } from './color.ts';
import { Form } from './form.ts';
import { MATERIALS } from './material.ts';
import { FINE_TILES } from './fine.ts';
import { applyOps, closeSeams, readPixel, type Bitmap, type Maker, type PaintOp } from './ops.ts';
import { sideSurface, type Side } from './side.ts';
import { faceSurface, type Sheet, type Surface } from './surface.ts';
import { TILES } from './tiles.ts';

const SHADES = ['#302010', '#403020', '#504030', '#605040', '#706050', '#807060'];
const PALETTE = { locked: false, ramps: [{ name: 'hide', colors: SHADES }, { name: 'moss', colors: ['#103010', '#204020', '#305030', '#406040', '#507050'] }, { name: 'eye', colors: ['#101018', '#f0c040'] }] };
const SHEET: Sheet = { width: 256, height: 256, uvWidth: 256, uvHeight: 256, frames: 1 };

/** Cubes with box UV, one below the other on the texture. */
function model(...boxes: { from: Vec3; to: Vec3; rotation?: Vec3 }[]): Snapshot {
	let y = 0;
	const cubes = boxes.map(({ from, to, rotation }, i) => {
		const size = to.map((v, a) => v - from[a]) as Vec3;
		const out: Cube = { ...cube(i + 1, `c${i + 1}`, { from, to, boxUv: true }), rotation: rotation ?? [0, 0, 0], uvOffset: [0, y] };
		const uv = boxUvFaces(size, [0, y], false, false);
		for (const face of FACES) out.faces[face] = { ...out.faces[face], uv: uv[face] };
		y += size[1] + size[2];
		return out;
	});
	return { ...fixture('creature'), bones: [], others: [], cubes: cubes.map((c) => ({ ...c, parent: null })) };
}
function painter(snapshot: Snapshot, sheet: Sheet = SHEET, fresh?: Map<number, Maker>) {
	const bitmap: Bitmap = { width: sheet.width, height: sheet.height, data: new Uint8ClampedArray(sheet.width * sheet.height * 4) };
	const colors = new Colors(PALETTE), form = new Form(snapshot), notes: string[] = [];
	const known = new Map<Surface, { cube: Cube; face: FaceName }>();
	const surfaceOf = (target: string) => {
		const [name, face] = target.split('.') as [string, FaceName | 'all'];
		const part = snapshot.cubes.find((c) => c.name === name)!;
		return (face === 'all' ? FACES : [face]).flatMap((side) => {
			const surface = faceSurface(part, side, sheet);
			if (surface) known.set(surface, { cube: part, face: side });
			return surface ?? [];
		});
	};
	const plot = (surface: Surface) => {
		const at = known.get(surface);
		return at && form.plot(at.cube, at.face, surface.width, surface.height);
	};
	const seenFrom = (side: Side, on: string[]) => sideSurface(side, on.flatMap(surfaceOf).map((surface) => ({ surface, plot: plot(surface)! })), form)!;
	return {
		notes, seenFrom,
		seams: () => snapshot.cubes.forEach((part) => closeSeams(part, { face: (c, side) => surfaceOf(`${c.name}.${side}`)[0] ?? null, plot, form: () => form, colors, bitmap }, (at, color) => void bitmap.data.set(color, at * 4))),
		paint: (...steps: PaintOp[]) =>
			applyOps(steps, { bitmap, colors, notes, fresh, touched: new Set(), surfaces: (on, side) => (side && side !== 'along' ? [seenFrom(side, on)] : on.flatMap(surfaceOf)), form: () => form, plot, face: (part, side) => surfaceOf(`${part.name}.${side}`)[0] ?? null }),
		/** Shade numbers from 1, 0 for empty. */
		rows: (target: string) => {
			const [surface] = surfaceOf(target);
			return Array.from({ length: surface.height }, (_, y) => Array.from({ length: surface.width }, (_, x) => {
				const color = readPixel(bitmap, surface.at(x, y));
				return color[3] ? (colors.shadeOf(color)?.step ?? -1) : 0;
			}));
		},
	};
}
const everything = (snapshot: Snapshot) => snapshot.cubes.map((c) => `${c.name}.all`);

describe('tiles', () => {
	test.each(Object.entries(TILES))('%s is a clean rectangle and mostly quiet', (_name, { rows }) => {
		expect(new Set(rows.map((row) => row.length)).size).toBe(1);
		expect(rows.join('')).toMatch(/^[DdlL.,'_]+$/);
	});
});

describe('sides', () => {
	const faces = (side: Side, turn: number) => painter(model({ from: [-4, 0, -4], to: [4, 8, 4], rotation: [0, turn, 0] })).seenFrom(side, ['c1.all']).faces!.map((face) => face.split('.').at(-1)!).sort();
	test('a cube turned a little keeps its front out of a drawing on its side', () => {
		for (const turn of [0, 22.5, -22.5, 30]) {
			expect(faces('left', turn)).toHaveLength(1);
			expect(faces('right', turn)).toHaveLength(1);
			expect(faces('left', turn)).not.toEqual(faces('front', turn));
		}
	});
	test('at 45 degrees a face belongs to both sides', () => {
		expect(faces('left', 45)).toHaveLength(2);
		expect(faces('front', 45)).toHaveLength(2);
	});
});

describe('material', () => {
	test('drawings run on over cubes that lie in one plane', () => {
		const one = model({ from: [0, 0, 0], to: [16, 10, 6] }), two = model({ from: [0, 0, 0], to: [7, 10, 6] }, { from: [7, 0, 0], to: [16, 10, 6] });
		for (const kind of ['fur', 'stone', 'cloth', 'moss', 'scales', 'bricks'] as const) {
			const [whole, parts] = [painter(one), painter(two)];
			whole.paint({ op: 'material', on: everything(one), kind, ramp: 'hide', level: 4 });
			parts.paint({ op: 'material', on: everything(two), kind, ramp: 'hide', level: 4 });
			for (const face of ['north', 'south', 'up'] as const) {
				const [left, right] = face === 'north' ? ['c2', 'c1'] : ['c1', 'c2'];
				const second = parts.rows(`${right}.${face}`);
				expect(parts.rows(`${left}.${face}`).map((row, y) => [...row, ...second[y]]), `${kind} ${face}`).toEqual(whole.rows(`c1.${face}`));
			}
		}
	});
	test('every material uses several shades and leaves no pixel empty', () => {
		const shape = model({ from: [0, 0, 0], to: [12, 14, 9] });
		for (const kind of MATERIALS) {
			const { paint, rows, notes } = painter(shape);
			paint({ op: 'material', on: ['c1.all'], kind, ramp: 'hide', level: 3 });
			const pixels = FACES.flatMap((face) => rows(`c1.${face}`).flat());
			expect(Math.min(...pixels), kind).toBeGreaterThan(0);
			expect(new Set(pixels).size, kind).toBeGreaterThanOrEqual(3);
			expect(notes, kind).toEqual([]);
		}
	});
	test('a crate has the same seams on all four sides, a post has none', () => {
		const shape = model({ from: [0, 0, 0], to: [16, 12, 14] }, { from: [20, 0, 0], to: [23, 14, 3] });
		const { paint, rows } = painter(shape);
		paint({ op: 'material', on: everything(shape), kind: 'wood', ramp: 'hide', level: 4 });
		const seams = (target: string) => rows(target).flatMap((row, y) => (row.every((shade) => shade === 1) ? [y] : []));
		for (const face of ['north', 'east', 'south', 'west']) expect(seams(`c1.${face}`), face).toEqual([3, 7]);
		expect(rows('c2.north').flat()).not.toContain(1);
	});
	test('small parts stay calm', () => {
		const grip = model({ from: [0, 0, 0], to: [3, 9, 3] });
		const { paint, rows } = painter(grip);
		paint({ op: 'material', on: ['c1.all'], kind: 'wrap', ramp: 'hide', level: 4 });
		// Level turns, the same all the way round.
		for (const face of ['north', 'east', 'south', 'west']) expect(rows(`c1.${face}`).map((row) => row.every((shade) => shade === 2)), face).toEqual([true, false, false, true, false, false, true, false, false].map((_, y) => rows('c1.north')[y].every((shade) => shade === 2)));
		expect(rows('c1.north').filter((row) => row.every((shade) => shade === 2))).toHaveLength(3);
		paint({ op: 'material', on: ['c1.sides'].map(() => 'c1.north'), kind: 'bone', ramp: 'hide', level: 4 });
		expect(new Set(rows('c1.north').flat())).toEqual(new Set([4]));
	});
	test('hair lies along the back of a long body, and covered tops keep the shade of the sides', () => {
		const body = model({ from: [0, 0, 0], to: [10, 10, 24] }, { from: [2, 10, 2], to: [8, 16, 22] });
		const { paint, rows } = painter(body);
		paint({ op: 'material', on: everything(body), kind: 'fur', ramp: 'hide', level: 3 });
		const top = rows('c2.up');
		const same = (pairs: [number, number][]) => pairs.filter(([a, b]) => a === b).length / pairs.length;
		const lengthwise = same(top.slice(1).flatMap((row, y) => row.map((v, x): [number, number] => [v, top[y][x]])));
		const across = same(top.flatMap((row) => row.slice(1).map((v, x): [number, number] => [v, row[x]])));
		expect(lengthwise).toBeGreaterThan(across);
		const covered = model({ from: [0, 0, 0], to: [8, 8, 8] }, { from: [0, 8, 0], to: [8, 12, 7] });
		const second = painter(covered);
		second.paint({ op: 'planes', on: everything(covered), ramp: 'hide', level: 3 });
		expect([second.rows('c1.up')[0][0], second.rows('c2.up')[0][0]]).toEqual([3, 4]);
	});
	test('a short coat stays calm, and its flecks sink towards the tail on both flanks', () => {
		const body = model({ from: [0, 0, 0], to: [10, 14, 32] }), { paint, rows } = painter(body);
		paint({ op: 'material', on: everything(body), kind: 'coat', ramp: 'hide', level: 4, fade: 0 });
		for (const [face, tail] of [['east', -1], ['west', 1]] as const) {
			const flank = rows(`c1.${face}`), marks = flank.flat().filter((shade) => shade !== 4).length / flank.flat().length;
			expect(marks, face).toBeGreaterThan(0.03);
			expect(marks, face).toBeLessThan(0.14);
			// Where a fleck steps down a row, the lower half lies nearer to the tail.
			let back = 0, front = 0;
			for (let y = 0; y < 13; y++) for (let x = 1; x < 31; x++) if (flank[y][x] < 4 && flank[y + 1][x] === 4) {
				back += Number(flank[y + 1][x + tail] < 4);
				front += Number(flank[y + 1][x - tail] < 4);
			}
			expect(back, face).toBeGreaterThan(front);
		}
		expect(new Set(rows('c1.north').flat())).toEqual(new Set([4]));
	});
	test('the light of a call leaves a blade of many pieces alone, and knows what a hand paints on it', () => {
		const blade = model(...Array.from({ length: 6 }, (_, i) => ({ from: [i * 0.25, i * 4, 0] as Vec3, to: [i * 0.25 + 4, i * 4 + 4, 1] as Vec3 }))), all = everything(blade);
		const fresh = new Map<number, Maker>(), p = painter(blade, SHEET, fresh);
		p.paint({ op: 'material', on: all, kind: 'blade', ramp: 'hide', level: 4, edge: 'left' });
		expect(new Set(fresh.values())).toEqual(new Set(['lit']));
		p.paint({ op: 'dots', on: ['c3.north'], points: [[1, 1]], color: 'hide.2' });
		expect([...fresh.values()].filter((maker) => maker === 'hand')).toHaveLength(1);
	});
	test('from and rows limit it, holes cut through', () => {
		const shape = model({ from: [0, 0, 0], to: [8, 8, 8] });
		const { paint, rows, notes } = painter(shape);
		paint(
			{ op: 'fill', on: ['c1.all'], color: 'moss.2' },
			{ op: 'fill', on: ['c1.north'], color: 'eye.2', rect: [2, 2, 2, 1] },
			{ op: 'material', on: ['c1.north'], kind: 'moss', ramp: 'moss', level: 4, from: 'moss' },
			{ op: 'material', on: ['c1.south'], kind: 'fur', ramp: 'eye', rows: ['xx.', '.xx'], at: [1, 1] },
			{ op: 'material', on: ['c1.up'], kind: 'leaves', ramp: 'moss', holes: true },
		);
		expect(rows('c1.north')[2].slice(2, 4)).toEqual([2, 2]);
		expect(new Set(rows('c1.north').flat()).size).toBeGreaterThan(2);
		expect(rows('c1.up').flat()).toContain(0);
		expect(notes.join()).toMatch(/Step 4: ramp eye has only 2 shades/);
	});
	test('it refuses strips', () => {
		const surface: Surface = { label: 'c1.around', width: 4, height: 4, at: () => 0 };
		const run = (op: 'material' | 'light') => () => applyOps([{ op, on: ['c1.around'], kind: 'fur', ramp: 'hide' }], { bitmap: { width: 4, height: 4, data: new Uint8ClampedArray(64) }, colors: new Colors(PALETTE), touched: new Set(), notes: [], surfaces: () => [surface], plot: () => undefined, form: () => new Form(model()), face: () => null });
		expect(run('material')).toThrow(/needs faces of cubes, not c1.around/);
		expect(run('light')).toThrow(/needs faces of cubes/);
	});
});

describe('side', () => {
	const pair = model({ from: [0, 0, 0], to: [6, 10, 8] }, { from: [1, 2, 8], to: [5, 8, 16], rotation: [8, 0, 0] });
	test('a line over two cubes, one of them turned, has no gap', () => {
		const { paint, rows, seenFrom } = painter(pair);
		const on = everything(pair), { width, height } = seenFrom('right', on);
		// Seen from +x the front (-z) is on the right.
		expect(width).toBeGreaterThanOrEqual(16);
		paint({ op: 'fill', on, side: 'right', color: 'hide.2' }, { op: 'fill', on, side: 'right', color: 'hide.6', rect: [0, Math.floor(height / 2), width, 1] });
		for (const face of ['c1.east', 'c2.east']) {
			expect(rows(face).flat(), face).not.toContain(0);
			const columns = rows(face)[0].map((_, x) => rows(face).some((row) => row[x] === 6));
			expect(columns, face).toEqual(columns.map(() => true));
		}
		expect(rows('c1.west').flat()).toEqual(Array(80).fill(0));
	});
	test('it stands as bb_look shows it, and only what can be seen is painted', () => {
		const shape = model({ from: [0, 0, 0], to: [6, 6, 6] }, { from: [0, 0, -4], to: [2, 6, 0] });
		const { paint, rows, seenFrom } = painter(shape);
		const on = everything(shape);
		expect([seenFrom('front', on).width, seenFrom('left', on).width]).toEqual([6, 10]);
		// From the front +x is on the left. The small block hides two columns of the large one.
		paint({ op: 'grid', on, side: 'front', rows: Array(6).fill('abcdef') });
		expect(rows('c1.north')[0]).toEqual([1, 2, 3, 4, 0, 0]);
		expect(rows('c2.north')[0]).toEqual([5, 6]);
	});
	test('a shell in front gets the paint, not the body behind it', () => {
		const shape = model({ from: [0, 0, 0], to: [8, 8, 8] }, { from: [0, 4, 0], to: [8, 8, 8] });
		shape.cubes[1].inflate = 0.5;
		const { paint, rows } = painter(shape);
		paint({ op: 'fill', on: everything(shape), side: 'front', color: 'hide.3' });
		expect(rows('c1.north')[6]).toEqual(Array(8).fill(3));
		expect(rows('c1.north')[2]).toEqual(Array(8).fill(0));
		expect(rows('c2.north')[2]).toEqual(Array(8).fill(3));
	});
	test('erasing cuts thin parts right through', () => {
		const shape = model({ from: [0, 0, 0], to: [6, 6, 1] });
		const { paint, rows } = painter(shape);
		paint({ op: 'fill', on: ['c1.all'], color: 'hide.3' }, { op: 'fill', on: ['c1.all'], side: 'front', color: 'none', rect: [0, 0, 2, 2] });
		expect(rows('c1.north')[0]).toEqual([0, 0, 3, 3, 3, 3]);
		expect(rows('c1.south')[0]).toEqual([3, 3, 3, 3, 0, 0]);
		expect(rows('c1.up')[0]).toEqual([3, 3, 3, 3, 0, 0]);
		expect(rows('c1.east').map((row) => row[0])).toEqual([0, 0, 3, 3, 3, 3]);
	});
});

describe('light', () => {
	const lit = (snapshot: Snapshot, edges: PaintOp['edges'] = 'hard') => {
		const out = painter(snapshot);
		out.paint({ op: 'fill', on: everything(snapshot), color: 'hide.4' }, { op: 'light', on: everything(snapshot), edges });
		return out.rows;
	};
	test('a lone box: worn upper edge, darker foot, untouched middle', () => {
		const rows = lit(model({ from: [0, 0, 0], to: [12, 12, 12] }))('c1.north');
		expect(rows[0].filter((shade) => shade === 5).length).toBeGreaterThan(6);
		expect(rows[0]).toContain(4);
		expect(rows[5]).toEqual(Array(12).fill(4));
		expect(rows[11]).toEqual(Array(12).fill(3));
	});
	test('shadow under an overhang and where a wall stands on a floor', () => {
		const rows = lit(model({ from: [2, 2, 2], to: [14, 12, 14] }, { from: [0, 12, 0], to: [16, 15, 16] }, { from: [0, 0, 0], to: [16, 2, 16] }), 'none');
		expect(rows('c1.north').slice(0, 2).flat().every((shade) => shade === 3)).toBe(true);
		expect(rows('c1.north')[4]).toEqual(Array(12).fill(4));
		// The ring next to the wall is dark, the outer one is not. What the wall covers is dark, so that no sliver shines.
		expect(rows('c3.up')[1].slice(2, 14)).toEqual(Array(12).fill(3));
		expect(rows('c3.up')[0]).toEqual(Array(16).fill(4));
		expect(rows('c3.up')[8][8]).toBe(3);
	});
	test('turned parts are judged by where they really are, cut-outs cast no shadow', () => {
		const down = lit(model({ from: [0, 0, 0], to: [8, 8, 8], rotation: [180, 0, 0] }), 'soft')('c1.north');
		expect(down[0]).toEqual(Array(8).fill(3));
		const plain = lit(model({ from: [0, 0, 0], to: [8, 8, 8] })), card = lit(model({ from: [0, 0, 0], to: [8, 8, 8] }, { from: [4, 8, 0], to: [4, 12, 8] }));
		for (const face of FACES) expect(card(`c1.${face}`)).toEqual(plain(`c1.${face}`));
	});
	test('the lightest shade is left for accents, colours outside the palette stay', () => {
		const shape = model({ from: [0, 0, 0], to: [8, 8, 8] });
		const { paint, rows } = painter(shape);
		paint({ op: 'fill', on: ['c1.all'], color: 'hide.5' }, { op: 'light', on: ['c1.all'] });
		expect(Math.max(...FACES.flatMap((face) => rows(`c1.${face}`).flat()))).toBe(5);
		paint({ op: 'fill', on: ['c1.all'], color: '#123456' }, { op: 'light', on: ['c1.all'] });
		expect(new Set(rows('c1.north').flat())).toEqual(new Set([-1]));
	});
});

describe('drawn form', () => {
	/** A tusk of three pieces that grows out of a block. */
	const tusk = () => model({ from: [-4, 0, -4], to: [4, 6, 4] }, { from: [-2, 6, -2], to: [2, 12, 2] }, { from: [-2, 12, -2], to: [2, 18, 2] }, { from: [-1, 18, -2], to: [1, 24, 0] });
	const pieces = ['c2.all', 'c3.all', 'c4.all'];
	const mean = (rows: number[][]) => rows.flat().reduce((a, b) => a + b, 0) / rows.flat().length;

	test('horn: dark root where it meets the body, light ridge to the named side, light tip', () => {
		const p = painter(tusk());
		p.paint({ op: 'material', kind: 'horn', on: pieces, ramp: 'hide', level: 4, edge: 'front' });
		expect(mean(p.rows('c2.north').slice(-2))).toBeLessThan(mean(p.rows('c2.north').slice(0, 2)));
		expect(mean(p.rows('c4.north'))).toBeGreaterThan(mean(p.rows('c2.north')));
		expect(mean(p.rows('c3.north'))).toBeGreaterThan(mean(p.rows('c3.south')));
		// The flank: its front column is lighter than its back column, on both sides.
		const left = p.rows('c3.west'), right = p.rows('c3.east');
		const column = (rows: number[][], x: number) => mean(rows.map((row) => [row.at(x)!]));
		const [front, back] = [column(right, -1), column(right, 0)].sort((a, b) => b - a);
		expect(front - back).toBeGreaterThanOrEqual(1);
		expect([column(left, 0), column(left, -1)].sort((a, b) => b - a)).toEqual([front, back]);
	});
	test('blade: a bright edge with one nick', () => {
		const p = painter(tusk());
		p.paint({ op: 'material', kind: 'blade', on: pieces, ramp: 'hide', level: 3, edge: 'front' });
		expect(p.rows('c3.north').flat().filter((step) => step === 5).length).toBeGreaterThan(18);
	});
	test('fur gets darker to the feet, and fade 0 leaves it out', () => {
		const animal = model({ from: [-6, 10, -10], to: [6, 22, 10] }, { from: [-6, 0, -10], to: [-1, 10, -5] });
		const legOf = (fade?: number) => {
			const p = painter(animal);
			p.paint({ op: 'material', kind: 'fur', on: everything(animal), ramp: 'hide', level: 5, fade });
			return mean(p.rows('c1.north')) - mean(p.rows('c2.north'));
		};
		expect(legOf()).toBeGreaterThan(1);
		expect(Math.abs(legOf(0))).toBeLessThan(0.5);
	});
	test('fringe tears a shell, opens its underside and shades what lies behind', () => {
		const body = model({ from: [-6, 0, -6], to: [6, 14, 6] }, { from: [-7, 6, -7], to: [7, 15, 7] });
		const p = painter(body);
		p.paint({ op: 'fill', on: ['c1.all'], color: 'hide.4' }, { op: 'fill', on: ['c2.all'], color: 'moss.4' });
		p.paint({ op: 'fringe', on: ['c2.all'], size: 5 });
		const side = p.rows('c2.north'), lengths = side[0].map((_, x) => side.filter((row) => row[x] > 0).length);
		expect(new Set(lengths).size).toBeGreaterThan(3);
		expect(lengths.every((n) => n >= 1)).toBe(true);
		expect(p.rows('c2.down').flat().every((step) => step === 0)).toBe(true);
		expect(p.rows('c2.up').flat().every((step) => step === 4)).toBe(true);
		expect(p.rows('c1.north').flat().some((step) => step < 4)).toBe(true);
	});
	test('boulder: large planes, no spots', () => {
		const rock = model({ from: [0, 0, 0], to: [14, 14, 14] }), p = painter(rock);
		p.paint({ op: 'material', kind: 'boulder', on: everything(rock), ramp: 'hide', level: 4 });
		for (const face of ['north', 'east', 'up'] as const) {
			const rows = p.rows(`c1.${face}`);
			const alone = rows.flatMap((row, y) => row.filter((step, x) => [rows[y - 1]?.[x], rows[y + 1]?.[x], row[x - 1], row[x + 1]].every((other) => other !== step)));
			expect(alone.length, face).toBeLessThan(12);
			expect(new Set(rows.flat()).size, face).toBeGreaterThan(1);
		}
	});
	test('a lashing of two rows is light above and dark below, wherever it sits', () => {
		for (const low of [3, 4, 5]) {
			const cord = model({ from: [0, low, 0], to: [6, low + 2, 6] }), p = painter(cord);
			p.paint({ op: 'material', kind: 'wrap', on: ['c1.north'], ramp: 'hide', level: 4 });
			expect(p.rows('c1.north')).toEqual([[4, 4, 4, 4, 4, 4], [2, 2, 2, 2, 2, 2]]);
		}
	});
});

describe('twice as fine', () => {
	/** The same painter with two texture pixels per model pixel. */
	const FINE: Sheet = { ...SHEET, width: 512, height: 512 };
	const block = model({ from: [0, 0, 0], to: [16, 16, 16] });
	const paint = (sheet: Sheet, step: Partial<PaintOp>) => {
		const p = painter(block, sheet);
		p.paint({ op: 'material', on: ['c1.all'], ramp: 'hide', level: 4, ...step });
		return p.rows('c1.north');
	};
	/** Rows in which nearly everything is a dark joint. */
	const joints = (rows: number[][]) => rows.filter((row) => row.filter((step) => step <= 2).length > row.length * 0.8).length;

	test('every tile has a fine drawing of its own, not an enlarged one', () => {
		for (const [name, tile] of Object.entries(FINE_TILES)) {
			const { rows, run } = tile, coarse = TILES[name as keyof typeof TILES];
			expect(new Set(rows.map((row) => row.length)).size, name).toBe(1);
			expect(rows.join(''), name).toMatch(/^[DdlL.,'_]+$/);
			expect(run, name).toBe(coarse.run);
			expect(rows[0].length * rows.length, name).toBeGreaterThanOrEqual(coarse.rows.length * coarse.rows[0].length * 2);
			const doubled = rows.every((row, y) => y % 2 === 0 || row === rows[y - 1]);
			expect(doubled, name).toBe(false);
		}
	});
	test('boards and bricks keep their size on the model', () => {
		for (const kind of ['wood', 'bricks'] as const) expect(joints(paint(FINE, { kind })), kind).toBe(joints(paint(SHEET, { kind })));
	});
	test('no lonely pixels on large planes', () => {
		for (const kind of ['metal', 'boulder', 'stone', 'bone', 'fur', 'leather'] as const) {
			const rows = paint(FINE, { kind });
			const alone = rows.flatMap((row, y) => row.filter((step, x) => x > 0 && y > 0 && [-1, 0, 1].every((dy) => [-1, 0, 1].every((dx) => (!dx && !dy) || (rows[y + dy]?.[x + dx] ?? -1) !== step)))).length;
			expect(alone / (32 * 32), kind).toBeLessThan(0.01);
		}
	});
	test('a contact shadow is as wide on the model as before', () => {
		const step = model({ from: [0, 0, 0], to: [16, 4, 16] }, { from: [4, 4, 4], to: [12, 12, 12] });
		for (const [sheet, far] of [[SHEET, 2], [FINE, 4]] as const) {
			const p = painter(step, sheet);
			p.paint({ op: 'fill', on: ['c1.up'], color: 'hide.5' }, { op: 'light', on: ['c1.up'], edges: 'none' });
			const row = p.rows('c1.up')[p.rows('c1.up').length >> 1], wall = 4 * (sheet.width / 256);
			expect(row[wall - 1]).toBeLessThan(5);
			expect(row[wall - 1 - far]).toBe(5);
		}
	});
});

describe('fitting and seams', () => {
	test('only the outermost cube of a blade gets the sharp border', () => {
		// A thin edge in front of a thick bit, as on an axe.
		const p = painter(model({ from: [7, 0, 2], to: [9, 16, 8] }, { from: [7.5, 1, 0], to: [8.5, 15, 2] }));
		p.paint({ op: 'material', on: ['c1.all', 'c2.all'], kind: 'blade', ramp: 'hide', level: 3, edge: 'front' });
		const brightest = (rows: number[][]) => Math.max(...rows[3]);
		expect(brightest(p.rows('c2.west'))).toBe(5);
		expect(brightest(p.rows('c1.west'))).toBeLessThan(5);
	});
	test('a pommel has a lit rim, a dark foot and three facets', () => {
		const p = painter(model({ from: [0, 0, 0], to: [6, 3, 6] }));
		p.paint({ op: 'material', kind: 'fitting', on: ['c1.all'], ramp: 'hide', level: 4 });
		const [rim, middle, foot] = p.rows('c1.north');
		expect(Math.min(...rim.slice(1, -1))).toBeGreaterThan(Math.max(...foot));
		expect(middle[2]).toBeGreaterThan(middle[0]);
		expect(middle[0]).toBeGreaterThan(middle[5]);
	});
	test('a sliver takes the shade that looks like the side beside it', () => {
		// The upper piece is a hair narrower: 0.1 px of the lower one's top stays in sight.
		const blade = model({ from: [0, 0, 0], to: [4, 6, 4] }, { from: [0.1, 6, 0.1], to: [3.9, 12, 3.9] });
		const p = painter(blade);
		p.paint({ op: 'fill', on: everything(blade), color: 'hide.5' });
		p.seams();
		// The top is lit fully, the sides at 60 or 80%: it has to be painted darker.
		expect(Math.max(...p.rows('c1.up')[0], ...p.rows('c1.up').map((row) => row[0]))).toBeLessThan(5);
		// What nobody sees keeps its colour: an animation may open it.
		expect(p.rows('c1.up')[1][1]).toBe(5);
		expect(p.rows('c1.north').flat().every((step) => step === 5)).toBe(true);
		// A real ledge stays as it was painted.
		const step = model({ from: [0, 0, 0], to: [8, 4, 8] }, { from: [2, 4, 2], to: [6, 8, 6] }), q = painter(step);
		q.paint({ op: 'fill', on: everything(step), color: 'hide.5' });
		q.seams();
		expect(q.rows('c1.up')[0].every((shade) => shade === 5)).toBe(true);
	});
});
