import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolError, type Diff } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { expect, test, vi } from 'vitest';
import { defineFeature, defineTool, z, type ServerFeature } from '../core/api.ts';
import { fileAccess } from '../core/files.ts';
import { describeTool, toResult } from '../core/mcp.ts';
import { INSTRUCTIONS } from '../core/instructions.ts';
import { buildRegistry } from '../core/registry.ts';
import { renderEnvelope } from '../core/render.ts';
import { fakeRunner, reply } from '../core/testing.ts';

const features = Object.values(import.meta.glob<{ default: ServerFeature }>('../features/*/index.ts', { eager: true })).map((m) => m.default);
const moved: Diff = { added: [], removed: [], changed: [{ ref: 'torso~c00000', uuid: 'c0', kind: 'cube', fields: { from: [[0, 0, 0], [1, 0, 0]] } }] };
const probe = (run: (input: any, ctx: any) => any, extra: object = {}) =>
	defineFeature({ id: 'probe', tools: [defineTool({ name: 'bb_probe', title: 'p', description: 'd', scope: 'project', effect: 'write', input: { n: z.number().default(1) }, run, ...extra })] });

test('every shipped tool has a schema that all clients can read', () => {
	const { tools } = buildRegistry(features, { script: true });
	expect(tools.size).toBeGreaterThan(5);
	expect(INSTRUCTIONS.length).toBeLessThan(4096);
	for (const tool of tools.values()) {
		const described = describeTool(tool);
		const text = JSON.stringify(described.inputSchema);
		expect(text, tool.name).not.toMatch(/"\$ref"|"\$defs"/);
		expect(described.inputSchema.type).toBe('object');
		expect(described.description.length, tool.name).toBeLessThan(2000);
	}
});

test('clashing features stop the start', () => {
	const a = probe(async () => ({}));
	expect(() => buildRegistry([a, a], { script: false })).toThrow('Two features');
	expect(() => buildRegistry([a, { ...a, id: 'other' }], { script: false })).toThrow('bb_probe');
	expect(() => buildRegistry([probe(async () => ({}), { input: { rev: z.number() } })], { script: false })).toThrow('automatically');
});

test('diffs from the plugin end up in the envelope and in the text', async () => {
	const { run } = fakeRunner(probe(async ({ n }, ctx) => ({ text: `n=${n} ${(await ctx.call('x.go', { n })).value}` })), fixture('creature'), {
		'x.go': () => reply('done', { sync: { rev: 7, mine: moved, user: moved } }),
	});
	const envelope = await run('bb_probe', {});
	expect(envelope).toMatchObject({ ok: true, rev: 7, changed: moved, userEdits: moved });
	const text = renderEnvelope(envelope);
	expect(text).toContain('n=1 done');
	expect(text).toContain('~ cube torso~c00000: from [0,0,0] → [1,0,0]');
	expect(text).toContain('THE USER EDITED');
	expect(toResult(envelope).content[0].type).toBe('text');
});

test('the newest revision is sent along, and an explicit one wins', async () => {
	const { run, bridge } = fakeRunner(probe(async (_input, ctx) => (await ctx.call('x.go'), {})), fixture('creature'), { 'x.go': () => reply(1, { sync: { rev: 5 } }) });
	await run('bb_probe');
	await run('bb_probe');
	await run('bb_probe', { rev: 2 });
	expect(bridge.calls.map((call) => call.seen?.rev)).toEqual([undefined, 5, 2]);
});

test('a tool that reads before it writes is still measured against what the AI knew', async () => {
	let rev = 5;
	const { run, bridge } = fakeRunner(probe(async (_input, ctx) => (await ctx.snapshot(), await ctx.call('x.go'), {})), fixture('creature'), { 'x.go': () => reply(1, { sync: { rev: ++rev, user: moved } }) });
	await run('bb_probe');
	const envelope = await run('bb_probe');
	const second = bridge.calls.slice(2).map((call) => [call.method, call.seen?.rev]);
	expect(second).toEqual([['core.snapshot', 6], ['x.go', 6]]);
	expect(envelope.userEdits).toEqual(moved);
});

test('hooks: before can stop a call, after adds findings, and its failure changes nothing', async () => {
	const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
	const work = probe(async (_input, ctx) => (await ctx.call('x.go'), {}));
	const methods = { 'x.go': () => reply(1, { sync: { mine: moved } }) };
	const gate: ServerFeature = { id: 'gate', tools: [], before: () => { throw new ToolError('GATE', 'look first', 'Call bb_look.'); } };
	const stopped = fakeRunner([work, gate], fixture('creature'), methods);
	expect((await stopped.run('bb_probe')).error).toMatchObject({ code: 'GATE' });
	expect(stopped.bridge.calls).toEqual([]);
	const review: ServerFeature = { id: 'review', tools: [], after: (_call, _ctx, changed) => ({ findings: [{ rule: 'geo.x', severity: 'tell', refs: [changed.changed[0].ref], message: 'm' }], more: 2 }) };
	const broken: ServerFeature = { id: 'broken', tools: [], after: () => { throw new Error('bug'); } };
	const envelope = await fakeRunner([work, broken, review], fixture('creature'), methods).run('bb_probe');
	expect(envelope).toMatchObject({ ok: true, moreFindings: 2, findings: [{ rule: 'geo.x' }] });
	quiet.mockRestore();
});

test('snapshot with pixels and motion works against a fixture', async () => {
	const { run } = fakeRunner(probe(async (_input, ctx) => {
		const snapshot = await ctx.snapshot({ pixels: true, motion: true });
		return { text: `${snapshot.cubes.length} ${snapshot.pixels[snapshot.textures[0].ref].length} ${snapshot.motion.length}` };
	}), fixture('creature'));
	expect((await run('bb_probe')).text).toBe('10 16384 2');
});

test('unknown arguments are refused with their name', async () => {
	const { run, bridge } = fakeRunner(probe(async () => ({})), fixture('creature'));
	const envelope = await run('bb_probe', { colour: 1 });
	expect(envelope.error).toMatchObject({ code: 'BAD_INPUT', message: expect.stringContaining('colour') });
	expect(bridge.calls).toEqual([]);
});

test('files: only inside the roots, never over something by accident', async () => {
	const root = mkdtempSync(join(tmpdir(), 'bbmcp-files-')), outside = mkdtempSync(join(tmpdir(), 'bbmcp-out-'));
	symlinkSync(outside, join(root, 'link'));
	const files = fileAccess([root]);
	for (const path of ['../x', join(outside, 'x'), 'link/x', 'a/../../x', '']) await expect(files.write(path, 'x'), path).rejects.toMatchObject({ code: 'BAD_INPUT' });
	const written = await files.write('deep/er/a.txt', 'one');
	expect(readFileSync(written, 'utf8')).toBe('one');
	await expect(files.write('deep/er/a.txt', 'two')).rejects.toThrow('already exists');
	await files.write('deep/er/a.txt', 'two', { overwrite: true });
	expect((await files.read('deep/er/a.txt')).toString()).toBe('two');
	writeFileSync(join(outside, 'secret'), 's');
	await expect(files.read('link/secret')).rejects.toMatchObject({ code: 'BAD_INPUT' });
});

test('long answers are cut, and say so', () => {
	const many: Diff = { added: Array.from({ length: 60 }, (_, i) => ({ ref: `c~${i}`, uuid: `${i}`, kind: 'cube' as const })), removed: [], changed: [] };
	const text = renderEnvelope({ ok: true, changed: many, text: 'x'.repeat(9000) });
	expect(text).toContain('36 more lines left out');
	expect(text).toContain('characters left out');
	expect(text.length).toBeLessThan(9000);
});

test('long values are cut by size too, and many keys become one line per track', () => {
	const wide: Diff = { added: [], removed: [], changed: Array.from({ length: 20 }, (_, i) => ({ ref: `c~${i}`, uuid: `${i}`, kind: 'cube' as const, fields: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((key) => [key, ['x'.repeat(80), 'y'.repeat(80)]])) as never })) };
	const text = renderEnvelope({ ok: true, changed: wide });
	expect(text.length).toBeLessThan(4600);
	expect(text).toMatch(/… 1\d more lines left out/);
	const key = { v: [0, 0, 0], interp: 'linear' };
	const fields = { length: [20, 24], 'head~aaaaaa.rotation@0': [null, key], 'head~aaaaaa.rotation@5': [null, key], 'head~aaaaaa.rotation@9': [key, null], 'leg.l~bbbbbb.position@5': [key, key], 'leg.l~bbbbbb.position@6': [key, key] } as never;
	const clip = renderEnvelope({ ok: true, changed: { added: [], removed: [], changed: [{ ref: 'walk~cccccc', uuid: 'c', kind: 'animation', fields }] } });
	expect(clip).toContain('~ animation walk~cccccc: length 20 → 24; head~aaaaaa rotation: 2 keys added, 1 key removed; leg.l~bbbbbb position: 2 keys changed');
});

test('what the user does while the checks run is in the same answer', async () => {
	const work = probe(async (_input, ctx) => (await ctx.call('x.go'), {}));
	const late: ServerFeature = { id: 'late', tools: [], after: async (_call, ctx) => void (await ctx.call('x.look')) };
	const envelope = await fakeRunner([work, late], fixture('creature'), { 'x.go': () => reply(1, { sync: { rev: 5, mine: moved } }), 'x.look': () => reply(1, { sync: { rev: 6, user: moved } }) }).run('bb_probe');
	expect(envelope).toMatchObject({ rev: 6, changed: moved, userEdits: moved });
});
