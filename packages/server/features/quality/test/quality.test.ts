import { emptyDiff, headOf, type Diff, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { expect, test } from 'vitest';
import { build, byHand, paint, toad, toadSpec } from '../../../../quality/test/samples.ts';
import { DEFECTS } from '../../../../quality/test/defects.ts';
import { defineFeature, defineTool, z } from '../../../core/api.ts';
import { renderEnvelope } from '../../../core/render.ts';
import { fakeRunner, reply } from '../../../core/testing.ts';
import quality from '../index.ts';

/** Stand-ins for the tools of other sessions. `bb_build` swaps the whole model for the next one in the queue. */
function bench(start: Snapshot) {
	const queue: { snapshot: Snapshot; changed: Diff }[] = [];
	const plain = (name: string, method: string) => defineTool({ name, title: name, description: name, scope: 'project', effect: 'write', input: {}, run: async (_input, ctx) => ({ text: String((await ctx.call(method)).value) }) });
	const others = defineFeature({
		id: 'others',
		tools: [
			plain('bb_build', 'x.edit'), plain('bb_paint', 'x.edit'), plain('bb_export', 'x.export'),
			defineTool({
				name: 'bb_look', title: 'l', description: 'l', scope: 'project', effect: 'read', input: { kind: z.enum(['sheet', 'silhouette']), views: z.array(z.string()) },
				async run({ kind, views }, ctx) {
					const { epoch, rev } = await ctx.snapshot();
					ctx.session.looks.push({ project: ctx.project().uuid, epoch, rev, kind, views, at: 0 });
					return {};
				},
			}),
		],
	});
	const fake = fakeRunner([quality, others], start, {
		'x.edit': () => {
			const step = queue.shift()!;
			const rev = fake.bridge.snapshot.rev + 1;
			fake.bridge.snapshot = { ...step.snapshot, rev, epoch: start.epoch, project: { ...step.snapshot.project, uuid: start.project.uuid, ref: start.project.ref }, meta: { ...fake.bridge.snapshot.meta } };
			return reply('done', { sync: { rev, mine: step.changed } });
		},
		'x.export': () => 'written',
		'core.meta': ({ patch }: { patch: Record<string, unknown> }) => {
			const meta = Object.fromEntries(Object.entries({ ...fake.bridge.snapshot.meta, ...patch }).filter(([, v]) => v !== null)) as unknown as Snapshot['meta'];
			fake.bridge.snapshot = { ...fake.bridge.snapshot, rev: fake.bridge.snapshot.rev + 1, meta };
			return reply({ meta }, { sync: { rev: fake.bridge.snapshot.rev, mine: { ...emptyDiff(), changed: [{ ref: 'p', uuid: 'p', kind: 'project', fields: { brief: [null, 1] } }] } } });
		},
	});
	const edit = (snapshot: Snapshot, tool = 'bb_build', kind: 'cube' | 'texture' | 'animation' = 'cube') => {
		const item = kind === 'cube' ? snapshot.cubes[0] : kind === 'texture' ? snapshot.textures[0] : snapshot.animations[2];
		queue.push({ snapshot, changed: { ...emptyDiff(), changed: [{ ref: item.ref, uuid: item.uuid, kind, fields: { x: [0, 1] } }] } });
		return fake.run(tool).finally(() => (queue.length = 0));
	};
	return { ...fake, edit, look: (kind = 'silhouette', views = ['front', 'left']) => fake.run('bb_look', { kind, views }) };
}
const withDefect = (rule: string, what?: string) => DEFECTS.find((d) => d.rule === rule && (!what || d.what.includes(what)))!.make();

test('a change reports what it broke, once, and what it fixed', async () => {
	const { edit } = bench(toad());
	const broken = await edit(withDefect('geo.floating'));
	expect(broken.findings).toMatchObject([{ rule: 'geo.floating', severity: 'tell' }]);
	expect(renderEnvelope(broken)).toContain('horn touches nothing');
	expect((await edit(withDefect('geo.floating'))).findings).toBeUndefined();
	const fixed = await edit(toad());
	expect(fixed.findings).toBeUndefined();
	expect(fixed.resolved).toEqual(['geo.floating']);
});

test('old problems of the user\'s model are not news', async () => {
	const { edit, run } = bench(withDefect('geo.floating'));
	expect((await edit(withDefect('geo.floating'))).findings).toBeUndefined();
	expect((await run('bb_review')).text).toContain('geo.floating');
});

test('a flood of findings is cut and errors come first', async () => {
	const { edit } = bench(toad());
	const mess = toadSpec();
	for (let i = 0; i < 6; i++) mess.parts.push({ name: `gem_${i}`, bone: 'body', from: [-20 + i * 6, 30, 0], size: [2, 2, 2] });
	mess.parts.push({ name: 'plate', bone: 'body', from: [-3, 8, 0], size: [6, 2, 4] });
	const envelope = await edit(build(mess));
	expect(envelope.findings).toHaveLength(4);
	expect(envelope.findings![0]).toMatchObject({ severity: 'error', rule: 'geo.zfight' });
	expect(envelope.moreFindings).toBeGreaterThan(1);
});

test('pixels and movement are checked when they change', async () => {
	const { edit, bridge } = bench(toad());
	expect((await edit(withDefect('tex.noise', 'brightness'), 'bb_paint', 'texture')).findings!.map((f) => f.rule)).toContain('tex.noise');
	const strike = withDefect('anim.even_spacing');
	bridge.snapshot.motion = strike.motion;
	expect((await edit(strike, 'bb_build', 'animation')).findings!.map((f) => f.rule)).toContain('anim.even_spacing');
});

test('painting waits for the silhouette of the current shape', async () => {
	const start = toad();
	start.meta.stage = 'blockout';
	const { edit, look, run, bridge } = bench(start);
	expect((await edit(toad(), 'bb_paint', 'texture')).error).toMatchObject({ code: 'GATE', next: expect.stringContaining('silhouette') });
	expect((await run('bb_brief', { stage: 'texture' })).error!.code).toBe('GATE');
	await look('sheet');
	expect((await run('bb_brief', { stage: 'texture' })).error!.code).toBe('GATE');
	await look('silhouette', ['front (partial)', 'left (partial)']);
	expect((await run('bb_brief', { stage: 'texture' })).error!.code).toBe('GATE');
	await look();
	expect((await run('bb_brief', { stage: 'texture' })).ok).toBe(true);
	expect(bridge.snapshot.meta.stage).toBe('texture');
	// Back is free, a detail that does not show in the outline changes nothing, and changing the shape makes the look worthless.
	expect((await run('bb_brief', { stage: 'form' })).ok).toBe(true);
	const same = toadSpec();
	same.parts[0].size = same.parts[0].size.map((v, i) => (i === 1 ? v - 0.1 : v)) as Vec3;
	await edit(build(same));
	expect((await run('bb_brief', { stage: 'colour_block' })).ok).toBe(true);
	expect((await run('bb_brief', { stage: 'form' })).ok).toBe(true);
	const other = toadSpec();
	other.parts[0].size = [13, 7, 12];
	await edit(build(other));
	// Once the shape was judged, only a new outline asks for another look.
	expect((await run('bb_brief', { stage: 'colour_block' })).ok).toBe(true);
	expect((await run('bb_brief', { stage: 'form' })).ok).toBe(true);
	other.parts[0].size = [20, 16, 20];
	await edit(build({ ...other, texture: 256 }));
	expect((await run('bb_brief', { stage: 'colour_block', idea: 'A toad under a lantern' })).error!.code).toBe('GATE');
	expect(bridge.snapshot.meta.brief!.idea).toBe('A toad under a lantern');
	await look();
	expect((await run('bb_brief', { stage: 'colour_block' })).ok).toBe(true);
});

test('undoing back to a shape that was seen counts as seen', async () => {
	const start = toad();
	start.meta.stage = 'form';
	const { edit, look, run } = bench(start);
	await look();
	const other = toadSpec();
	other.parts[0].size = [12, 7, 12];
	await edit(build(other));
	await edit(toad());
	expect((await run('bb_brief', { stage: 'texture' })).ok).toBe(true);
});

test('a model without stages can be painted at once', async () => {
	const { edit } = bench(toad());
	expect((await edit(paint(toad(), byHand), 'bb_paint', 'texture')).ok).toBe(true);
});

test('errors stop the export, tells do not, and only the user can let an error pass', async () => {
	const { run, bridge } = bench(withDefect('geo.zfight'));
	const refused = await run('bb_export');
	expect(refused.error).toMatchObject({ code: 'GATE', message: expect.stringContaining('geo.zfight') });
	expect(bridge.calls.some((call) => call.method === 'x.export')).toBe(false);
	expect((await run('bb_waive', { rule: 'geo.zfight', reason: 'nobody will ever see this' })).error!.code).toBe('GATE');
	expect((await run('bb_waive', { rule: 'geo.zfight', reason: 'nobody will ever see this', user_approved: true })).ok).toBe(true);
	expect(bridge.snapshot.meta.waivers![0].reason).toContain('approved by the user');
	expect((await run('bb_export')).ok).toBe(true);
	expect((await bench(withDefect('geo.floating')).run('bb_export')).ok).toBe(true);
	// Whether the game can load it is what the export itself checks, with its own words.
	expect((await bench(withDefect('geo.bounds')).run('bb_export')).ok).toBe(true);
	for (const name of ['creature', 'block', 'item'] as const) expect((await bench(fixture(name)).run('bb_export')).ok).toBe(true);
});

test('waivers need a real finding and a real reason, show up in the review and can be taken back', async () => {
	const { run, edit } = bench(withDefect('geo.floating'));
	expect((await run('bb_waive', { rule: 'geo.budget', reason: 'a long enough reason' })).error!.code).toBe('NOT_FOUND');
	expect((await run('bb_waive', { rule: 'geo.floating', reason: 'ok' })).error!.code).toBe('BAD_INPUT');
	expect((await run('bb_waive', { rule: 'geo', reason: 'a long enough reason' })).error!.code).toBe('BAD_INPUT');
	expect((await run('bb_waive', { rule: 'geo.nonsense', reason: 'a long enough reason' })).error!.next).toContain('geo.floating');
	expect((await run('bb_waive', { rule: 'geo.floating', parts: ['horn'], reason: 'a crown held by magic, see the brief' })).ok).toBe(true);
	const { text } = await run('bb_review');
	expect(text).toContain('1 waived');
	expect(text).toContain('a crown held by magic');
	expect(text).not.toContain('touches nothing');
	// Another floating part is another matter.
	const two = toadSpec();
	two.parts.push({ name: 'horn', bone: 'head', from: [-1, 14, -8], size: [2, 3, 2] }, { name: 'gem', bone: 'body', from: [-1, 20, 4], size: [2, 2, 2] });
	expect((await edit(build(two))).findings!.map((f) => f.message).join()).toContain('gem');
	expect((await run('bb_waive', { rule: 'geo.floating', remove: true })).ok).toBe(true);
	expect((await run('bb_review')).text).toContain('horn touches nothing');
});

test('the brief is merged, shown and asked for', async () => {
	const { run, bridge, edit } = bench(toad());
	expect((await edit(toad())).next).toContain('bb_brief');
	expect((await run('bb_brief')).text).toContain('no brief yet');
	const first = await run('bb_brief', { idea: 'A toad that wears a lantern as a hat', limits: { cubes: 30 } });
	expect(first.next).toContain('scale');
	// There is a model already, so nobody can say it is only at the brief.
	expect(bridge.snapshot.meta.stage).toBeUndefined();
	await run('bb_brief', { focal_point: 'the flame', limits: { floating: true } });
	expect(bridge.snapshot.meta.brief).toEqual({ idea: 'A toad that wears a lantern as a hat', focalPoint: 'the flame', limits: { cubes: 30, floating: true } });
	const shown = await run('bb_brief');
	expect(shown.text).toContain('Agreed limits: cubes 30, floating true');
	expect((await run('bb_brief', { idea: 'x' })).error!.code).toBe('BAD_INPUT');
});

test('the level of detail comes with what it asks for, by stage and kind', async () => {
	const { run, bridge } = bench(toad());
	expect((await run('bb_brief', { idea: 'A toad under a lantern', stage: 'form' })).text).toMatch(/Detail standard: As few cubes[^]*12 to 30 cubes, checks speak up above 40/);
	const boss = await run('bb_brief', { detail: 'showpiece' });
	expect(bridge.snapshot.meta.brief).toMatchObject({ detail: 'showpiece' });
	expect(boss.text).toMatch(/Detail showpiece:[^]*one region per call[^]*above 220/);
	expect(boss.next).not.toContain('ramps');
	expect((await run('bb_brief', { limits: { cubes: 120 } })).text).toContain('above 120');
	expect((await run('bb_brief', { detail: 'epic' })).error!.code).toBe('BAD_INPUT');
});

test('a review can be narrowed down and says what remains to judge', async () => {
	const { run } = bench(withDefect('geo.floating'));
	expect((await run('bb_review', { rules: ['tex'] })).text).not.toContain('geo.');
	expect((await run('bb_review', { parts: ['head'] })).text).toContain('geo.floating');
	expect((await run('bb_review', { parts: ['tail'] })).text).toContain('0 errors, 0 tells');
	expect((await run('bb_review', { parts: ['nose'] })).error!.code).toBe('NOT_FOUND');
	expect((await run('bb_review', { rules: ['taste'] })).error!.code).toBe('BAD_INPUT');
	const clean = await bench(toad()).run('bb_review', { stage: 'final' });
	expect(clean.text).toMatch(/49 checks: 0 errors, 0 tells, 0 notes/);
	expect(clean.next).toContain('judge by eye');
});
