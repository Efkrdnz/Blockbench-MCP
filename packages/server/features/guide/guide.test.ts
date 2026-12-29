import { fixture } from '@bbmcp/contract/fixtures';
import { expect, test } from 'vitest';
import { renderEnvelope } from '../../core/render.ts';
import { fakeRunner } from '../../core/testing.ts';
import { CUTOUTS } from './cutouts.ts';
import guide from './index.ts';
import { MATERIALS } from './materials.ts';
import { REFERENCE } from './reference.ts';

test.each(Object.entries({ ...MATERIALS, ...CUTOUTS }))('%s: both swatches are clean grids of its own shades', (_name, { ramp, good, bad }) => {
	for (const rows of [good, bad]) {
		expect(new Set(rows.map((row) => row.length)).size).toBe(1);
		expect(rows.length).toBe(good.length);
		for (const char of rows.join('')) expect(char === '.' || ramp[char.charCodeAt(0) - 97], char).toBeTruthy();
	}
	expect(good[0].length).toBe(bad[0].length);
});

test('without topics it lists them, and a project handle does no harm', async () => {
	const { run } = fakeRunner(guide, fixture('creature'));
	expect((await run('bb_guide', {})).text).toMatch(/Topics: design.*flat.*effects.*\.\nMaterials to paint: .*\nOutlines to draw: /);
	expect(await run('bb_guide', { topics: ['flat'], project: 'creature~123456' })).toMatchObject({ ok: true, text: expect.stringContaining('FLAT') });
	expect((await run('bb_guide', { topics: ['flat'], colour: 'red' })).error!.code).toBe('BAD_INPUT');
});

test('a note always arrives whole, and one that does not fit any more is named', async () => {
	const { run } = fakeRunner(guide, fixture('creature'));
	const alone = renderEnvelope(await run('bb_guide', { topics: ['reference'] }));
	expect(alone).toContain(REFERENCE);
	const many = renderEnvelope(await run('bb_guide', { topics: ['design', 'item', 'reference', 'flat'] })), last = many.split('\n').at(-1)!;
	expect(many).toContain(REFERENCE);
	expect(many).not.toContain('left out)');
	expect(many.length).toBeLessThan(15_000);
	expect(last).toMatch(/^Next: Not in this answer.*topics \["flat"\]/);
});

test('topic instead of topics, and one name instead of a list, simply work', async () => {
	const { run } = fakeRunner(guide, fixture('creature'));
	const right = await run('bb_guide', { topics: ['flat'] });
	expect(right.ok).toBe(true);
	for (const args of [{ topic: 'flat' }, { topic: ['flat'] }, { topics: 'flat' }]) expect(await run('bb_guide', args), JSON.stringify(args)).toEqual(right);
	expect((await run('bb_guide', { topic: 'nonsense' })).error!.code).toBe('BAD_INPUT');
	expect((await run('bb_guide', { subject: 'flat' })).error!.message).toMatch(/bb_guide takes topics/);
	expect((await run('bb_guide', { topic: 'flat', topics: ['item'] })).error!.code).toBe('BAD_INPUT');
});
