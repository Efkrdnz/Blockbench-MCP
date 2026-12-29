import { apply, cubeCorners, cubeTransform, rotation, type Cube, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { gatherFacts, review } from '@bbmcp/quality';
import { expect, test } from 'vitest';
import { closeBend, euler } from '../chain.ts';
import { block, build, edit, get, mob } from './help.ts';

type Chain = NonNullable<Parameters<typeof build>[1]['chain']>[number];
const chain = (model: Snapshot, item: Chain, more: object = {}) => build(model, { label: 'x', chain: [item], ...more });
const row = (s: Snapshot) => gatherFacts(s, { stage: 'final' }).cubes.map(({ cube, inverse, corners }) => ({
	name: cube.name, corners,
	holds: (p: Vec3, grow = 0) => apply(inverse, p).every((v, i) => v > cube.from[i] - cube.inflate - grow && v < cube.to[i] + cube.inflate + grow),
}));

/** What the eye checks: no notch on the outside of a bend, no corner that sticks out, no flicker. */
function looksJoined(s: Snapshot, label: string): void {
	const parts = row(s);
	for (let i = 1; i < parts.length; i++) {
		const [a, b] = [parts[i - 1], parts[i]];
		// One of the two ends at a bend is hidden in the other part, or lies on its surface, along both of its edges.
		const hidden = (p: Vec3[], q: typeof a) => p.filter((corner) => q.holds(corner, 0.12)).length;
		const best = Math.max(hidden(b.corners, a), hidden(a.corners, b));
		expect(best, `${label}: ${a.name} and ${b.name}`).toBeGreaterThanOrEqual(4);
	}
	expect(review(s, { stage: 'final', rules: ['geo.zfight', 'geo.floating'] }).findings, label).toEqual([]);
}

const FANG = { name: 'fang', at: [8, 10, 8], direction: 'top', toward: 'right', taper: 1, segments: [{ length: 5, width: 4 }, { length: 4, bend: 22.5 }, { length: 4, bend: 22.5 }, { length: 3, bend: 22.5 }] } satisfies Chain;

test('a fang on a block: one axis, allowed angles, past 45 degrees the box lies down', () => {
	const { after, text, snaps } = chain(block(), FANG);
	expect(after.cubes.map((c) => c.rotation)).toEqual([[0, 0, 0], [0, 0, -22.5], [0, 0, -45], [0, 0, 22.5]]);
	expect(after.cubes.map((c) => c.to.map((v, i) => Math.round(v - c.from[i])))).toEqual([[4, 5, 4], [3, 4, 3], [2, 4, 2], [3, 1, 1]]);
	expect(snaps.list).toEqual([]);
	expect(text).toContain('fang: 4 segments, tip at ');
	expect(text).toContain('bent 67.5 degrees in all');
	looksJoined(after, 'fang');
	expect(review(after, { stage: 'final', areas: ['geometry'] }).findings).toEqual([]);
	// Nothing goes backwards: every segment ends further right and the outer edge has no step.
	const tops = row(after).map(({ corners }) => Math.max(...corners.map((c) => c[0])));
	expect([...tops].sort((a, b) => a - b)).toEqual(tops);
});

test('a block says which bends it can show', () => {
	const { after, text } = chain(block(), { ...FANG, segments: FANG.segments.map((s, i) => ({ ...s, bend: i ? 15 : 0 })) });
	expect(text).toContain('steps of 22.5 degrees here. The segments point 0, 22.5, 22.5, 45 degrees away from `direction`, asked 0, 15, 30, 45');
	looksJoined(after, 'snapped');
	expect(() => chain(block(), { ...FANG, direction: [1, 1, 0] })).toThrow(/slanted[^]*one axis only/);
	expect(chain(block(), { ...FANG, bones: true }).after.bones).toEqual([]);
	expect(chain(block(), { ...FANG, bones: true }).text).toContain('without bones');
	expect(() => chain(block(), { ...FANG, toward: 'bottom' })).toThrow(/towards its own direction/);
	expect(() => chain(block(), { ...FANG, at: [8, 30, 8] })).toThrow(/ends at/);
});

test('curves close on every target, edge, bend and taper', () => {
	for (const model of [block(), mob()]) for (const edge of ['outer', 'center', 'inner'] as const) for (const taper of [0, 1, 2]) for (const bend of [22.5, 45, -22.5]) for (const width of [2, 3, 5]) {
		const segments = [{ length: 6, width }, { length: 5, bend }, { length: 5, bend }, { length: 5, bend: -bend }, { length: 5 }, { length: 6, bend }];
		looksJoined(chain(model, { name: 'horn', at: [8, -8, 8], direction: 'top', toward: 'back', taper, edge, segments }).after, `${model.project.format} ${edge} taper ${taper} bend ${bend} width ${width}`);
	}
	for (const bend of [5, 12, 30, 60]) looksJoined(chain(mob(), { name: 'horn', at: [0, 8, 0], direction: [-2, 1, -3], toward: [0, 1, 0.5], taper: 1, segments: [{ length: 8, width: 4, depth: 5 }, { length: 7, bend }, { length: 6, bend }, { length: 5, bend }] }).after, `free ${bend}`);
	// Growing thicker works as well: a club at the end of a tail.
	looksJoined(chain(mob(), { name: 'club', at: [0, 8, 0], direction: 'back', toward: 'top', edge: 'center', segments: [{ length: 6, width: 2 }, { length: 5, bend: 20 }, { length: 5, bend: 20, width: 5 }] }).after, 'club');
});

test('a slanted tusk points where it was told to, and its twin mirrors it', () => {
	const { after } = build(mob(), { label: 'x', bones: [{ name: 'jaw' }], cubes: [{ name: 'jaw', bone: 'jaw', from: [-3, 6, -12], size: [6, 3, 8] }], chain: [{ name: 'left_tusk', bone: 'jaw', at: [-2, 8, -11], direction: [-1, 0, -1], toward: 'top', taper: 1, mirror: true, segments: [{ length: 4, width: 2 }, { length: 4, bend: 50 }] }] });
	const middle = (name: string) => { const c = get(after, 'cubes', name) as Cube, p = cubeCorners(c, cubeTransform(after, c)); return [0, 1, 2].map((i) => p.reduce((sum, v) => sum + v[i], 0) / 8); };
	const [a, b] = [middle('left_tusk_1'), middle('left_tusk_2')];
	expect(a[0] + 2).toBeCloseTo(a[2] + 11, 3);
	expect(b[1]).toBeGreaterThan(a[1] + 0.8);
	expect(b[0]).toBeLessThan(a[0]);
	expect(middle('right_tusk_2')[0]).toBeCloseTo(-b[0], 3);
	expect(after.cubes.map((c) => c.name).sort()).toEqual(['jaw', 'left_tusk_1', 'left_tusk_2', 'right_tusk_1', 'right_tusk_2']);
});

test('a tail with a bone per segment: straight boxes, the bends sit in the bones', () => {
	const tail = { name: 'tail', bone: 'body', at: [0, 12, 8], direction: 'back', toward: 'bottom', taper: 1, bones: true, segments: [{ length: 6, width: 4, bend: 20 }, { length: 6, bend: 15 }, { length: 5, bend: -30 }, { length: 5, bend: -20 }] } satisfies Chain;
	const base = { bones: [{ name: 'body' }], cubes: [{ name: 'torso', bone: 'body', from: [-4, 6, -8] as Vec3, size: [8, 8, 16] as Vec3 }] };
	const { after } = chain(mob(), tail, base);
	const bones = [1, 2, 3, 4].map((i) => get(after, 'bones', `tail_${i}`) as Snapshot['bones'][number]);
	expect(bones.map((b) => b.parent?.split('~')[0])).toEqual(['body', 'tail_1', 'tail_2', 'tail_3']);
	expect(bones.map((b) => b.rotation)).toEqual([[20, 0, 0], [15, 0, 0], [-30, 0, 0], [-20, 0, 0]]);
	expect(after.cubes.every((c) => c.rotation.every((v) => v === 0))).toBe(true);
	expect(bones[0].pivot).toEqual([0, 12, 8]);
	const only = { ...after, cubes: after.cubes.filter((c) => c.name !== 'torso') };
	looksJoined(only, 'tail');
	// The same curve without bones ends in the same place.
	const plain = chain(mob(), { ...tail, bones: false, edge: 'center', taper: 0 }, base).after, boned = chain(mob(), { ...tail, taper: 0 }, base).after;
	const end = (s: Snapshot) => cubeCorners(get(s, 'cubes', 'tail_4') as Cube, cubeTransform(s, get(s, 'cubes', 'tail_4') as Cube)).flat();
	end(plain).forEach((v, i) => expect(v).toBeCloseTo(end(boned)[i], 2));
	// Shorter the next time: the last segment goes.
	const again = build(after, { label: 'x', replace: true, chain: [{ ...tail, segments: tail.segments.slice(0, 3) }] }).after;
	expect(again.bones.map((b) => b.name)).toEqual(['body', 'tail_1', 'tail_2', 'tail_3']);
});

test('segments that are too short for their bend are lengthened or called out', () => {
	const { text } = chain(mob(), { name: 'claw', at: [0, 4, 0], direction: 'front', toward: 'bottom', segments: [{ length: 4, width: 4 }, { length: 1, bend: 60 }, { length: 3, bend: 30 }] });
	expect(text).toMatch(/Too short for their bends[^]*claw_2 at least \d+ long/);
	expect(chain(mob(), { name: 'claw', at: [0, 4, 0], direction: 'front', toward: 'bottom', edge: 'center', segments: [{ length: 4, width: 4 }, { length: 1, bend: 60 }, { length: 3 }] }).snaps.list).toMatchObject([{ ref: 'claw_2', field: 'length' }]);
	expect(() => chain(mob(), { name: 'claw', at: [0, 4, 0], direction: 'front', toward: 'bottom', segments: [{ length: 4 }] })).toThrow(/width/);
});

/** Pixels of the side view, 16 to a model pixel, for a chain that goes up and bends to the front. */
function sideView(s: Snapshot, slit = 0.07): { filled: (y: number, z: number) => boolean; rows: { y: number; runs: [number, number][] }[] } {
	const parts = row(s).map((part) => ({ ...part, x: part.corners.reduce((sum, c) => sum + c[0], 0) / 8 }));
	const filled = (y: number, z: number) => parts.some(({ holds, x }) => holds([x, y, z], 1e-3));
	const rows = [];
	for (let y = 0.03; y < 32; y += 1 / 16) {
		const runs: [number, number][] = [];
		for (let z = -16; z < 32; z += 1 / 16) if (filled(y, z)) (runs.length && z - runs[runs.length - 1][1] < slit ? (runs[runs.length - 1][1] = z) : runs.push([z, z]));
		if (runs.length) rows.push({ y, runs });
	}
	return { filled, rows };
}

test('a blade has two smooth outlines: no hole, no notch, no flicker, whole sizes', () => {
	for (const [model, blade] of [
		[block(), { length: 15, width: 5, bend: 67.5, lean: -22.5 }], [block(), { length: 14, width: 4, bend: 45 }], [block(), { length: 18, width: 6, thickness: 3, bend: 67.5, tip: 2 }],
		[mob(), { length: 15, width: 4, bend: 80, lean: -20 }], [mob(), { length: 12, width: 3, thickness: 3, bend: 60 }],
	] as [Snapshot, NonNullable<Chain['blade']>][]) {
		const label = JSON.stringify(blade), { after, text } = chain(model, { name: 'fang', at: [8, 0, 8], direction: 'top', toward: 'front', blade });
		expect(after.cubes.length, label).toBeLessThanOrEqual(9);
		expect(text).toMatch(/fang: \d cubes, \d along the back and \d along the edge/);
		for (const cube of after.cubes) {
			expect(cube.inflate).toBe(0);
			for (const side of cube.to.map((v, i) => v - cube.from[i])) expect(Math.abs(side - Math.round(side)), label).toBeLessThan(1e-3);
			// Only sideways off the middle, and only by a hair.
			expect(Math.abs((cube.from[0] + cube.to[0]) / 2 - 8), label).toBeLessThan(0.21);
		}
		const { rows } = sideView(after);
		rows.forEach(({ runs, y }) => expect(runs.length, `${label} hole at ${y}: ${JSON.stringify(runs)}`).toBe(1));
		// From one row to the next neither outline jumps: its steepest part leans by 80 degrees, a ledge would be flat.
		rows.slice(1).forEach(({ runs: [[front, back]], y }, i) => {
			const [[f, b]] = rows[i].runs;
			if (y < rows[rows.length - 1].y - 1.5) expect(Math.max(Math.abs(front - f), Math.abs(back - b)), `${label} step at ${y}`).toBeLessThan(0.4);
		});
		expect(review(after, { stage: 'final', areas: ['geometry'] }).findings.filter((f) => f.rule !== 'geo.same_size'), label).toEqual([]);
	}
});

test('blades of all sorts can be built, and one that cannot says what to change', () => {
	let failed = 0, count = 0;
	for (const length of [12, 20]) for (const width of [2, 3, 5]) for (const bend of [45, 67.5, 90]) for (const lean of [-22.5, 0]) {
		count++;
		try {
			const { after } = chain(block(), { name: 'fang', at: [8, 0, 8], direction: 'top', toward: 'front', blade: { length, width, bend, lean } });
			expect(review(after, { stage: 'final', rules: ['geo.zfight', 'geo.floating', 'geo.odd_angle'] }).findings, `${length} ${width} ${bend} ${lean}`).toEqual([]);
		} catch (error) {
			expect(String(error)).toMatch(/cannot narrow/);
			failed++;
		}
	}
	// Only the short, wide and nearly straight ones.
	expect(failed / count).toBeLessThan(0.2);
	expect(() => chain(block(), { name: 'fang', at: [8, 0, 8], direction: 'top', toward: 'front', blade: { length: 6, width: 8, bend: 45 } })).toThrow(/cannot narrow from 8 to 1/);
	expect(() => chain(block(), { name: 'fang', at: [8, 0, 8], direction: 'top', toward: 'front' })).toThrow(/either `segments`, `blade` or `sword`/);
});

test('a blade on a creature: slanted, mirrored, and shorter the next time', () => {
	const tusk = (length: number) => ({ name: 'left_tusk', bone: 'head', at: [-3, 6, -4], direction: [-2, 0, -1], toward: 'top', mirror: true, blade: { length, width: 3, thickness: 3, bend: 75 } }) as Chain;
	const head = { bones: [{ name: 'head' }], cubes: [{ name: 'snout', bone: 'head', from: [-4, 4, -6] as Vec3, size: [8, 6, 10] as Vec3 }] };
	const first = chain(mob(), tusk(12), head).after, own = (s: Snapshot) => s.cubes.filter((c) => /tusk/.test(c.name));
	expect(own(first).filter((c) => /^right_tusk/.test(c.name))).toHaveLength(own(first).length / 2);
	expect(review(first, { stage: 'final', rules: ['geo.zfight', 'geo.odd_angle', 'geo.too_many_angles', 'geo.subpixel', 'geo.silhouette_useless'] }).findings).toEqual([]);
	// Rebuilt as a plain chain: the edge row goes on both sides, what stays keeps its identity and its texture.
	const { after, text } = chain(first, { ...tusk(12), blade: undefined, segments: [{ length: 5, width: 3 }, { length: 5, bend: 40 }] }, { ...head, replace: true });
	expect(own(after).map((c) => c.name).sort()).toEqual(['left_tusk_1', 'left_tusk_2', 'right_tusk_1', 'right_tusk_2']);
	expect(get(after, 'cubes', 'right_tusk_1').uuid).toBe(get(first, 'cubes', 'right_tusk_1').uuid);
	expect(text).toMatch(/Rebuilt in place: 5 \([^)]*right_tusk_1[^]*New: none\. Removed, because this call does not list them: 12 \(/);
});

test('a chain says where it steps in and where its root shows', () => {
	const holder = (z: number, size: number) => ({ cubes: [{ name: 'binding', from: [6.5, 8, z] as Vec3, size: [3, 3, size] as Vec3 }] });
	const fang: Chain = { name: 'fang', at: [8, 10, 8], direction: 'top', toward: 'front', taper: 1, segments: [{ length: 4, width: 2, depth: 5, bend: -22.5 }, { length: 4, bend: 22.5, depth: 4, width: 2 }, { length: 4, bend: 22.5, depth: 3, width: 2 }, { length: 4, bend: 22.5, depth: 2, width: 1 }] };
	const narrow = chain(block(), fang, holder(5.5, 5));
	expect(narrow.text).toMatch(/The root of fang_1 is not quite inside binding: a corner stands 0\.\d px out of it/);
	expect(narrow.once.join()).toMatch(/fang: its inner side has a step of up to 0\.8 px at fang_2, fang_3, fang_4\. With `blade`/);
	expect(chain(block(), fang, holder(4, 8)).text).not.toContain('The root of');
	expect(chain(mob(), { name: 'horn', at: [0, 8, 0], direction: 'top', toward: 'back', segments: [{ length: 6, width: 3 }, { length: 6, bend: 30 }] }).once).toEqual([]);
});

test('whole sizes stay whole when the format rounds them down', () => {
	const floored = (s: Snapshot) => s.cubes.flatMap((c) => c.to.map((v, i) => Math.floor(v - c.from[i])));
	// 16.5175 - 15.5175 is 0.9999999999999982.
	const { after } = build(mob(), { label: 'x', exact: true, cubes: [{ name: 'tip', from: [-13.9611, 15.5175, -31.6689], size: [5, 1, 1] }] });
	expect(floored(after)).toEqual([5, 1, 1]);
	for (let k = 0; k < 40; k++) {
		const at: Vec3 = [-3 - k * 0.137, 7 + k * 0.211, -9 - k * 0.373];
		const s = chain(mob(), { name: 'left_tusk', at, direction: [-2, 0.3, -1], toward: 'top', taper: 1, mirror: true, segments: [{ length: 4, width: 3 }, { length: 4, bend: 35 }, { length: 4, bend: 35 }] }).after;
		expect(floored(s)).toEqual([[4, 3, 3], [4, 2, 2], [4, 1, 1], [4, 3, 3], [4, 2, 2], [4, 1, 1]].flat().map((_v, i) => Math.round(s.cubes[Math.floor(i / 3)].to[i % 3] - s.cubes[Math.floor(i / 3)].from[i % 3])));
		expect(floored(edit(s, { label: 'x', exact: true, change: [{ ref: 'left_tusk_3', move: [0.0513, 0.0171, 0.0333] }] }).after)).toEqual(floored(s));
	}
	// A model from elsewhere: called out, and putting the size again is enough.
	const other = structuredClone(after);
	Object.assign(other.cubes[0], { from: [0, 15.5175, 0], to: [5, 16.5175, 1] });
	const [found] = review(other, { stage: 'final', rules: ['geo.subpixel'] }).findings;
	expect(found).toMatchObject({ message: expect.stringContaining('a hair smaller than whole pixels: tip'), fix: expect.stringContaining('"size":[5,1,1]') });
	const mended = edit(other, { label: 'x', change: [{ ref: 'tip', size: [5, 1, 1] }] }).after;
	expect(floored(mended)).toEqual([5, 1, 1]);
	expect(review(mended, { stage: 'final', rules: ['geo.subpixel'] }).findings).toEqual([]);
});

test('the maths', () => {
	expect(closeBend(2, 2, 0)).toEqual({ ahead: 0, back: 0 });
	const mitre = closeBend(2, 2, 45);
	expect([mitre.ahead, mitre.back]).toEqual([expect.closeTo(2 * Math.tan(Math.PI / 8)), expect.closeTo(2 * Math.tan(Math.PI / 8))]);
	for (const order of ['XYZ', 'ZYX'] as const) for (const angles of [[10, 20, 30], [-80, 45, 170], [0, 0, -22.5]] as Vec3[]) {
		euler(rotation(angles, order), order).forEach((v, i) => expect(v).toBeCloseTo(angles[i], 6));
	}
});

const sword = (model: Snapshot, sword: NonNullable<Chain['sword']>, more: Partial<Chain> = {}) => chain(model, { name: 'blade', at: [8, -4, 8], direction: 'top', toward: 'front', sword, ...more });

test('a sword reads as one clean blade: closed, outlines without steps, no flicker, whole sizes', () => {
	const shapes: NonNullable<Chain['sword']>[] = [
		{ length: 33, width: 5, upper: 4, curve: 5.5 }, { length: 32, width: 4, curve: 4.5 }, { length: 29, width: 4, upper: 7, curve: 8 }, { length: 33, width: 5, double: true, groove: true }, { length: 26, width: 4, tip: 'clip' }, { length: 14, width: 3, double: true },
	];
	for (const [model, most] of [[block(), 13], [mob(), 22]] as const) for (const shape of shapes) {
		const label = `${model.project.format} ${JSON.stringify(shape)}`, { after, text, snaps } = sword(model, shape);
		expect(after.cubes.length, label).toBeLessThanOrEqual(shape.curve && most === 13 ? 36 : most);
		expect(after.cubes.every(({ name }) => /^blade_((edge|tip)_)?\d+$/.test(name)), label).toBe(true);
		expect(text, label).toMatch(/^blade: \d+ cubes, \d+ for the back, \d+ for the edge/);
		expect([text.includes('stays open'), snaps.list], label).toEqual([false, []]);
		for (const cube of after.cubes) {
			for (const side of cube.to.map((v, i) => v - cube.from[i])) expect(Math.abs(side - Math.round(side)), label).toBeLessThan(1e-3);
			expect(Math.abs((cube.from[0] + cube.to[0]) / 2 - 8), label).toBeLessThan(0.26);
		}
		const thick = (part: RegExp) => new Set(after.cubes.filter(({ name }) => part.test(name)).map((cube) => Math.round(cube.to[0] - cube.from[0])));
		expect([thick(/^blade_\d/), thick(/edge|tip/)], label).toEqual([new Set([2]), new Set([1])]);
		const { rows } = sideView({ ...after, cubes: after.cubes.map((cube) => ({ ...cube, from: [7, cube.from[1], cube.from[2]] as Vec3, to: [9, cube.to[1], cube.to[2]] as Vec3 })) }, 0.13), top = rows[rows.length - 1].y;
		expect(Math.abs(top - shape.length + 4), label).toBeLessThan(2.1);
		rows.forEach(({ runs, y }) => expect(runs.length, `${label} hole at ${y}: ${JSON.stringify(runs)}`).toBe(1));
		rows.slice(1).forEach(({ runs: [[front, back]], y }, i) => {
			const [[f, b]] = rows[i].runs;
			if (y < top - 2.5) expect(Math.max(Math.abs(front - f), Math.abs(back - b)), `${label} step at ${y}`).toBeLessThan(0.3);
		});
		expect(review(after, { stage: 'final', rules: ['geo.zfight', 'geo.floating', 'geo.odd_angle', 'geo.bounds', 'geo.subpixel'] }).findings, label).toEqual([]);
	}
});

test('on a block a curved sword is an arc: one joint, and quarter pixels to one side below it and back above it', () => {
	const shape = { length: 36, width: 4, curve: 7 }, { after } = chain(block(), { name: 'blade', at: [8, -10, 8], direction: 'top', toward: 'front', sword: shape });
	const back = after.cubes.filter(({ name }) => /^blade_\d/.test(name));
	expect(new Set(back.map((c) => c.rotation[0]))).toEqual(new Set([0, 22.5]));
	expect(back.map((c) => c.rotation[0])).toEqual(back.map((c) => c.rotation[0]).sort((a, b) => a - b));
	// The outline of the back stays by the curve that was asked for.
	const { rows } = sideView({ ...after, cubes: back }, 0.5);
	for (const { y, runs } of rows.filter((row) => row.y < 14)) expect(Math.abs(Math.max(...runs[0]) - (10 + 7 * ((y + 10) / 36) ** 2)), `at ${y}`).toBeLessThan(0.7);
});

test('a sword bends away from its edge, in one joint on a block and in many where angles are free', () => {
	const backs = (s: Snapshot) => s.cubes.filter(({ name }) => /^blade_\d/.test(name)), shape = { length: 30, width: 4, curve: 5 };
	expect(backs(sword(block(), { ...shape, arc: false }).after).map((c) => c.rotation)).toEqual([[0, 0, 0], [22.5, 0, 0]]);
	const angles = backs(sword(mob(), shape).after).map((c) => c.rotation[0]);
	expect(angles.length).toBeGreaterThanOrEqual(5);
	expect([...angles].sort((a, b) => a - b)).toEqual(angles);
	const tip = (curve: number) => Number(/tip at [^,]+, [^,]+, (-?\d+(?:\.\d+)?)/.exec(sword(mob(), { ...shape, curve }).text)![1]);
	expect(tip(5)).toBeGreaterThan(12);
	expect(tip(-5)).toBeLessThan(8);
	// What 22.5 degrees cannot show is said, not built.
	expect(sword(block(), { length: 26, width: 5, upper: 4 }).snaps.list).toMatchObject([{ field: 'sword.upper', got: 5 }]);
	expect(() => sword(block(), { length: 26, width: 4, groove: true, edge: 2 })).toThrow(/leave 2 px for the back, a groove needs 3/);
	expect(() => sword(block(), { length: 26, width: 5, upper: 6, curve: 4, double: true })).toThrow(/either curved or changes its width/);
});

test('a chip breaks the outline of the edge once', () => {
	const whole = sword(block(), { length: 30, width: 4 }).after, { after } = sword(block(), { length: 30, width: 4, chips: [{ at: 12, length: 3 }] });
	expect(after.cubes.length).toBe(whole.cubes.length + 2);
	const front = (y: number) => sideView(after).rows.find((row) => row.y >= y)!.runs[0][0];
	expect(front(8) - front(4)).toBeCloseTo(1, 1);
	expect(front(12)).toBeCloseTo(front(4), 1);
});

test('a blade that does not fit is told the largest that does', () => {
	for (const shape of [{ sword: { length: 40, width: 4, curve: 5 } }, { sword: { length: 40, width: 5, double: true } }, { blade: { length: 40, width: 5, bend: 45 } }]) {
		const item = { name: 'blade', at: [8, 4, 8], direction: 'top', toward: 'front', ...shape } as Chain;
		let message = '';
		try { chain(block(), item); } catch (error) { message = String(error); }
		const most = Number(/The longest that fits there is (\d+)/.exec(message)?.[1]);
		expect(most, message).toBeGreaterThan(24);
		expect(() => chain(block(), { ...item, ...('sword' in shape ? { sword: { ...shape.sword, length: most } } : { blade: { ...shape.blade!, length: most } }) } as Chain)).not.toThrow();
	}
	expect(() => chain(mob(), { name: 'blade', at: [0, 4, 0], direction: 'top', toward: 'front', sword: { length: 60, width: 5, curve: 9 } })).not.toThrow();
});

test('where angles are free a claw may get thinner by half pixels, and its cubes then have a UV for each side', () => {
	const claw = { name: 'claw', at: [0, 10, 0] as Vec3, direction: 'top' as const, toward: 'right' as const, segments: [{ length: 5, width: 1.5, depth: 3.5 }, { length: 4, bend: 20, width: 1.5, depth: 3 }, { length: 4, bend: 20, width: 1, depth: 2.5 }, { length: 3.5, bend: 20, width: 1, depth: 1.5 }] };
	const own = mob(), free = { ...own, project: { ...own.project, optionalBoxUv: true } }, sizes = (s: Snapshot) => s.cubes.map((c) => c.to.map((v, i) => Math.round((v - c.from[i]) * 100) / 100).sort((a, b) => a - b));
	const { after, snaps } = chain(free, claw);
	expect(snaps.list).toEqual([]);
	expect(sizes(after)).toEqual([[1.5, 3.5, 5], [1.5, 3, 4], [1, 2.5, 4], [1, 1.5, 3.5]]);
	expect(after.cubes.every(({ boxUv }) => !boxUv)).toBe(true);
	looksJoined(after, 'claw');
	expect(review(after, { stage: 'final', rules: ['geo.subpixel', 'geo.odd_angle'] }).findings).toEqual([]);
	// Whole numbers keep the UV of the project. Where only whole boxes can be laid out, or on a block, sizes stay whole.
	expect(chain(free, { ...claw, segments: [{ length: 5, width: 2 }, { length: 4, bend: 20 }] }).after.cubes.every(({ boxUv }) => boxUv)).toBe(true);
	for (const model of [mob(), block()]) expect(sizes(chain(model, { ...claw, segments: claw.segments.map((s) => ({ ...s, ...(s.bend ? { bend: 22.5 } : {}) })) }).after).flat().every(Number.isInteger)).toBe(true);
	const blade = chain(free, { name: 'fang', at: [0, 10, 0], direction: 'top', toward: 'right', blade: { length: 12, width: 4, bend: 60, thickness: 1.5 } });
	expect(blade.snaps.list).toEqual([]);
	expect(new Set(blade.after.cubes.map((c) => Math.round((c.to[2] - c.from[2]) * 100) / 100))).toEqual(new Set([1.5, 1]));
	looksJoined(chain(free, claw).after, 'claw');
});
