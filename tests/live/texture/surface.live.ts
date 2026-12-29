import type { Snapshot } from '@bbmcp/contract';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { fromRows } from '../../../packages/server/features/reference/test/pictures.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/texture', { recursive: true });
}, 60_000);
afterAll(async () => {
	expect(rig.bb.errors.filter((text) => !/reading 'update'/.test(text))).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

const read = async (): Promise<Snapshot> => {
	const snapshot = (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
	const { files } = await rig.plugin('core.pixels', { textures: snapshot.textures.map((t) => t.ref) });
	return { ...snapshot, pixels: Object.fromEntries(snapshot.textures.map((t, i) => [t.ref, files[i].data])) };
};
/** Twelve pieces around a hole, the way a ring is built. */
const ring = async () => {
	await rig.tool('bb_project', { action: 'new', name: 'ring', target: 'geckolib4.item', texture_size: [64, 64] });
	await rig.tool('bb_build', { label: 'ring', cubes: Array.from({ length: 12 }, (_, i) => ({ name: `ring_${i + 1}`, from: [-2, 14, -1], size: [4, 2, 2], pivot: [0, 8, 0], rotation: [0, 0, [0, 30, 60, 90, 120, 150, 180, -150, -120, -90, -60, -30][i]] })) });
	await rig.tool('bb_uv', { action: 'pack', size: [64, 64] });
	await rig.tool('bb_texture', { action: 'create', name: 'ring', color: '#202028' });
	await rig.tool('bb_palette', { ramps: [{ name: 'copper', base: '#a8683f', shades: 6, contrast: 'medium' }] });
};
const complaints = async () => (await rig.tool('bb_review', { stage: 'final' })).text.includes('tex.broken_surface');

test('a ring is painted as one surface, remembered as one, and a groove runs around it', async () => {
	await ring();
	const start = await read(), index = await rig.bb.eval(() => Undo.index);
	const done = await rig.tool('bb_paint', { label: 'copper', steps: [{ op: 'material', kind: 'metal', ramp: 'copper', level: 4, on: 'ring_*.all' }], light: 'hard' });
	expect(done.text).toMatch(/12 cubes form one bent surface/);
	writeFileSync('.cache/texture/ring.png', done.images[0].data);
	expect(await rig.bb.eval(() => Undo.index)).toBe(index + 1);
	expect(((await read()).meta.ext!.texture as { runs: string[][] }).runs.map((run) => run.length)).toEqual([12]);
	expect(await complaints()).toBe(false);
	const view = await rig.tool('bb_texture', { action: 'view', parts: ['ring_*'], side: 'along' });
	expect(view.text).toMatch(/\d+x\d+/);
	const [, w, h] = /rolled out (\d+)x(\d+) px[^\n]*outer or upper rim[^\n]*meets the left/.exec(view.text)!.map(Number);
	const groove = await rig.tool('bb_paint', { label: 'groove', steps: [{ op: 'line', on: 'ring_*', side: 'along', color: 'copper.1', lip: 'copper.6', points: [[0, h >> 1], [w - 1, h >> 1]] }] });
	expect(groove.text).toMatch(/px changed/);
	await rig.tool('bb_undo', { steps: 2 });
	expect((await read()).pixels).toEqual(start.pixels);
	// Every piece drawn by itself, as before.
	await rig.tool('bb_paint', { label: 'pieces', steps: [{ op: 'grid', on: 'ring_*.north', rows: ['aooo', 'aooo'], legend: { a: 'copper.1', o: 'copper.5' } }] });
	expect(await complaints()).toBe(true);
});

test('from the picture: a band that crosses four cubes lands in its place on all of them', async () => {
	// Steel with a golden band from the lower left to the upper right.
	const rows = Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, (_, x) => (Math.abs(x + y - 15) < 3 ? 'g' : x + y < 15 ? 's' : 'd')).join(''));
	const { w, h, data } = fromRows(rows, { g: '#d9a441', s: '#6f86a8', d: '#3d4d6b' }, 8);
	const url = await rig.bb.eval((width: number, height: number, base64: string) => {
		const canvas = document.createElement('canvas');
		[canvas.width, canvas.height] = [width + 40, height + 40];
		canvas.getContext('2d')!.putImageData(new ImageData(Uint8ClampedArray.from(atob(base64), (c) => c.charCodeAt(0)), width, height), 20, 20);
		return canvas.toDataURL('image/png');
	}, w, h, Buffer.from(data).toString('base64'));
	writeFileSync(join(rig.folder, 'band.png'), Buffer.from(url.split(',')[1], 'base64'));
	await rig.tool('bb_project', { action: 'new', name: 'band', target: 'geckolib4.item', texture_size: [64, 64] });
	await rig.tool('bb_build', { label: 'plate', cubes: [[-8, 0], [0, 0], [-8, 8], [0, 8]].map(([x, y], i) => ({ name: `plate_${i + 1}`, from: [x, y, -1], size: [8, 8, 2] })) });
	await rig.tool('bb_uv', { action: 'pack', size: [64, 64] });
	await rig.tool('bb_texture', { action: 'create', name: 'band', color: '#202028' });
	await rig.tool('bb_palette', { ramps: [{ name: 'steel', base: '#5b6f92', shades: 5, contrast: 'medium' }, { name: 'gold', base: '#c8923a', shades: 5, contrast: 'medium' }] });
	expect((await rig.attempt('bb_paint', { label: 'too early', steps: [{ op: 'picture', on: 'plate_*.all' }] })).text).toMatch(/bb_reference/);
	await rig.tool('bb_reference', { picture: 'band.png', size: 16 });
	const { text } = await rig.tool('bb_paint', { label: 'picture', steps: [{ op: 'picture', on: 'plate_*.all', ramps: ['steel', 'gold'] }] });
	expect(text).toMatch(/From the picture: steel \d+ px, gold \d+ px/);
	const { text: view } = await rig.tool('bb_texture', { action: 'view', parts: ['plate_*'], side: 'front', grid: true });
	const legend = JSON.parse(/legend (\{[^\n]*?\})/.exec(view)![1]) as Record<string, string>, gold = new Set(Object.entries(legend).filter(([, shade]) => shade.startsWith('gold')).flatMap(([letters]) => [...letters]));
	const grid = view.split('\n').filter((line) => /^ {2}\S{16}$/.test(line)).map((line) => line.trim());
	expect(grid.length).toBe(16);
	const right = grid.flatMap((row, y) => [...row].map((letter, x) => gold.has(letter) === (rows[y][x] === 'g'))).filter(Boolean).length;
	expect(right / 256).toBeGreaterThan(0.93);
	// One flat gold in the picture stays one flat gold.
	expect(new Set(grid.flatMap((row) => [...row].filter((letter) => gold.has(letter)))).size).toBe(1);
});

test('an animated texture: paint reaches all frames where nothing moves, and the glow mask keeps step', async () => {
	await rig.open('creature');
	await rig.tool('bb_texture', { action: 'animate', frames: 3, frametime: 5, order: '1 2 3 2' });
	await rig.tool('bb_texture', { action: 'glow', colors: ['#f3cf5a'] });
	const times = () => rig.bb.eval(() => Texture.all.map((t: any) => [t.frame_time, t.frame_order]));
	expect((await times())[1]).toEqual((await times())[0]);
	await rig.tool('bb_paint', { label: 'one frame', frame: 2, steps: [{ op: 'dots', on: 'torso.up', points: [[0, 0]], color: '#123456' }] });
	const done = await rig.tool('bb_paint', { label: 'all', steps: [{ op: 'fill', on: 'torso.up', rect: [0, 0, 3, 2], color: '#f3cf5a' }] });
	expect(done.text).toMatch(/1 px differ from frame to frame/);
	expect(done.text).toMatch(/glow mask .* was brought along/);
	const { textures, pixels } = await read(), [base, mask] = textures.map((t) => pixels![t.ref]), size = base.length / 3;
	const differs = (a: number, b: number) => { let n = 0; for (let i = 0; i < size; i += 4) if (base.subarray(a * size + i, a * size + i + 4).join() !== base.subarray(b * size + i, b * size + i + 4).join()) n++; return n; };
	expect([differs(0, 1), differs(0, 2)]).toEqual([1, 1]);
	for (let i = 0; i < base.length; i += 4) expect(mask[i + 3] > 0).toBe(base[i] === 0xf3 && base[i + 1] === 0xcf && base[i + 2] === 0x5a && base[i + 3] > 0);
	await rig.tool('bb_texture', { action: 'animate', frames: 3, frametime: 2 });
	expect((await times()).map(([time]: any) => time)).toEqual([2, 2]);
});
