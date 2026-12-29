import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { decodePng } from '../../../packages/server/features/target/png.ts';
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
beforeEach(async () => {
	await rig.reset();
	rmSync(join(rig.folder, 'src'), { recursive: true, force: true });
});

const snapshot = async () => (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
const without = ({ rev: _rev, epoch: _epoch, meta: _meta, project: { saved: _saved, ...project }, ...rest }: Snapshot) => ({ ...rest, project });
const put = (path: string, text: string) => {
	mkdirSync(dirname(join(rig.folder, path)), { recursive: true });
	writeFileSync(join(rig.folder, path), text);
};
const read = (path: string) => readFileSync(join(rig.folder, path));
function mod(version: '1.20.1' | '1.21.1') {
	put('build.gradle', version === '1.20.1' ? "plugins { id 'net.minecraftforge.gradle' }" : "plugins { id 'net.neoforged.moddev' }");
	put('gradle.properties', `minecraft_version=${version}\nmod_id=frogs`);
	put('src/main/java/net/big/frogs/FrogsMod.java', 'package net.big.frogs;\n@Mod("frogs")\npublic class FrogsMod {}');
}
async function blade(target: string) {
	await rig.tool('bb_project', { action: 'new', name: 'saber', target });
	await rig.tool('bb_build', { label: 'blade', cubes: [0, 1, 2, 3].map((i) => ({ name: `blade_${i}`, from: [8 - i * 2, i * 7, 7], size: [8, 7, 2] })) });
	await rig.tool('bb_uv', { action: 'pack' });
	await rig.tool('bb_look', { show: 'silhouette', views: ['front', 'left'] });
	await rig.tool('bb_texture', { action: 'create', color: '#30104a' });
}
const zap = (extra = {}) => ({ label: 'lightning', effects: [{ name: 'zap', kind: 'electric', around: ['blade_*'], colors: ['#5b1fa8', '#b45cff', '#fbf0ff'], ...extra }] });

/** Bright pixels that Blockbench's own renderer shows from one side, frame by frame, as x, y in the model. Independent of all our maths. */
const seen = (side: 'north' | 'west') =>
	rig.bb.eval((side: string) => {
		const { renderer } = (window as any).Screencam.NoAAPreview, size = 64, zoom = 6;
		renderer.setPixelRatio(1);
		renderer.setSize(size * zoom, size * zoom, false);
		const camera = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0.1, 200), middle = new THREE.Vector3(8, 14, 8).add((Canvas as any).scene.position);
		camera.position.copy(middle).add(new THREE.Vector3(side === 'west' ? -80 : 0, 0, side === 'north' ? -80 : 0));
		camera.lookAt(middle);
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = size * zoom;
		const ctx = canvas.getContext('2d')!;
		const own = Texture.all.find((t: any) => t.name.startsWith('zap')) as any;
		return Array.from({ length: own.frameCount }, (_, frame) => {
			own.currentFrame = frame;
			(window as any).TextureAnimator.update([own]);
			(Canvas as any).withoutGizmos(() => {
				renderer.render((Canvas as any).scene, camera);
				ctx.clearRect(0, 0, size * zoom, size * zoom);
				ctx.drawImage(renderer.domElement, 0, 0);
			});
			const out: string[] = [], { data } = ctx.getImageData(0, 0, size * zoom, size * zoom);
			for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
				const i = ((y * zoom + zoom / 2) * size * zoom + x * zoom + zoom / 2) * 4;
				// Core and bright side of the bolt, also on the side that Blockbench draws darker. The blade is far darker.
				if (data[i] > 80 && data[i + 2] > 130) out.push(`${x},${y}`);
			}
			return out;
		});
	}, side) as Promise<string[][]>;

test('a blade under lightning: Blockbench itself shows it from the front and from the edge, different in every frame', async () => {
	await blade('java_block.1_20_1');
	const answer = await rig.tool('bb_effect', zap());
	expect(answer.images).toHaveLength(1);
	const front = await seen('north'), edge = await seen('west');
	expect(front).toHaveLength(8);
	for (const frame of front) expect(frame.length).toBeGreaterThan(20);
	expect(new Set(front.map((frame) => frame.join(' '))).size).toBe(8);
	expect(edge.filter((frame) => frame.length > 4).length).toBeGreaterThanOrEqual(6);
	// From the edge the blade covers the two columns in the middle.
	expect(edge.flat().some((spot) => [31, 32].includes(Number(spot.split(',')[0])))).toBe(false);
});

test('one undo takes all of it back, one redo brings it back', async () => {
	await blade('java_block.1_21_1');
	const before = without(await snapshot());
	await rig.tool('bb_effect', zap());
	const after = without(await snapshot());
	expect(after.textures.find(({ name }) => name === 'zap.png')).toMatchObject({ frameTime: 2 });
	await rig.tool('bb_undo', {});
	expect(without(await snapshot())).toEqual(before);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(without(await snapshot())).toEqual(after);
});
test('drawn again: the old planes and pictures are gone, the user\'s texture is untouched', async () => {
	await blade('java_block.1_20_1');
	await rig.tool('bb_effect', zap({ strength: 'wild', density: 2 }));
	const before = await snapshot();
	expect((await rig.attempt('bb_effect', zap())).text).toMatch(/already is zap_1/);
	await rig.tool('bb_effect', { ...zap({ kind: 'aura', colors: undefined }), replace: true });
	const after = await snapshot();
	expect(after.textures).toHaveLength(2);
	expect(after.textures[0].hash).toBe(before.textures[0].hash);
	expect(after.cubes.filter(({ uuid }) => before.cubes.some((c) => c.uuid === uuid)).map(({ name }) => name)).toEqual(['blade_0', 'blade_1', 'blade_2', 'blade_3']);
});

test.each([['1.20.1', 'forge_data'], ['1.21.1', 'neoforge_data']] as const)('%s item: moving texture, full light on the effect alone, holes stay open', async (version, key) => {
	mod(version);
	await blade(`java_block.${version.replaceAll('.', '_')}`);
	await rig.tool('bb_effect', zap());
	const answer = await rig.tool('bb_export', { kind: 'item' });
	expect(answer.text).toContain('equal to the model');
	const assets = 'src/main/resources/assets/frogs', json = JSON.parse(String(read(`${assets}/models/item/saber.json`)));
	const id = Object.entries(json.textures).find(([, link]) => link === 'frogs:item/saber_zap')![0];
	for (const element of json.elements) {
		const effect = Object.values<any>(element.faces).every(({ texture }) => texture === `#${id}`);
		expect(element[key]?.block_light).toBe(effect ? 15 : undefined);
	}
	expect(json.elements.filter((e: any) => e[key]).length).toBeGreaterThanOrEqual(4);
	expect(json.render_type).toBe('minecraft:cutout');
	expect(JSON.parse(String(read(`${assets}/textures/item/saber_zap.png.mcmeta`)))).toEqual({ animation: { frametime: 2 } });
	const { width, height } = decodePng(read(`${assets}/textures/item/saber_zap.png`));
	expect(height).toBe(width * 8);
});

test('Fabric: it moves, and the answer does not promise light', async () => {
	put('fabric.mod.json', '{"id":"frogs"}');
	put('src/main/resources/fabric.mod.json', '{"schemaVersion":1,"id":"frogs"}');
	put('build.gradle', "plugins { id 'fabric-loom' }");
	put('gradle.properties', 'minecraft_version=1.21.1\nmod_id=frogs');
	await blade('java_block.1_21_1');
	await rig.tool('bb_effect', zap());
	const answer = await rig.tool('bb_export', { kind: 'item' });
	expect(answer.text).toContain('it does not shine');
	expect(String(read('src/main/resources/assets/frogs/models/item/saber.json'))).not.toMatch(/forge_data|render_type/);
	expect(existsSync(join(rig.folder, 'src/main/resources/assets/frogs/textures/item/saber_zap.png.mcmeta'))).toBe(true);
	rmSync(join(rig.folder, 'fabric.mod.json'));
});

test('a blade that ends at the border of the format: the answer says what is cut off', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'long', target: 'java_block.1_20_1' });
	await rig.tool('bb_build', { label: 'blade', cubes: [{ name: 'blade', from: [6, 2, 7], size: [4, 30, 2] }] });
	expect((await rig.tool('bb_effect', { ...zap({ around: ['blade'], reach: 5 }), show: false })).text).toMatch(/up to \d+ px of it are cut off/);
});

test('a GeckoLib creature: frames on its texture, a mask of the same size, nothing on the body changes', async () => {
	mod('1.20.1');
	await rig.open('creature');
	const before = await snapshot(), old = before.textures[0];
	await rig.tool('bb_effect', { label: 'arcs', effects: [{ name: 'arcs', kind: 'electric', around: [before.bones[0].name] }, { name: 'glowing', kind: 'aura', around: [before.bones[0].name] }] });
	const after = await snapshot(), main = after.textures.find(({ ref }) => ref === old.ref)!, mask = after.textures.find(({ name }) => /_glowmask/.test(name))!;
	expect([mask.width, mask.height]).toEqual([main.width, main.height]);
	expect(main.height / main.width / (main.uvHeight / main.uvWidth)).toBe(8);
	const pixels = await rig.bb.eval((uuid: string) => { const t = Texture.all.find((t) => t.uuid === uuid)!; return [...t.ctx.getImageData(0, 0, t.canvas.width, t.canvas.height).data]; }, main.uuid);
	// The old picture in every frame.
	const was = await rig.bb.eval(() => { const file = (window as any).Codecs.project.compile({ raw: true }); return file.textures.length; });
	expect(was).toBe(2);
	const size = main.width * (main.height / 8) * 4, own = before.cubes.filter((c) => c.faces.north.enabled)[0].faces.north.uv, fine = main.width / main.uvWidth;
	for (let frame = 1; frame < 8; frame++) for (let y = own[1] * fine; y < own[3] * fine; y++) {
		const at = (Math.floor(y) * main.width + Math.min(own[0], own[2]) * fine) * 4, end = at + Math.abs(own[2] - own[0]) * fine * 4;
		expect(pixels.slice(frame * size + at, frame * size + end)).toEqual(pixels.slice(at, end));
	}
	await rig.tool('bb_effect', { label: 'arcs again', replace: true, effects: [{ name: 'arcs', kind: 'electric', around: [before.bones[0].name], strength: 'wild' }] });
	const answer = await rig.tool('bb_export', { name: 'frog' });
	expect(answer.text).toContain('AutoGlowingGeoLayer');
	expect(JSON.parse(String(read('src/main/resources/assets/frogs/textures/entity/frog.png.mcmeta'))).animation).toMatchObject({ frametime: 2 });
	expect(existsSync(join(rig.folder, 'src/main/resources/assets/frogs/textures/entity/frog_glowmask.png.mcmeta'))).toBe(false);
	for (let i = 0; i < 2; i++) await rig.tool('bb_undo', {});
	expect((await snapshot()).textures.map(({ hash }) => hash)).toEqual(before.textures.map(({ hash }) => hash));
});

test('an entity of the game itself: pictures for a layer, and no trace of them on the body', async () => {
	mod('1.21.1');
	await blade('vanilla_entity.1_21_1');
	await rig.tool('bb_effect', zap({ frames: 6 }));
	const names = (await snapshot()).textures.map(({ name }) => name);
	expect(names).toHaveLength(7);
	const answer = await rig.tool('bb_export');
	expect(answer.text).toContain('SaberEffectLayer');
	const at = 'src/main/resources/assets/frogs/textures/entity', body = decodePng(read(`${at}/saber.png`)), frames = [1, 2, 3, 4, 5, 6].map((i) => decodePng(read(`${at}/saber_fx_${i}.png`)));
	for (const { rgba } of frames) {
		expect(rgba.some((v, i) => i % 4 === 3 && v)).toBe(true);
		for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) expect(body.rgba[i]).toBe(0);
	}
	expect(String(read('src/main/java/net/big/frogs/client/model/SaberEffectLayer.java'))).toContain('new RenderType[6]');
});

test('a slash as particle sprites, and a GIF', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'slash', target: 'java_block.1_20_1' });
	const answer = await rig.tool('bb_effect', { label: 'slash', effects: [{ name: 'moon_cut', kind: 'slash', at: [8, 8, 8], size: [32, 32], frames: 7 }], sprites: { folder: 'src/main/resources/assets/frogs', mod: 'frogs' }, gif: { path: 'src/cut.gif', view: 'front' } });
	expect(answer.text).toContain('particles/moon_cut.json');
	const { textures } = JSON.parse(String(read('src/main/resources/assets/frogs/particles/moon_cut.json')));
	expect(textures).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => `frogs:moon_cut_${i}`));
	const sizes = textures.map((_t: string, i: number) => decodePng(read(`src/main/resources/assets/frogs/textures/particle/moon_cut_${i}.png`)));
	expect(new Set(sizes.map(({ width, height }: { width: number; height: number }) => `${width}x${height}`)).size).toBe(1);
	expect(String(read('src/cut.gif').subarray(0, 6))).toBe('GIF89a');
});
