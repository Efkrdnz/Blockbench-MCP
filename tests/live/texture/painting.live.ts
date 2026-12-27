import { mkdirSync, writeFileSync } from 'node:fs';
import { FACES, type FaceName, type Vec3 } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/texture', { recursive: true });
});
afterAll(async () => {
	expect(ours(rig.bb.errors)).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

/** Blockbench 5.2.4 itself logs this whenever the last project is closed: its start screen looks for a resizer it does not have. */
const ours = (errors: string[]) => errors.filter((text) => !/reading 'update'/.test(text));

/** Reads one way only: any mirroring or turn shows. */
const F = ['WWWWW', 'W....', 'WWWW.', 'W....', 'W....', 'W....'];
const LEGEND = { W: '#f0f0e8' };
const SIZE: Vec3 = [5, 7, 6];

/**
 * What a player sees, straight from Blockbench's renderer: a camera right in front of each face, top left of the
 * picture where a reader expects it. Independent of all our UV maths.
 */
const seen = (name: string) =>
	rig.bb.eval((name: string) => {
		const cube = Cube.all.find((c) => c.name === name)!;
		const [w, h, d] = cube.size() as number[];
		const middle = new THREE.Vector3(...cube.from.map((v, i) => (v + cube.to[i]) / 2)).add((Canvas as any).scene.position);
		const views: Record<string, [number[], number[], number, number, number]> = {
			north: [[0, 0, -1], [0, 1, 0], w, h, d],
			south: [[0, 0, 1], [0, 1, 0], w, h, d],
			east: [[1, 0, 0], [0, 1, 0], d, h, w],
			west: [[-1, 0, 0], [0, 1, 0], d, h, w],
			up: [[0, 1, 0], [0, 0, -1], w, d, h],
			down: [[0, -1, 0], [0, 0, 1], w, d, h],
		};
		const { renderer } = (window as any).Screencam.NoAAPreview;
		const out: Record<string, string[]> = {};
		for (const [face, [normal, up, a, b, depth]] of Object.entries(views)) {
			const zoom = 8;
			renderer.setPixelRatio(1);
			renderer.setSize(a * zoom, b * zoom, false);
			const camera = new THREE.OrthographicCamera(-a / 2, a / 2, b / 2, -b / 2, 0.1, 2);
			camera.position.copy(middle).addScaledVector(new THREE.Vector3(...normal), depth / 2 + 1);
			camera.up.set(...up);
			camera.lookAt(middle);
			const canvas = document.createElement('canvas');
			[canvas.width, canvas.height] = [a * zoom, b * zoom];
			const ctx = canvas.getContext('2d')!;
			(Canvas as any).withoutGizmos(() => {
				renderer.render((Canvas as any).scene, camera);
				ctx.drawImage(renderer.domElement, 0, 0);
			});
			out[face] = Array.from({ length: b }, (_, y) => Array.from({ length: a }, (_, x) => (ctx.getImageData(x * zoom + zoom / 2, y * zoom + zoom / 2, 1, 1).data[0] > 90 ? 'W' : '.')).join(''));
		}
		return out;
	}, name) as Promise<Record<FaceName, string[]>>;
const expected = (face: FaceName) => {
	const width = face === 'east' || face === 'west' ? 6 : 5, height = face === 'up' || face === 'down' ? 6 : 7;
	return Array.from({ length: height }, (_, y) => (F[y] ?? '.....').padEnd(width, '.'));
};
const readsRight = async (name: string) => {
	const picture = await seen(name);
	for (const face of FACES) expect(picture[face], `${name}.${face}`).toEqual(expected(face));
};
const paintF = (cube: string) => rig.tool('bb_paint', { label: `F on ${cube}`, legend: LEGEND, steps: [{ op: 'fill', on: `${cube}.all`, color: '#202028' }, { op: 'grid', on: `${cube}.all`, rows: F }] });

test('an F painted on six faces reads correctly: box UV, plain and mirrored', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'letters', target: 'geckolib4.entity', texture_size: [64, 64] });
	await rig.tool('bb_build', { label: 'cubes', cubes: [{ name: 'plain', from: [-12, 0, -3], size: SIZE }, { name: 'mirrored', from: [4, 0, -3], size: SIZE }] });
	await rig.tool('bb_uv', { action: 'pack', size: [64, 64] });
	await rig.tool('bb_uv', { action: 'set', items: [{ part: 'mirrored', mirror: true }] });
	await rig.tool('bb_texture', { action: 'create', name: 'letters' });
	await paintF('plain');
	const { images } = await paintF('mirrored');
	writeFileSync('.cache/texture/f-net.png', images[0].data);
	await readsRight('plain');
	await readsRight('mirrored');
	const flipped = (await rig.tool('bb_uv', { action: 'view' })).text;
	expect(flipped).toMatch(/mirrored~\w+ 5x7x6 at \d+,\d+ mirrored/);
});

test('an F painted on six faces reads correctly: per-face UV, turned and flipped every way', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'faces', target: 'java_block.1_21_1', texture_size: [64, 64] });
	const names = ['turn0', 'turn90', 'turn180', 'turn270', 'flip_x', 'flip_y', 'flip_x_turn90'];
	await rig.tool('bb_build', { label: 'cubes', cubes: names.map((name, i) => ({ name, from: [-14 + (i % 4) * 8, i < 4 ? 0 : 16, 2], size: SIZE })) });
	// Every face gets its own 8x8 cell.
	const items = names.flatMap((name, row) => {
		const turn = Number(/turn(\d+)/.exec(name)?.[1] ?? 0);
		return FACES.map((face, column) => {
			const [w, h] = [face === 'east' || face === 'west' ? 6 : 5, face === 'up' || face === 'down' ? 6 : 7];
			let [x1, y1] = [column * 8, row * 8];
			// A picture turned by a quarter needs a place with the sides swapped, or it would be stretched.
			let [x2, y2] = turn % 180 ? [x1 + h, y1 + w] : [x1 + w, y1 + h];
			if (name.includes('flip_x')) [x1, x2] = [x2, x1];
			if (name.includes('flip_y')) [y1, y2] = [y2, y1];
			return { part: `${name}.${face}`, uv: [x1, y1, x2, y2], rotation: turn };
		});
	});
	await rig.tool('bb_uv', { action: 'set', items });
	await rig.tool('bb_texture', { action: 'create', name: 'faces' });
	for (const name of names) {
		await paintF(name);
		await readsRight(name);
	}
	expect((await rig.tool('bb_uv', { action: 'view' })).text).toContain('No overlaps');
});

test('around: a strip over four sides ends up on the right side each time', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'ring', target: 'geckolib4.entity', texture_size: [64, 32] });
	await rig.tool('bb_build', { label: 'cube', cubes: [{ name: 'post', from: [-2, 0, -3], size: SIZE }] });
	await rig.tool('bb_texture', { action: 'create', name: 'ring' });
	// East is 6 wide, north 5, west 6, south 5.
	await rig.tool('bb_paint', { label: 'F', legend: LEGEND, steps: [{ op: 'fill', on: 'post.all', color: '#202028' }, { op: 'stamp', on: 'post.around', rows: F, points: [[0, 0], [6, 0], [11, 0], [17, 0]] }] });
	const picture = await seen('post');
	for (const face of ['east', 'north', 'west', 'south'] as const) expect(picture[face], face).toEqual(expected(face));
	expect(picture.up.join('')).not.toContain('W');
	// A belt has no gap at the corners.
	await rig.tool('bb_paint', { label: 'belt', legend: LEGEND, steps: [{ op: 'line', on: 'post.around', points: [[0, 6], [21, 6]], color: '#f0f0e8' }] });
	const belt = await seen('post');
	for (const face of ['east', 'north', 'west', 'south'] as const) expect(belt[face][6]).toBe('W'.repeat(belt[face][6].length));
});

test('one call is one undo step, and a failed step paints nothing', async () => {
	await rig.open('creature');
	const pixels = () => rig.bb.eval(() => Array.from(Texture.all[0].ctx.getImageData(0, 0, 64, 64).data).join()) as Promise<string>;
	const steps = () => rig.bb.eval(() => Undo.index) as Promise<number>;
	const [before, index] = [await pixels(), await steps()];
	await rig.tool('bb_paint', { label: 'three things', steps: [{ op: 'fill', on: 'torso.up', color: '#445566' }, { op: 'line', on: 'torso.north', points: [[0, 0], [5, 3]], color: '#112233' }, { op: 'dots', on: 'skull.north', points: [[1, 1]], color: '#ffeecc' }] });
	const after = await pixels();
	expect(await steps()).toBe(index + 1);
	expect(await rig.bb.eval(() => Undo.history.at(-1)!.action)).toBe('AI: three things');
	await rig.tool('bb_undo');
	expect(await pixels()).toBe(before);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(await pixels()).toBe(after);

	const failed = await rig.attempt('bb_paint', { label: 'half', steps: [{ op: 'fill', on: 'torso.up', color: '#000000' }, { op: 'grid', on: 'torso.north', rows: ['aaaaaaaaaaaaaaaaaaaaaaaa'], legend: { a: '#ffffff' } }] });
	expect(failed.envelope.error).toMatchObject({ code: 'BAD_INPUT', message: expect.stringMatching(/Step 2 .*24x1.*is 10x6/) });
	expect(await pixels()).toBe(after);
	expect(await steps()).toBe(index + 1);
});

test('the user paints meanwhile: refused once with the edit shown, then built upon', async () => {
	await rig.open('creature');
	await rig.tool('bb_context');
	await rig.user('My stroke', () => {
		const texture = Texture.all[0];
		texture.ctx.fillStyle = '#ff00ff';
		texture.ctx.fillRect(40, 50, 3, 3);
		texture.updateChangesAfterEdit();
	});
	const paint = { label: 'late', steps: [{ op: 'fill', on: 'torso.up', color: '#445566' }] };
	const refused = await rig.attempt('bb_paint', paint);
	expect(refused.envelope.error!.code).toBe('CONFLICT');
	expect(refused.envelope.userEdits!.changed[0].fields.pixels[1]).toEqual({ rect: [40, 50, 3, 3], count: 9 });
	await rig.tool('bb_paint', paint);
	expect(await rig.bb.eval(() => [...Texture.all[0].ctx.getImageData(41, 51, 1, 1).data])).toEqual([255, 0, 255, 255]);
});

test('locks: packing goes around a locked cube, and a locked texture cannot be painted', async () => {
	await rig.open('creature');
	const lock = (what: string) => rig.bb.eval((what: string) => void (window as any).__bbmcp.setLocks([(what === 'texture' ? Texture.all[0] : Cube.all.find((c) => c.name === what)!).uuid]), what);
	const offset = () => rig.bb.eval(() => [...Cube.all.find((c) => c.name === 'skull')!.uv_offset]);
	await lock('skull');
	const before = await offset();
	const packed = await rig.tool('bb_uv', { action: 'pack', move_paint: false });
	expect(packed.text).toMatch(/Locked by the user, left in place: skull~/);
	expect(packed.text).toContain('No overlaps');
	expect(await offset()).toEqual(before);
	await lock('texture');
	const refused = await rig.attempt('bb_paint', { label: 'no', steps: [{ op: 'fill', on: 'torso.up', color: '#445566' }] });
	expect(refused.envelope.error!.code).toBe('LOCKED');
});

test('says what else a stroke changes', async () => {
	await rig.open('creature');
	const { text } = await rig.tool('bb_paint', { label: 'leg', steps: [{ op: 'dots', on: 'right_front_leg.north', points: [[1, 1]], color: '#ffeecc' }] });
	expect(text).toMatch(/1 px changed.*\n.*Also visible on left_front_leg~\w+\.north, which share/);
});
