import { apply, cubeCorners, cubeTransform, rotation, type Cube, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { gatherFacts, review } from '@bbmcp/quality';
import { expect, test } from 'vitest';
import { closeBend, euler } from '../chain.ts';
import { block, build, get, mob } from './help.ts';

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

const FANG: Chain = { name: 'fang', at: [8, 10, 8], direction: 'top', toward: 'right', taper: 1, segments: [{ length: 5, width: 4 }, { length: 4, bend: 22.5 }, { length: 4, bend: 22.5 }, { length: 3, bend: 22.5 }] };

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
	const tail: Chain = { name: 'tail', bone: 'body', at: [0, 12, 8], direction: 'back', toward: 'bottom', taper: 1, bones: true, segments: [{ length: 6, width: 4, bend: 20 }, { length: 6, bend: 15 }, { length: 5, bend: -30 }, { length: 5, bend: -20 }] };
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

test('the maths', () => {
	expect(closeBend(2, 2, 0)).toEqual({ ahead: 0, back: 0 });
	const mitre = closeBend(2, 2, 45);
	expect([mitre.ahead, mitre.back]).toEqual([expect.closeTo(2 * Math.tan(Math.PI / 8)), expect.closeTo(2 * Math.tan(Math.PI / 8))]);
	for (const order of ['XYZ', 'ZYX'] as const) for (const angles of [[10, 20, 30], [-80, 45, 170], [0, 0, -22.5]] as Vec3[]) {
		euler(rotation(angles, order), order).forEach((v, i) => expect(v).toBeCloseTo(angles[i], 6));
	}
});
