import { fixture } from '@bbmcp/contract/fixtures';
import { expect, test } from 'vitest';
import { fakeRunner } from '../../core/testing.ts';
import { CUTOUTS } from './cutouts.ts';
import guide from './index.ts';
import { MATERIALS } from './materials.ts';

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
