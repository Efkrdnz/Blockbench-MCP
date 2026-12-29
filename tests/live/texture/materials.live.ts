import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/texture', { recursive: true });
});
afterAll(async () => {
	// Blockbench itself logs this whenever the last project is closed.
	expect(rig.bb.errors.filter((text) => !/reading 'update'/.test(text))).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

/** Reads one way only: any mirroring or turn shows. */
const F = ['.....', '.WWW.', '.W...', '.WW..', '.W...', '.....'];
const pixels = () => rig.bb.eval(() => Array.from(Texture.all[0].ctx.getImageData(0, 0, Texture.all[0].width, Texture.all[0].height).data).join()) as Promise<string>;

/** The whole model from six sides, straight from Blockbench's renderer, one letter per model pixel. */
const seen = () =>
	rig.bb.eval(() => {
		const views: Record<string, [number[], number[]]> = { front: [[0, 0, -1], [0, 1, 0]], back: [[0, 0, 1], [0, 1, 0]], left: [[-1, 0, 0], [0, 1, 0]], right: [[1, 0, 0], [0, 1, 0]], top: [[0, 1, 0], [0, 0, 1]], bottom: [[0, -1, 0], [0, 0, -1]] };
		const { renderer } = (window as any).Screencam.NoAAPreview;
		// The box the cubes make together: 6 wide, 6 high, 6 long.
		const middle = new THREE.Vector3(0, 3, 0).add((Canvas as any).scene.position);
		const zoom = 8, size = 6;
		const out: Record<string, string[]> = {};
		for (const [side, [normal, up]] of Object.entries(views)) {
			renderer.setPixelRatio(1);
			renderer.setSize(size * zoom, size * zoom, false);
			const camera = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0.1, 20);
			camera.position.copy(middle).addScaledVector(new THREE.Vector3(...normal), 10);
			camera.up.set(...up);
			camera.lookAt(middle);
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = size * zoom;
			const ctx = canvas.getContext('2d')!;
			(Canvas as any).withoutGizmos(() => {
				renderer.render((Canvas as any).scene, camera);
				ctx.drawImage(renderer.domElement, 0, 0);
			});
			out[side] = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => (ctx.getImageData(x * zoom + zoom / 2, y * zoom + zoom / 2, 1, 1).data[0] > 90 ? 'W' : '.')).join(''));
		}
		return out;
	}) as Promise<Record<string, string[]>>;

test('a drawing on a whole side runs over all cubes and reads right from every side', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'halves', target: 'geckolib4.entity', texture_size: [64, 64] });
	// Four blocks that make one cube of 6, one of them with mirrored UV.
	const cubes = [['a', -3, -3], ['b', 0, -3], ['c', -3, 0], ['d', 0, 0]].map(([name, x, z]) => ({ name, from: [x, 0, z], size: [3, 6, 3] }));
	await rig.tool('bb_build', { label: 'cubes', cubes });
	await rig.tool('bb_uv', { action: 'pack', size: [64, 64] });
	await rig.tool('bb_uv', { action: 'set', items: [{ part: 'b', mirror: true }] });
	await rig.tool('bb_texture', { action: 'create', name: 'halves', color: '#202028' });
	const rows = F.map((row) => row.padEnd(6, '.'));
	for (const side of ['front', 'back', 'left', 'right', 'top', 'bottom']) await rig.tool('bb_paint', { label: side, legend: { W: '#f0f0e8' }, steps: [{ op: 'grid', on: ['a', 'b', 'c', 'd'], side, rows }] });
	const picture = await seen();
	for (const [side, letters] of Object.entries(picture)) expect(letters, side).toEqual(rows);
	const { text } = await rig.tool('bb_texture', { action: 'view', parts: ['a', 'b', 'c', 'd'], side: 'left', grid: true });
	expect(text).toMatch(/the left side 6x6/);
});

test('material and light: one undo step, the same result every time, and a picture of the model', async () => {
	await rig.open('creature');
	const before = await pixels();
	const index = await rig.bb.eval(() => Undo.index);
	await rig.tool('bb_palette', { ramps: [{ name: 'coat', base: '#8a6242', shades: 6 }] });
	const paint = { label: 'coat', steps: [{ op: 'material', on: '*.all', kind: 'fur', ramp: 'coat', level: 3 }, { op: 'light', on: '*.all', edges: 'soft' }] };
	const { images, text } = await rig.tool('bb_paint', paint);
	images.forEach((image, i) => writeFileSync(`.cache/texture/coat-${i}.png`, image.data));
	expect(text).not.toContain('Not in the palette');
	expect(images).toHaveLength(2);
	const after = await pixels();
	expect(after).not.toBe(before);
	expect(await rig.bb.eval(() => Undo.index)).toBe(index + 1);
	await rig.tool('bb_undo');
	expect(await pixels()).toBe(before);
	await rig.tool('bb_paint', paint);
	expect(await pixels()).toBe(after);
});

test('light goes by where turned bones really are', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'arm', target: 'geckolib4.entity', texture_size: [64, 64] });
	// The same box, once upright and once upside down.
	await rig.tool('bb_build', { label: 'arms', bones: [{ name: 'up', pivot: [-8, 6, 0] }, { name: 'over', pivot: [8, 6, 0], rotation: [180, 0, 0] }], cubes: [{ name: 'one', bone: 'up', from: [-12, 0, -4], size: [8, 12, 8] }, { name: 'two', bone: 'over', from: [4, 0, -4], size: [8, 12, 8] }] });
	await rig.tool('bb_uv', { action: 'pack', size: [64, 64] });
	await rig.tool('bb_palette', { ramps: [{ name: 'hide', colors: ['#302010', '#403020', '#504030', '#605040', '#706050'] }] });
	await rig.tool('bb_texture', { action: 'create', name: 'arm', color: 'hide.3' });
	await rig.tool('bb_paint', { label: 'light', steps: [{ op: 'light', on: ['one.all', 'two.all'], edges: 'none' }] });
	const rows = async (part: string) => (await rig.tool('bb_texture', { action: 'view', parts: [part], grid: true })).text.split('\n').filter((line) => /^\s+[a-e]{8}/.test(line)).map((line) => line.trim().slice(0, 8));
	const [one, two] = [await rows('one.north'), await rows('two.north')];
	expect([one[0], one[11]]).toEqual(['cccccccc', 'bbbbbbbb']);
	expect([two[0], two[11]]).toEqual(['bbbbbbbb', 'cccccccc']);
});
