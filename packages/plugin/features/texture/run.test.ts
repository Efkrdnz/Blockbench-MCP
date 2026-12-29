import { boxUvFaces, FACES, type Cube, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { cube, fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { Colors } from './color.ts';
import { Form } from './form.ts';
import { applyOps, readPixel, type Bitmap, type Maker, type PaintOp } from './ops.ts';
import { chainsOf, Run, runSurface } from './run.ts';
import { sideSurface } from './side.ts';
import { faceSurface, type Sheet, type Surface } from './surface.ts';

const SHEET: Sheet = { width: 256, height: 512, uvWidth: 256, uvHeight: 512, frames: 1 };
const COPPER = ['#302010', '#403020', '#504030', '#605040', '#706050', '#807060'];

interface Box {
	name: string;
	from: Vec3;
	to: Vec3;
	rotation?: Vec3;
}
function model(boxes: Box[]): Snapshot {
	let y = 0;
	const cubes = boxes.map(({ name, from, to, rotation }, i): Cube => {
		const size = to.map((v, a) => v - from[a]) as Vec3;
		const out: Cube = { ...cube(i + 1, name, { from, to, boxUv: true }), parent: null, origin: [0, 0, 0], rotation: rotation ?? [0, 0, 0], uvOffset: [0, y] };
		const uv = boxUvFaces(size, [0, y], false, false);
		for (const face of FACES) out.faces[face] = { ...out.faces[face], uv: uv[face] };
		y += size[1] + size[2];
		return out;
	});
	return { ...fixture('creature'), bones: [], others: [], cubes };
}
/** Twelve pieces around a hole, seen from the front. */
const ring = (radius = 7) => model(Array.from({ length: 12 }, (_, i) => ({ name: `ring_${i + 1}`, from: [-2, radius - 1, -1], to: [2, radius + 1, 1], rotation: [0, 0, i * 30] })));
const plank = (parts: number) => model(Array.from({ length: parts }, (_, i) => ({ name: `slab_${i + 1}`, from: [0, i * 4, 0], to: [4, i * 4 + 4, 2] })));

function studio(snapshot: Snapshot) {
	const bitmap: Bitmap = { width: SHEET.width, height: SHEET.height, data: new Uint8ClampedArray(SHEET.width * SHEET.height * 4) };
	const colors = new Colors({ locked: false, ramps: [{ name: 'copper', colors: COPPER }] }), form = new Form(snapshot), notes: string[] = [], runs: string[][] = [], apart: string[] = [], fresh = new Map<number, Maker>();
	const known = new Map<Surface, { part: Cube; face: FaceName }>();
	const face = (part: Cube, side: FaceName) => {
		const surface = faceSurface(part, side, SHEET);
		if (surface) known.set(surface, { part, face: side });
		return surface;
	};
	const plot = (surface: Surface) => {
		const at = known.get(surface);
		return at && form.plot(at.part, at.face, surface.width, surface.height);
	};
	const all = () => snapshot.cubes.flatMap((part) => FACES.flatMap((side) => face(part, side) ?? [])).map((surface) => ({ surface, plot: plot(surface)! }));
	const strip = () => runSurface(new Run(form, snapshot.cubes), all(), 'strip')!;
	const shade = (at: number) => colors.shadeOf(readPixel(bitmap, at))?.step ?? 0;
	return {
		form, notes, runs, apart, fresh, strip, shade, bitmap,
		paint: (...steps: Partial<PaintOp>[]) => applyOps(steps.map((step) => ({ on: ['all'], ...step }) as PaintOp), {
			bitmap, colors, notes, runs, apart, fresh, touched: new Set(), form: () => form, plot, face,
			surfaces: (_on, side, _edge, reach) => (side === 'along' ? [strip()] : side ? [sideSurface(side, all(), form, reach)!] : all().map(({ surface }) => surface)),
		}),
		/** Every pixel with the place it has on the model, front faces only. */
		front: () => snapshot.cubes.flatMap((part) => {
			const surface = face(part, 'north')!, at = plot(surface)!;
			return Array.from({ length: surface.width * surface.height }, (_, i) => ({ part: part.name, at: at.world(i % surface.width, Math.floor(i / surface.width)), shade: shade(surface.at(i % surface.width, Math.floor(i / surface.width))) }));
		}),
	};
}
/** Average step between the nearest pixels over all borders between cubes, and between neighbours inside them. */
function steps(pixels: ReturnType<ReturnType<typeof studio>['front']>) {
	const [over, inside]: [number[], number[]] = [[], []];
	pixels.forEach((a, i) => pixels.slice(i + 1).forEach((b) => {
		if (Math.hypot(...a.at.map((v, k) => v - b.at[k])) < 1.15) (a.part === b.part ? inside : over).push(Math.abs(a.shade - b.shade));
	}));
	const mean = (list: number[]) => list.reduce((sum, v) => sum + v, 0) / list.length;
	return { over: mean(over), inside: mean(inside) };
}

describe('run', () => {
	test('a ring is closed, as long as its middle line, and starts at its lowest place', () => {
		const run = new Run(new Form(ring()), ring().cubes);
		expect(run.closed).toBe(true);
		expect(run.length).toBeGreaterThan(40);
		expect(run.length).toBeLessThan(47);
		expect(run.front[2]).toBe(-1);
	});
	test('a bow is open and runs from one end to the other', () => {
		const bow = model(Array.from({ length: 5 }, (_, i) => ({ name: `bow_${i + 1}`, from: [-2, 6, -1], to: [2, 8, 1], rotation: [0, 0, i * 30 - 60] })));
		const run = new Run(new Form(bow), bow.cubes);
		expect(run.closed).toBe(false);
		expect(run.length).toBeGreaterThan(15);
	});
	test('a claw that is deeper than high still shows its bend to the front', () => {
		const claw = model([{ name: 'a', from: [0, 20, -4], to: [3, 21, 4], rotation: [0, 0, 8] }, { name: 'b', from: [0, 20, -4], to: [3, 21, 4], rotation: [0, 0, -9] }, { name: 'c', from: [0, 20, -4], to: [3, 21, 4], rotation: [0, 0, 26] }]);
		expect(Math.abs(new Run(new Form(claw), claw.cubes).front[2])).toBeCloseTo(1, 5);
	});
	test('the upper border of something straight and level is its outer one', () => {
		const beam = model([0, 1, 2].map((i) => ({ name: `beam_${i}`, from: [i * 4, 0, 0], to: [i * 4 + 4, 4, 2] }) as Box)), form = new Form(beam), run = new Run(form, beam.cubes);
		const top = faceSurface(beam.cubes[0], 'up', SHEET)!;
		expect(run.on(form.plot(beam.cubes[0], 'up', top.width, top.height))(1, 1).on).toBe('outer');
	});
	test('straight slices are measured to the pixel', () => {
		const run = new Run(new Form(plank(4)), plank(4).cubes);
		expect(run.length).toBeCloseTo(16, 5);
		expect(run.width).toBeCloseTo(4, 5);
	});
});

describe('chains', () => {
	const found = (snapshot: Snapshot) => chainsOf(new Form(snapshot), snapshot.cubes).map(({ members }) => members.size);
	test('a ring is found, also when it touches something else with another name', () => {
		expect(found(ring())).toEqual([12]);
		const held = model([...ring().cubes.map(({ name, from, to, rotation }) => ({ name, from, to, rotation })), { name: 'grip', from: [-2, -20, -1], to: [2, -7, 1] }, { name: 'gem', from: [-6, -3, -1], to: [6, 3, 1] }]);
		expect(found(held)).toEqual([12]);
	});
	test('straight stacks, a heap and three pieces are none', () => {
		expect(found(plank(6))).toEqual([]);
		expect(found(model(Array.from({ length: 6 }, (_, i) => ({ name: `shard_${i}`, from: [-1, -4, -1], to: [1, 4, 1], rotation: [i * 25, 0, i * 30] }))))).toEqual([]);
		expect(found(model(ring().cubes.slice(0, 3).map(({ name, from, to, rotation }) => ({ name, from, to, rotation }))))).toEqual([]);
	});
});

describe('one surface', () => {
	test('light runs over the borders of a ring: no step is larger there than inside, told or found', () => {
		for (const surface of ['round', undefined] as const) {
			const s = studio(ring());
			s.paint({ op: 'material', kind: 'metal', ramp: 'copper', level: 4, surface });
			const { over, inside } = steps(s.front());
			expect(new Set(s.front().map(({ shade }) => shade)).size).toBeGreaterThan(2);
			expect(over).toBeLessThan(inside + 0.35);
			expect(s.runs.map((run) => run.length)).toEqual([12]);
			expect(s.notes.length).toBe(surface ? 0 : 1);
			expect(new Set(s.fresh.values())).toEqual(new Set(['lit']));
		}
	});
	test('apart keeps every cube by itself and says so', () => {
		const s = studio(ring());
		s.paint({ op: 'material', kind: 'metal', ramp: 'copper', level: 4, surface: 'apart' });
		expect(s.runs).toEqual([]);
		expect(new Set(s.apart).size).toBe(12);
	});
	test('the light comes from above and from the left of whoever looks at the front', () => {
		const s = studio(ring());
		s.paint({ op: 'material', kind: 'stone', ramp: 'copper', level: 4, surface: 'round', amount: 'calm' });
		const outer = s.front().filter(({ at }) => Math.hypot(at[0], at[1]) > 7.4), mean = (list: typeof outer) => list.reduce((sum, p) => sum + p.shade, 0) / list.length;
		expect(mean(outer.filter(({ at }) => at[1] > 5))).toBeGreaterThan(mean(outer.filter(({ at }) => at[1] < -5)) + 1);
		// Front looks to -z, so the viewer's left is +x.
		expect(mean(outer.filter(({ at }) => at[0] > 5))).toBeGreaterThan(mean(outer.filter(({ at }) => at[0] < -5)));
	});
	test('a line along the strip goes around the whole ring without a gap', () => {
		const s = studio(ring()), strip = s.strip();
		s.paint({ op: 'fill', color: 'copper.4' });
		const y = Math.floor(strip.height / 2);
		s.paint({ op: 'line', side: 'along', color: 'copper.1', points: [[0, y], [strip.width - 1, y]] });
		for (const part of ring().cubes) expect(s.front().filter((p) => p.part === part.name && p.shade === 1).length, part.name).toBeGreaterThan(1);
	});
	test('a lip lies beside the line, never on it, and a taper ends thin', () => {
		const s = studio(plank(4));
		s.paint({ op: 'fill', color: 'copper.4' });
		s.paint({ op: 'line', side: 'front', color: 'copper.1', lip: 'copper.6', width: 2, taper: true, points: [[1, 0], [1, 15]] });
		const at = (from: number, to: number, shade: number) => s.front().filter((p) => p.shade === shade && p.at[1] > from && p.at[1] < to).length;
		expect(at(12, 16, 1)).toBeGreaterThan(at(0, 4, 1));
		expect(at(0, 16, 6)).toBeGreaterThan(3);
	});
	test('an area fills its outline over all cubes, turned ones too, once each, with a lit lower edge', () => {
		const s = studio(ring());
		s.paint({ op: 'fill', color: 'copper.3' });
		// The front picture of the ring is 16 by 16: a disc of radius 7 around its middle.
		s.paint({ op: 'area', side: 'front', color: 'copper.1', lip: 'copper.6', curve: true, points: Array.from({ length: 8 }, (_, i): [number, number] => [7.5 + 7 * Math.cos((i / 4) * Math.PI), 7.5 + 7 * Math.sin((i / 4) * Math.PI)]) });
		for (const { at, shade } of s.front()) {
			const away = Math.hypot(at[0], at[1]);
			if (away < 6.7) expect(shade).toBe(1);
			if (away > 7.3) expect(shade).not.toBe(1);
		}
		expect(s.front().some(({ shade }) => shade === 6)).toBe(true);
		s.paint({ op: 'area', side: 'front', by: 2, points: [[-1, -1], [17, -1], [17, 17], [-1, 17]] });
		expect(new Set(s.front().map(({ shade }) => shade))).toEqual(new Set([3, 5, 6]));
	});
	test('a gap between two straight cubes stays a gap on the side picture', () => {
		const teeth = model([{ name: 'a', from: [0, 0, 0], to: [2, 4, 2] }, { name: 'b', from: [3, 0, 0], to: [5, 4, 2] }]);
		const s = studio(teeth), side = sideSurface('front', FACES.flatMap((face) => teeth.cubes.flatMap((part) => {
			const surface = faceSurface(part, face, SHEET);
			return surface ? [{ surface, plot: s.form.plot(part, face, surface.width, surface.height) }] : [];
		})), s.form)!;
		expect([side.width, side.height]).toEqual([5, 4]);
		expect(side.at(2, 1)).toBe(-1);
		expect(side.origin).toBe('The upper left corner is x 5, y 4 in the model');
	});
	test('front and back in one step, around the edges, at places of the model', () => {
		// A plate with a scale that stands out in front.
		const snapshot = model([{ name: 'plate', from: [0, 0, 0], to: [8, 8, 2] }, { name: 'scale', from: [3, 2, -1], to: [6, 6, 0] }]);
		const seen = (part: string, face: FaceName, reach = {}) => {
			const s = studio(snapshot), surface = faceSurface(snapshot.cubes.find((c) => c.name === part)!, face, SHEET)!;
			s.paint({ op: 'fill', color: 'copper.4' }, { op: 'area', side: 'front', space: 'model', color: 'copper.1', points: [[-1, 3], [9, 3], [9, 5], [-1, 5]], ...reach });
			return Array.from({ length: surface.height }, (_, y) => Array.from({ length: surface.width }, (_, x) => s.shade(surface.at(x, y))).join(''));
		};
		expect(seen('scale', 'north')).toEqual(['444', '111', '111', '444']);
		expect(seen('plate', 'south')).toEqual(Array(8).fill('4'.repeat(8)));
		expect(seen('plate', 'south', { both: true }).map((row) => row[0]).join('')).toBe('44411444');
		expect(seen('scale', 'east')).toEqual(['4', '4', '4', '4']);
		expect(seen('scale', 'east', { walls: true })).toEqual(['4', '1', '1', '4']);
	});
	test('a stroke beside the thing paints nothing and says where the picture lies', () => {
		const s = studio(plank(4));
		s.paint({ op: 'line', side: 'front', color: 'copper.1', points: [[20, 2], [30, 2]] });
		expect(s.notes[0]).toMatch(/meets no pixel.*4x16.*upper left corner is x 4, y 16/);
	});
});
