import { expect, test } from 'vitest';
import { CUTOUTS } from './cutouts.ts';
import { MATERIALS } from './materials.ts';

test.each(Object.entries({ ...MATERIALS, ...CUTOUTS }))('%s: both swatches are clean grids of its own shades', (_name, { ramp, good, bad }) => {
	for (const rows of [good, bad]) {
		expect(new Set(rows.map((row) => row.length)).size).toBe(1);
		expect(rows.length).toBe(good.length);
		for (const char of rows.join('')) expect(char === '.' || ramp[char.charCodeAt(0) - 97], char).toBeTruthy();
	}
	expect(good[0].length).toBe(bad[0].length);
});
