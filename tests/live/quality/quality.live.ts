import { mkdirSync, writeFileSync } from 'node:fs';
import type { Vec3 } from '@bbmcp/contract';
import { FIXTURES } from '@bbmcp/contract/fixtures';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { DEFECTS } from '../../../packages/quality/test/defects.ts';
import { build, lamp, toad, toadSpec } from '../../../packages/quality/test/samples.ts';
import { slop } from '../../../packages/quality/test/slop.ts';
import { openRig, type Rig } from '../harness/rig.ts';
import { place } from './place.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/quality', { recursive: true });
});
afterAll(async () => {
	// Blockbench itself stumbles over its start screen when the last tab closes. That is not ours.
	expect(rig.bb.errors.filter((line: string) => !line.includes("(reading 'update')"))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

const history = () => rig.bb.eval(() => (Undo as any).history.map((step: any) => step.action) as string[]);
const picture = async (name: string, yaw = 35) => writeFileSync(`.cache/quality/${name}.png`, (await rig.tool('bb_look', { yaw })).images[0].data);
const horn = { label: 'horn', cubes: [{ name: 'horn', bone: 'head', from: [-1, 16, -8] as Vec3, size: [2, 3, 2] as Vec3 }] };

test.each(FIXTURES)('shared fixture %s: reviewed as finished, no error and no tell', async (name) => {
	await rig.open(name);
	const { text } = await rig.tool('bb_review', { stage: 'final' });
	expect(text, text).toMatch(/: 0 errors, 0 tells/);
	expect(text).not.toContain('Could not look');
});

test.each([['toad', toad], ['lamp', lamp]])('clean %s: silent in the real Blockbench too', async (name, make) => {
	await place(rig, name, make());
	const { text, envelope } = await rig.tool('bb_review', { stage: 'final' });
	expect(text, text).toMatch(/: 0 errors, 0 tells, 0 notes/);
	expect(envelope.changed).toBeUndefined();
	await picture(name);
	await picture(`${name}-back`, 215);
});

test('planted defects are found through the real pipeline, movement included', async () => {
	// One per area is enough here: the unit tests go through all of them.
	for (const [rule, what] of [['geo.zfight', ''], ['rig.pivot', 'never set'], ['tex.noise', 'brightness'], ['tex.pillow', ''], ['anim.even_spacing', ''], ['anim.sine_body', ''], ['anim.ground', 'floor']]) {
		await place(rig, 'defect', DEFECTS.find((d) => d.rule === rule && d.what.includes(what))!.make());
		const { text } = await rig.tool('bb_review', { stage: 'final', rules: [rule] });
		expect(text, rule).toContain(`] ${rule} `);
	}
}, 120_000);

test('a generated looking model collects findings from every area', async () => {
	await place(rig, 'stalker', slop('stalker', 'noise'));
	const { text } = await rig.tool('bb_review', { stage: 'final' });
	for (const rule of ['geo.subpixel', 'geo.small_head', 'geo.thin_limb', 'rig.pivot', 'tex.noise', 'tex.colors', 'anim.twinning']) expect(text).toContain(rule);
	expect(text.length).toBeLessThan(9000);
	await picture('stalker');
});

test('a change is judged at once, and undo takes the finding away', async () => {
	await place(rig, 'toad', toad());
	const before = await history();
	const built = await rig.tool('bb_build', horn);
	expect(built.envelope.findings!.map((f) => f.rule)).toContain('geo.floating');
	expect(built.text).toContain('horn touches nothing');
	expect(await history()).toEqual([...before, 'AI: horn']);
	expect((await rig.tool('bb_undo')).envelope.resolved).toContain('geo.floating');
});

test('what the user breaks is not blamed on the AI, but the review sees it', async () => {
	await place(rig, 'toad', toad());
	await rig.tool('bb_review');
	await rig.user('Lift tail', () => {
		const cube = Cube.all.find((c) => c.name === 'tail')!;
		cube.from[1] += 9;
		cube.to[1] += 9;
	});
	const { text, envelope } = await rig.tool('bb_review');
	expect(envelope.userEdits!.changed.map((c) => c.ref)[0]).toMatch(/^tail~/);
	expect(envelope.changed).toBeUndefined();
	expect(text).toContain('tail touches nothing');
});

test('brief, stage and waivers are no undo steps, survive saving, and two AI sessions add to the same brief', async () => {
	await place(rig, 'toad', toad());
	await rig.tool('bb_build', horn);
	const steps = await history();
	await rig.tool('bb_brief', { idea: 'A toad with a horn that hovers over its head', asymmetry: 'one torn ear', limits: { cubes: 14 } });
	await rig.tool('bb_waive', { rule: 'geo.floating', reason: 'the horn hovers, that is the whole idea' });
	expect(await history()).toEqual(steps);

	// Each write starts from the newest brief, so a second AI adds to it and is told what the first one did.
	const other = await rig.another();
	await other.tool('bb_brief');
	await rig.tool('bb_brief', { scale: 'knee high' });
	const second = await other.tool('bb_brief', { focal_point: 'the horn' });
	expect(second.envelope.peerEdits).toBeDefined();
	expect(second.text).toContain('knee high');
	expect((await rig.tool('bb_brief')).text).toMatch(/knee high[\s\S]*the horn/);

	// The user works on something else in the meantime: no conflict, and it is reported.
	await rig.user('Move eye', () => void (Cube.all.find((c) => c.name === 'left_eye')!.from[1] -= 1));
	const noted = await rig.tool('bb_brief', { notes: 'the user moved the eye' });
	expect(noted.envelope.userEdits!.changed[0].ref).toMatch(/^left_eye~/);

	await rig.tool('bb_project', { action: 'save', path: 'toad.bbmodel' });
	await rig.reset();
	await rig.tool('bb_project', { action: 'open', path: 'toad.bbmodel' });
	expect((await rig.tool('bb_brief')).text).toContain('A toad with a horn');
	const { text } = await rig.tool('bb_review');
	expect(text).toContain('1 waived');
	expect(text).toContain('that is the whole idea');
	expect(text).not.toContain('touches nothing');
});

test('no paint before the silhouette was seen', async () => {
	await place(rig, 'toad', toad());
	await rig.tool('bb_brief', { idea: 'A toad that sits very still', stage: 'blockout' });
	await rig.tool('bb_look');
	const refused = await rig.attempt('bb_brief', { stage: 'texture' });
	expect(refused.envelope.error).toMatchObject({ code: 'GATE' });
	expect(refused.text).toContain('silhouette');
	expect((await rig.tool('bb_brief')).text).toContain('Stage blockout');
});

test('200 cubes do not slow the work down', async () => {
	const spec = toadSpec();
	spec.texture = 256;
	for (let i = 0; i < 190; i++) spec.parts.push({ name: `scale_${i}`, bone: 'body', from: [-5 + (i % 10), 10 + Math.floor(i / 100), -4 + (Math.floor(i / 10) % 10)], size: [1, 1, 1] });
	await place(rig, 'scales', build(spec));
	const time = async (work: () => Promise<unknown>) => {
		const start = performance.now();
		await work();
		return performance.now() - start;
	};
	const review = await time(() => rig.tool('bb_review', { stage: 'final' }));
	await rig.tool('bb_build', horn);
	const change = await time(() => rig.tool('bb_build', { ...horn, cubes: [{ ...horn.cubes[0], name: 'horn_b', from: [4, 16, -8] }] }));
	console.log(`review ${review.toFixed(0)} ms, change with checks ${change.toFixed(0)} ms`);
	expect(review).toBeLessThan(4000);
	expect(change).toBeLessThan(2000);
});
