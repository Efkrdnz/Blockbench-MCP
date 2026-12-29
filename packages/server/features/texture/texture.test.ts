import { fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { fakeRunner } from '../../core/testing.ts';
import feature from './index.ts';
import { makeRamp, parseRgb, paletteNotes, rampNotes, toLch } from './ramp.ts';

describe('ramps', () => {
	const BASES = ['#8a5a2b', '#5f6b35', '#4d7345', '#b81f3c', '#3a58b0', '#d9a520', '#8a4fc4', '#2f8f86', '#d06a9a', '#7a7a80', '#e0d0b0', '#1c1420'];
	test.each(BASES)('%s: readable steps, dark to light, hue moves, base kept', (base) => {
		for (const contrast of ['low', 'medium', 'high'] as const) {
			for (const shades of [3, 4, 5]) {
				const ramp = makeRamp({ base, shades, contrast });
				expect(ramp).toHaveLength(shades);
				expect(ramp).toContain(base);
				expect(rampNotes(ramp), `${contrast} ${ramp.join(' ')}`).toEqual([]);
			}
		}
	});
	test('the light side of brown does not turn olive', () => {
		for (const base of ['#8a5a2b', '#8f5f3c', '#c09a62', '#6e4a36']) for (const contrast of ['low', 'medium'] as const) {
			const light = toLch(parseRgb(makeRamp({ base, shades: 6, contrast }).at(-1)!));
			expect(light.h, `${base} ${contrast}`).toBeLessThan(88);
		}
	});
	test('shadows go to blue or purple, lights to yellow, and cold light turns that round', () => {
		const hue = (hex: string) => (toLch(parseRgb(hex)).h + 360) % 360;
		const [dark, , mid, , light] = makeRamp({ base: '#4d7345', shades: 5, contrast: 'medium' });
		expect(hue(dark)).toBeGreaterThan(hue(mid) + 10);
		expect(hue(light)).toBeLessThan(hue(mid) - 5);
		const cold = makeRamp({ base: '#4d7345', shades: 5, contrast: 'medium', coldLight: true });
		expect(hue(cold[0])).toBeLessThan(hue(mid));
		expect(hue(cold[4])).toBeGreaterThan(hue(mid));
	});
	test('planted faults are named', () => {
		expect(rampNotes(['#201810', '#403020', '#604830', '#806040']).join()).toMatch(/only the brightness changes/);
		expect(rampNotes(['#000000', '#705030', '#785838']).join()).toMatch(/only 8 apart.*pure black/);
		expect(rampNotes(['#705030', '#402010']).join()).toMatch(/not lighter/);
	});
});

test('ramps that fail together are named', () => {
	const ramp = (name: string, base: string) => ({ name, colors: makeRamp({ base }) });
	expect(paletteNotes([ramp('frame', '#8f5f3c'), ramp('panel', '#c09a62'), { name: 'eye', colors: ['#101018', '#30283a'] }])).toEqual([]);
	expect(paletteNotes([ramp('fur', '#46312a')]).join()).toMatch(/fur is nearly black/);
	expect(paletteNotes([ramp('oak', '#8f5f3c'), ramp('leather', '#8b5533')]).join()).toMatch(/oak and leather are so close/);
});

describe('tools', () => {
	const report = { pixels: 0, palette: { ramps: [], locked: false }, shades: [], outside: [] };
	test('bb_palette keeps other ramps and sends the pixels along', async () => {
		const model = fixture('creature');
		model.meta.palette = { locked: true, ramps: [{ name: 'skin', colors: ['#102010', '#305030'] }, { name: 'eye', colors: ['#f0c040'] }] };
		const { run, bridge } = fakeRunner(feature, model, { 'texture.palette': () => report });
		expect((await run('bb_palette', { ramps: [{ name: 'skin', colors: ['#101020', '#303060', '#5050a0'] }] })).ok).toBe(true);
		expect(bridge.calls.at(-1)!.params).toEqual({
			palette: { locked: true, ramps: [{ name: 'skin', colors: ['#101020', '#303060', '#5050a0'] }, { name: 'eye', colors: ['#f0c040'] }] },
			recolor: [['#102010', '#101020'], ['#305030', '#5050a0']],
		});
	});
	test('bad input never reaches Blockbench', async () => {
		const { run, bridge } = fakeRunner(feature, fixture('creature'));
		for (const [tool, args] of [
			['bb_palette', { ramps: [{ name: 'skin' }] }],
			['bb_palette', { ramps: [{ name: 'Skin Tone', base: '#112233' }] }],
			['bb_palette', { remove: ['nothing'] }],
			['bb_paint', { label: 'x', steps: [] }],
			['bb_paint', { label: 'x', steps: [{ op: 'noise', on: 'torso.all' }] }],
			['bb_uv', { action: 'pack', size: [63.5, 64] }],
			['bb_texture', { action: 'create', name: 'My Texture' }],
			['bb_texture', { action: 'animate' }],
			['bb_texture', { action: 'import', path: 'skin.jpg' }],
		] as const) {
			const answer = await run(tool, args as unknown as Record<string, unknown>);
			expect(answer.ok, `${tool} ${JSON.stringify(args)}`).toBe(false);
		}
		expect(bridge.calls.filter((call) => call.method.startsWith('texture.'))).toEqual([]);
	});
	test('descriptions stay short enough for every client', () => {
		for (const tool of feature.tools) expect(tool.description.length, tool.name).toBeLessThan(1400);
	});
});
