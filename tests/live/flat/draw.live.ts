import { FACES, type FaceName, type Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
}, 60_000);
/** Blockbench 5.2.4 itself logs this whenever the last project is closed. */
afterAll(async () => {
	expect(rig.bb.errors.filter((text) => !/reading 'update'/.test(text))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

/** Reads one way only. */
const F = ['WWWWW', 'W....', 'WWWW.', 'W....', 'W....', 'W....', 'W....'];
const BACK = F.map((row) => [...row].reverse().join('')), UPSIDE = [...F].reverse();
const legend = { W: '#f0f0e8' };
const start = (target: string) => rig.tool('bb_project', { action: 'new', name: 'flat', target });
const snapshot = async () => (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
const without = ({ rev: _rev, epoch: _epoch, meta: _meta, project: { saved: _saved, ...project }, ...rest }: Snapshot) => ({ ...rest, project });

/**
 * What a player sees, straight from Blockbench's renderer, with a camera in front of one side of everything that is
 * there. Independent of all our maths. `lone` draws only faces that look at the camera, as blocks in the game.
 */
const seen = (side: FaceName, name = 'sign') =>
	rig.bb.eval((side: string, name: string) => {
		const cubes = Cube.all.filter((c) => c.name === name || c.name.startsWith(`${name}_`));
		const lo = [0, 1, 2].map((i) => Math.min(...cubes.map((c) => c.from[i] - c.inflate))), hi = [0, 1, 2].map((i) => Math.max(...cubes.map((c) => c.to[i] + c.inflate)));
		const [w, h, d] = hi.map((v, i) => v - lo[i]);
		const middle = new THREE.Vector3(...lo.map((v, i) => (v + hi[i]) / 2)).add((Canvas as any).scene.position);
		const views: Record<string, [number[], number[], number, number, number]> = {
			north: [[0, 0, -1], [0, 1, 0], w, h, d], south: [[0, 0, 1], [0, 1, 0], w, h, d], east: [[1, 0, 0], [0, 1, 0], d, h, w],
			west: [[-1, 0, 0], [0, 1, 0], d, h, w], up: [[0, 1, 0], [0, 0, -1], w, d, h], down: [[0, -1, 0], [0, 0, 1], w, d, h],
		};
		const { renderer } = (window as any).Screencam.NoAAPreview;
		const [normal, up, a, b, depth] = views[side], zoom = 8;
		renderer.setPixelRatio(1);
		renderer.setSize(Math.round(a * zoom), Math.round(b * zoom), false);
		const camera = new THREE.OrthographicCamera(-a / 2, a / 2, b / 2, -b / 2, 0.1, depth + 2);
		camera.position.copy(middle).addScaledVector(new THREE.Vector3(...normal), depth / 2 + 1);
		camera.up.set(...(up as [number, number, number]));
		camera.lookAt(middle);
		const canvas = document.createElement('canvas');
		[canvas.width, canvas.height] = [Math.round(a * zoom), Math.round(b * zoom)];
		const ctx = canvas.getContext('2d')!;
		(Canvas as any).withoutGizmos(() => {
			renderer.render((Canvas as any).scene, camera);
			ctx.drawImage(renderer.domElement, 0, 0);
		});
		return Array.from({ length: Math.round(b) }, (_, y) => Array.from({ length: Math.round(a) }, (_, x) => (ctx.getImageData(x * zoom + zoom / 2, y * zoom + zoom / 2, 1, 1).data[0] > 90 ? 'W' : '.')).join(''));
	}, side, name);
const OTHER: Record<FaceName, FaceName> = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };

test.each(['geckolib4.entity', 'vanilla_entity.1_21_1', 'java_block.1_20_1'])('%s: a letter F reads right from its side and mirrored from behind, on all six sides', async (target) => {
	await start(target);
	for (const facing of FACES) {
		await rig.tool('bb_draw', { label: 'sign', legend, show: false, replace: true, planes: [{ name: 'sign', rows: F, at: [8, 6, 8], facing }] });
		expect(await seen(facing), facing).toEqual(F);
		expect(await seen(OTHER[facing]), `${facing} from behind`).toEqual(facing === 'up' || facing === 'down' ? UPSIDE : BACK);
	}
	expect((await rig.tool('bb_context')).text).toContain('sign');
});

test('a cut-out of a plate reads right from both sides', async () => {
	await start('java_block.1_21_1');
	await rig.tool('bb_draw', { label: 'sign', legend, show: false, planes: [{ name: 'sign', rows: F, at: [8, 6, 8], form: 'thick', depth: 2 }] });
	expect(await seen('north')).toEqual(F);
	expect(await seen('south')).toEqual(BACK);
	expect(await seen('west')).toEqual(F.map(() => 'WW'));
});

test('a shell shows its rows on the sides they were drawn for', async () => {
	await rig.open('creature');
	const { cubes } = await snapshot();
	const body = [...cubes].sort((a, b) => (b.to[0] - b.from[0]) * (b.to[1] - b.from[1]) - (a.to[0] - a.from[0]) * (a.to[1] - a.from[1]))[0];
	const [w, h] = body.to.map((v, i) => v - body.from[i]);
	const rows = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => ((F[y]?.[x] ?? '.') === 'W' ? 'W' : '.')).join(''));
	const { text } = await rig.tool('bb_draw', { label: 'cloak', legend, show: false, shells: [{ name: 'cloak', over: body.ref, north: rows, up: ['WW'] }] });
	expect(text).toContain('cloak');
	const cloak = (await snapshot()).cubes.find((c) => c.name === 'cloak')!;
	expect(cloak.inflate).toBeCloseTo(body.inflate + 0.25);
	expect(cloak.parent).toBe(body.parent);
});

test('one call is one undo step: bones, planes, texture size and pixels come and go together', async () => {
	await rig.open('creature');
	const before = without(await snapshot()), pixels = (await rig.plugin('core.pixels', { textures: before.textures.map((t) => t.ref) })).files.map((f) => Buffer.from(f.data).toString('base64'));
	const big = Array.from({ length: 40 }, (_, y) => 'W'.repeat(40 - (y % 3)));
	await rig.tool('bb_draw', { label: 'banner', legend, show: false, planes: [{ name: 'banner', rows: big, at: [0, 60, 0], hold: 'top', joints: [{ at: 14 }, { at: 27 }] }] });
	const after = await snapshot();
	expect(after.bones.length).toBe(before.bones.length + 3);
	expect(after.project.uvWidth * after.project.uvHeight).toBeGreaterThan(before.project.uvWidth * before.project.uvHeight);
	await rig.tool('bb_undo');
	const undone = await snapshot();
	expect(without(undone)).toEqual(before);
	expect((await rig.plugin('core.pixels', { textures: before.textures.map((t) => t.ref) })).files.map((f) => Buffer.from(f.data).toString('base64'))).toEqual(pixels);
	await rig.tool('bb_undo', { direction: 'redo' });
	const again = await snapshot();
	expect(again.cubes.map((c) => c.name).sort()).toEqual(after.cubes.map((c) => c.name).sort());
	expect(again.project.uvWidth).toBe(after.project.uvWidth);
});

test('a drawing the user has changed since is not painted over', async () => {
	await start('geckolib4.entity');
	await rig.tool('bb_draw', { label: 'sign', legend, show: false, planes: [{ name: 'sign', rows: F, at: [0, 6, 0] }] });
	await rig.user('Move', () => void (Cube.all[0].from[1] -= 1));
	const again = await rig.attempt('bb_draw', { label: 'sign', legend, show: false, replace: true, planes: [{ name: 'sign', rows: BACK, at: [0, 6, 0] }] });
	expect(again.isError).toBe(true);
	expect(again.text).toMatch(/CONFLICT/);
	const cube = (await snapshot()).cubes[0];
	expect(cube.from[1]).toBe(5);
});

test('planes move with their bone, and a jointed one bends at its joints', async () => {
	await start('geckolib4.entity');
	await rig.tool('bb_build', { label: 'body', bones: [{ name: 'body', pivot: [0, 10, 0] }], cubes: [{ name: 'body', bone: 'body', from: [-4, 6, -6], size: [8, 8, 12] }] });
	await rig.tool('bb_draw', { label: 'wing', legend, show: false, planes: [{ name: 'left_wing', bone: 'body', rows: ['WWWWWWWWWWWW', 'WWWWWWWWWWW.', '.WWWWWWWWW..'], at: [-4, 13, 0], hold: 'left', joints: [{ at: 6 }], mirror: true }] });
	const { bones } = await snapshot();
	expect(bones.map((b) => b.name)).toEqual(['body', 'left_wing_1', 'left_wing_2', 'right_wing_1', 'right_wing_2']);
	expect(bones.map((b) => b.pivot[0])).toEqual([0, -4, -10, 4, 10]);
	const reach = () =>
		rig.bb.eval(() => Object.fromEntries(['left_wing_1', 'left_wing_2'].map((bone) => {
			const cube = Cube.all.find((c) => (c.parent as any).name === bone)!;
			(Canvas as any).scene.updateMatrixWorld();
			return [bone, cube.mesh.getWorldPosition(new THREE.Vector3()).toArray().map((v: number) => Math.round(v * 100) / 100)];
		})));
	const rest = await reach();
	await rig.bb.eval(() => void (Group.all.find((g) => g.name === 'left_wing_2')!.mesh.rotation.z = Math.PI / 2));
	expect((await reach()).left_wing_1).toEqual(rest.left_wing_1);
	await rig.bb.eval(() => void (Group.all.find((g) => g.name === 'body')!.mesh.rotation.y = Math.PI));
	const turned = await reach();
	expect(turned.left_wing_1[0]).toBeCloseTo(-rest.left_wing_1[0], 1);
});

test('the pictures show the drawing and the model', async () => {
	await start('geckolib4.entity');
	const { images, text } = await rig.tool('bb_draw', { label: 'sign', legend, planes: [{ name: 'sign', rows: F, at: [0, 6, 0], form: 'cross' }] });
	expect(images).toHaveLength(2);
	expect(text).toMatch(/2 parts drawn/);
});

test.each(['geckolib4.entity', 'vanilla_entity.1_20_1', 'vanilla_entity.1_21_1', 'java_block.1_20_1', 'java_block.1_21_1'])('%s: read back as the game does, the files show the drawings', async (target) => {
	await start(target);
	const entity = !target.startsWith('java'), bone = entity ? 'body' : undefined;
	await rig.tool('bb_build', { label: 'body', ...(entity ? { bones: [{ name: 'body', pivot: [0, 6, 0] }] } : {}), cubes: [{ name: 'body', bone, from: entity ? [-4, 2, -4] : [4, 2, 4], size: [8, 8, 8] }] });
	await rig.tool('bb_uv', { action: 'pack' });
	await rig.tool('bb_texture', { action: 'create', name: 'flat', color: '#604838' });
	await rig.tool('bb_draw', {
		label: 'all of it', legend, show: false, ...(entity ? {} : { texture: 'flat' }),
		planes: [
			{ name: 'left_wing', bone, rows: ['WWWWWWWWWW', '.WWWWWWWW.', '..W.WW.W..'], at: entity ? [-4, 9, 0] : [4, 9, 8], facing: 'up', hold: 'right', tilt: -22.5, mirror: true, joints: [{ at: 5, ...(entity ? { angle: 15 } : {}) }] },
			{ name: 'crest', bone, rows: F, on: { cube: 'body', side: 'top' }, form: 'cross' },
			{ name: 'tufts', bone, rows: ['W.W', 'WWW'], at: entity ? [0, 2, -3] : [8, 2, 5], hold: 'top', form: 'row', count: 3, step: [0, 0, 3] },
		],
		shells: [{ name: 'moss', over: 'body', north: ['WWWW.WWW', 'W..W..W.'], up: ['WW..WWWW'], hang: 1 }],
	});
	const { text } = await rig.tool('bb_export', { check_only: true, ...(target.startsWith('geckolib') ? { minecraft: '1.21.1' } : {}) });
	expect(text).toMatch(/equal to the model/);
	const { text: verdict } = await rig.tool('bb_review', { stage: 'texture' });
	expect(verdict).not.toMatch(/flat\.|geo\.zfight/);
});
