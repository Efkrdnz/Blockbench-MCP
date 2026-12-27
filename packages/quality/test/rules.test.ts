import type { Snapshot } from '@bbmcp/contract';
import { FIXTURES, fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { covers, guessStage, review, RULES } from '../src/index.ts';
import { DEFECTS, goodFigure } from './defects.ts';
import { lamp, toad } from './samples.ts';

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
		expect(say(teeth, { rules: ['geo.budget'], brief: { idea: 'x', limits: { cubes: 45 } } })).toEqual([]);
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
