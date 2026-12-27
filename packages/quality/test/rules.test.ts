import type { Snapshot } from '@bbmcp/contract';
import { cube, FIXTURES, fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { covers, guessStage, keyOf, review, RULES } from '../src/index.ts';
import { DEFECTS, goodFigure } from './defects.ts';
import { build, lamp, toad, type PartSpec } from './samples.ts';

const nameOf = (s: Snapshot, ref: string) => [...s.cubes, ...s.bones, ...s.textures, ...s.animations].find((item) => item.ref === ref)?.name;
const say = (s: Snapshot, options = {}) => review(s, { stage: 'final', ...options }).findings.map((f) => `${f.severity} ${f.rule}: ${f.message}`);

describe('clean models', () => {
	test.each([['toad', toad], ['lamp', lamp]])('%s: not a single finding, not even a note', (_name, make) => {
		expect(say(make())).toEqual([]);
	});
	test('a figure with vanilla proportions has no complaint about its shape', () => {
		expect(say(goodFigure(), { areas: ['geometry'] }).filter((line) => !line.includes('perfect_symmetry'))).toEqual([]);
	});
	test.each(FIXTURES)('shared fixture %s: no error and no tell', (name) => {
		expect(say(fixture(name)).filter((line) => !line.startsWith('note'))).toEqual([]);
	});
});

describe('planted defects', () => {
	test.each(DEFECTS.map((d) => [`${d.rule}: ${d.what}`, d] as const))('%s', (_title, defect) => {
		const s = defect.make();
		const hits = review(s, { stage: 'final' }).findings.filter((f) => f.rule === defect.rule);
		expect(hits.map((f) => f.severity)).toContain(defect.severity);
		const pointed = new Set(hits.flatMap((f) => f.refs.map((ref) => nameOf(s, ref))));
		for (const name of defect.on) expect([...pointed]).toContain(name);
		for (const hit of hits) {
			expect(hit.message.length).toBeLessThan(420);
			expect(hit.message).not.toMatch(/NaN|undefined|Infinity/);
			expect(hit.fix ?? '').not.toMatch(/NaN|undefined|Infinity/);
			expect(hit.fix, 'a finding without a way out helps nobody').toBeTruthy();
		}
	});
	test('every rule has a planted defect, and only known rules are planted', () => {
		expect([...new Set(DEFECTS.map((d) => d.rule))].sort()).toEqual(RULES.map((r) => r.id).sort());
	});
});

describe('review', () => {
	test('judges only what the stage has reached', () => {
		const s = toad();
		s.meta.stage = 'blockout';
		expect(review(s).checked.some((id) => id.startsWith('tex.') || id.startsWith('anim.'))).toBe(false);
		expect(guessStage({ ...s, meta: { v: 1 } })).toBe('anim_polish');
		expect(guessStage({ ...lamp(), meta: { v: 1 } })).toBe('texture');
	});
	test('the brief can agree on exceptions', () => {
		const horn = DEFECTS.find((d) => d.rule === 'geo.floating')!.make();
		expect(say(horn, { rules: ['geo.floating'] })).toHaveLength(1);
		expect(say(horn, { rules: ['geo.floating'], brief: { idea: 'x', limits: { floating: true } } })).toEqual([]);
		const teeth = DEFECTS.find((d) => d.rule === 'geo.budget')!.make();
		expect(say(teeth, { rules: ['geo.budget'], brief: { idea: 'x', limits: { cubes: 50 } } })).toEqual([]);
	});
	test('the budget is one finding that names only parts nobody would miss', () => {
		const s = DEFECTS.find((d) => d.rule === 'geo.budget')!.make();
		const [first] = review(s, { stage: 'form', rules: ['geo.budget'] }).findings;
		expect(first).toMatchObject({ refs: [], measured: '46 cubes', limit: '40' });
		s.cubes.push({ ...cube(99, 'spike', { from: [-1, 10, 4], to: [1, 14, 6] }), ref: 'spike~000099' });
		const [second] = review(s, { stage: 'form', rules: ['geo.budget'] }).findings;
		expect(keyOf(second)).toBe(keyOf(first));
		expect(second.fix).not.toMatch(/spike|eye/);
	});
	test('slats over a pit, a belt and a blade tip earn their place, warts do not', () => {
		const parts = [
			{ name: 'floor', from: [1, 0, 1], size: [14, 2, 14] }, { name: 'front_wall', from: [1, 2, 1], size: [14, 8, 1] }, { name: 'back_wall', from: [1, 2, 14], size: [14, 8, 1] },
			{ name: 'left_wall', from: [1, 2, 2], size: [1, 8, 12] }, { name: 'right_wall', from: [14, 2, 2], size: [1, 8, 12] },
			...[3, 6, 9, 12].map((x) => ({ name: `slat_${x}`, from: [x, 8, 2], size: [1, 1, 12] })),
			{ name: 'belt', from: [2, 5, 0], size: [12, 1, 1] }, { name: 'left_wart', from: [5, 7, 0], size: [1, 1, 1] }, { name: 'right_wart', from: [10, 7, 0], size: [1, 1, 1] }, { name: 'post', from: [4, 10, 1], size: [1, 5, 1] }, { name: 'tip', from: [4, 15, 1], size: [1, 1, 1] },
		] as PartSpec[];
		const found = review(build({ target: 'java_block.1_20_1', texture: 128, parts }), { stage: 'final', rules: ['geo.silhouette_useless'] }).findings;
		expect(found.map((f) => f.refs[0].split('~')[0])).toEqual(['left_wart', 'right_wart']);
	});
	test('a box may be a box, a cube is not a name', () => {
		const lazy = (name: string, target: 'java_block.1_20_1' | 'geckolib4.entity' = 'java_block.1_20_1') => review(build({ target, parts: [{ name, from: [0, 0, 0], size: [8, 8, 8] }] }), { rules: ['rig.names'], stage: 'blockout' }).findings;
		for (const name of ['box', 'crate', 'block', 'bone']) expect(lazy(name), name).toEqual([]);
		for (const name of ['cube', 'cube_1', 'bone_2', 'group', 'element3', 'new']) expect(lazy(name), name).toHaveLength(1);
		expect(lazy('cube')[0].fix).toContain('lid');
		expect(lazy('cube', 'geckolib4.entity')[0].fix).toContain('snout');
	});
	test('a small shared patch is a tell while nothing is painted, a note on a finished model', () => {
		const flicker = (s: Snapshot) => review(s, { stage: 'final', rules: ['geo.zfight'] }).findings;
		expect(flicker(fixture('item'))).toMatchObject([{ severity: 'note' }]);
		expect(flicker({ ...fixture('item'), pixels: {} })).toMatchObject([{ severity: 'tell', message: 'Faces in the same plane flicker: barb and blade (south).' }]);
	});
	test('a turned cube may sit between the pixels, a straight one beside it may not', () => {
		const at = (rotation: [number, number, number]) => build({ target: 'java_block.1_20_1', parts: [{ name: 'foot', from: [0, 0, 0], size: [4, 4, 4] }, { name: 'horn', from: [6.13, 4, 6], size: [2, 5, 2], rotation }] });
		expect(say(at([0, 0, 22.5]), { rules: ['geo.subpixel'] })).toEqual([]);
		expect(say(at([0, 0, 0]), { rules: ['geo.subpixel'] })).toHaveLength(1);
	});
	test('a promised asymmetry that is missing is more than a note', () => {
		const s = DEFECTS.find((d) => d.rule === 'geo.perfect_symmetry')!.make();
		expect(review(s, { stage: 'final', brief: { idea: 'x', asymmetry: 'a scar over the left eye' }, rules: ['geo.perfect_symmetry'] }).findings[0]).toMatchObject({ severity: 'tell', message: expect.stringContaining('scar') });
	});
	test('a waiver covers its parts and nothing else', () => {
		const s = DEFECTS.find((d) => d.rule === 'geo.floating')!.make();
		const [finding] = review(s, { stage: 'final' }).findings;
		s.meta.waivers = [{ rule: 'geo.floating', refs: finding.refs, reason: 'a halo', rev: 1 }];
		const report = review(s, { stage: 'final' });
		expect(report.findings.filter((f) => f.rule === 'geo.floating')).toEqual([]);
		expect(report.waived).toHaveLength(1);
		expect(covers({ rule: 'geo.floating', refs: ['other~000000'], reason: '', rev: 0 }, finding)).toBe(false);
		expect(covers({ rule: 'geo.floating', reason: '', rev: 0 }, finding)).toBe(true);
	});
	test('says when it could not see', () => {
		const { pixels: _p, motion: _m, ...blind } = toad();
		expect(review(blind, { stage: 'final' }).blind).toEqual(['texture', 'animation']);
		expect(review(blind, { stage: 'final' }).findings).toEqual([]);
	});
	test('an empty project is fine', () => {
		const s = toad();
		Object.assign(s, { cubes: [], bones: [], animations: [], textures: [] });
		expect(review(s, { stage: 'final' }).findings).toEqual([]);
	});
	test('is pure and quick', () => {
		const s = toad(), before = JSON.stringify({ ...s, pixels: null });
		const first = JSON.stringify(review(s, { stage: 'final' }));
		expect(JSON.stringify(review(s, { stage: 'final' }))).toBe(first);
		expect(JSON.stringify({ ...s, pixels: null })).toBe(before);
		const start = performance.now();
		review(s, { stage: 'final' });
		expect(performance.now() - start).toBeLessThan(400);
	});
});
