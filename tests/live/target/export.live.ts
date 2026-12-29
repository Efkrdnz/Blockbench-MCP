import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { decodePng } from '../../../packages/server/features/target/png.ts';
import { compareQuads, snapshotQuads } from '../../../packages/server/features/target/quads.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});
beforeEach(async () => {
	await rig.reset();
	rmSync(join(rig.folder, 'src'), { recursive: true, force: true });
});

const put = (path: string, text: string) => {
	mkdirSync(dirname(join(rig.folder, path)), { recursive: true });
	writeFileSync(join(rig.folder, path), text);
};
const text = (path: string) => readFileSync(join(rig.folder, path), 'utf8');
/** A minimal mod in the working folder. */
function mod(version: '1.20.1' | '1.21.1') {
	put('build.gradle', version === '1.20.1' ? "plugins { id 'net.minecraftforge.gradle' }" : "plugins { id 'net.neoforged.moddev' }");
	put('gradle.properties', `minecraft_version=${version}\nmod_id=frogs`);
	put('src/main/java/net/big/frogs/FrogsMod.java', 'package net.big.frogs;\n@Mod("frogs")\npublic class FrogsMod {}');
}
const snapshot = async () => (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;

/** Mirrored, inflated and turned cubes in turned bones, a flat plane, and with `faces` per-face UV with turned pictures. */
const awkward = (faces: boolean) =>
	rig.user('Build', (faces: boolean) => {
		const root = new Group({ name: 'root', origin: [0, 0, 0] }).init();
		const arm = new Group({ name: 'left arm', origin: [3, 10, 1], rotation: [20, 30, -40] }).addTo(root).init();
		const hand = new Group({ name: 'hand', origin: [5, 4, 2], rotation: [-15, 5, 60] }).addTo(arm).init();
		const cube = (data: object, parent: BB.Group) => new Cube({ box_uv: true, ...data }).addTo(parent).init();
		cube({ name: 'mirrored', from: [1, 2, -3], to: [4, 9, 2], uv_offset: [3, 5], mirror_uv: true }, arm);
		cube({ name: 'turned', from: [4, 1, 0], to: [6, 5, 3], uv_offset: [20, 8], rotation: [10, -20, 35], origin: [5, 4, 1] }, hand);
		cube({ name: 'grown', from: [-4, 1, 0], to: [-2, 5, 3], uv_offset: [20, 28], inflate: 0.25, mirror_uv: true, rotation: [0, 45, 0], origin: [-3, 0, 1] }, hand);
		cube({ name: 'plane', from: [0, 12, 0], to: [6, 12, 5], uv_offset: [0, 40] }, arm);
		if (faces) {
			const free = cube({ name: 'free', box_uv: false, from: [-6, 1, -6], to: [-1, 4, 3], rotation: [0, 0, 22.5], origin: [-6, 1, 0] }, hand);
			Object.values(free.faces).forEach((face, i) => {
				face.uv = [i * 7, 30, i * 7 + 5, 33 + i];
				face.rotation = [0, 90, 180, 270, 90, 270][i];
			});
			free.faces.north.uv = [9, 3, 2, 8];
			free.faces.up.uv = [9, 13, 2, 8];
		}
		const t = new Texture({ name: 'skin.png' });
		t.canvas.width = t.width = t.canvas.height = t.height = 64;
		t.internal = true;
		for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
			t.ctx.fillStyle = `rgba(${x * 4}, ${y * 4}, 90, ${x > 60 ? 0.5 : 1})`;
			t.ctx.fillRect(x, y, 1, 1);
		}
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.add(false);
		for (const c of Cube.all) for (const face of Object.values(c.faces)) face.texture = t.uuid;
		if (faces) Cube.all.find((c) => c.name === 'free')!.faces.east.texture = null;
	}, faces);

/** One clip with every kind of curve, x, y and z different everywhere. */
const animate = () =>
	rig.user('Animate', () => {
		const { Animation } = window as any;
		const clip = new Animation({ name: 'animation.frog.everything', length: 2, loop: 'loop' }).add(false);
		const add = (bone: string, channel: string, keys: [number, [number, number, number], object?][]) => {
			const animator = clip.getBoneAnimator(Group.all.find((g) => g.name === bone));
			for (const [tick, [x, y, z], more] of keys) animator.addKeyframe({ channel, time: tick / 20, interpolation: 'linear', data_points: [{ x, y, z }], ...more });
		};
		add('left arm', 'rotation', [[0, [0, 0, 0]], [7, [30, -12, 5], { easing: 'easeOutBack' }], [22, [-10, 4, 40], { easing: 'easeInOutElastic' }], [40, [0, 0, 0], { easing: 'easeOutBounce' }]]);
		add('left arm', 'position', [[0, [0, 0, 0], { interpolation: 'step' }], [11, [1, 2, -3], { interpolation: 'step' }], [40, [0, 0, 0]]]);
		add('left arm', 'scale', [[0, [1, 1, 1]], [13, [1.5, 0.8, 1.1]], [40, [1, 1, 1]]]);
		add('hand', 'rotation', [0, 9, 17, 29, 40].map((t, i) => [t, [i % 2 ? 25 : -5, i * 3, i % 3 ? -20 : 10], { interpolation: 'catmullrom' }]));
		add('hand', 'position', [[0, [0, 0, 0], { interpolation: 'bezier', bezier_right_time: [0.3, 0.3, 0.3], bezier_right_value: [2, 0, 1] }], [40, [3, 1, -2], { interpolation: 'bezier', bezier_left_time: [-0.5, -0.5, -0.5], bezier_left_value: [0, 2, 0] }]]);
		add('root', 'position', [[0, [0, 0, 0]], [20, [0, 1, 0], { data_points: [{ x: 0, y: 1, z: 0 }, { x: 0, y: 4, z: 0 }] }], [40, [0, 0, 0]]]);
		const once = new Animation({ name: 'animation.frog.once', length: 2, loop: 'once' }).add(false);
		const hand = once.getBoneAnimator(Group.all.find((g) => g.name === 'hand'));
		[0, 9, 17, 29, 40].forEach((t, i) => hand.addKeyframe({ channel: 'rotation', time: t / 20, interpolation: 'catmullrom', data_points: [{ x: i % 2 ? 25 : -5, y: i * 3, z: i % 3 ? -20 : 10 }] }));
		add('root', 'rotation', [[0, [0, 0, 0], { data_points: [{ x: 0, y: 'math.sin(query.anim_time * 180) * 10', z: 0 }] }]]);
	});

describe.each(['1.20.1', '1.21.1'] as const)('GeckoLib for %s', (version) => {
	test('everything formats disagree about comes back equal, and Blockbench reads it the same way', async () => {
		mod(version);
		await rig.tool('bb_project', { action: 'new', name: 'frog', target: 'geckolib4.entity', texture_size: [64, 64] });
		await awkward(true);
		await animate();
		const answer = await rig.tool('bb_export');
		expect(answer.text).toContain(`Read back for ${version} and equal to the model`);
		const assets = 'src/main/resources/assets/frogs';
		const model = await snapshot();

		// The pixels on the disk, half transparent ones included.
		const { files } = await rig.plugin('core.pixels', { textures: [model.textures[0].ref] });
		expect(Buffer.from(decodePng(readFileSync(join(rig.folder, assets, 'textures/entity/frog.png'))).rgba).equals(Buffer.from(files[0].data))).toBe(true);

		// Keys sit where they were set, not on Blockbench's 24 per second.
		const clip = JSON.parse(text(`${assets}/animations/entity/frog.animation.json`)).animations['animation.frog.everything'];
		expect(Object.keys(clip.bones['left arm'].rotation)).toContain('1.1');
		expect(clip.loop).toBe(true);
		expect(answer.text).toMatch(/one key per tick[^\n]*hand position \(bezier\)/);
		// Smooth keys stay few. Blockbench carries them over the seam of a loop, GeckoLib does not, so 1.21.1 gets a key before and after. 1.20.1 draws them wrong and gets lines.
		expect(answer.text).not.toMatch(/hand rotation \(catmullrom\)/);
		const turns = clip.bones.hand.rotation;
		if (version === '1.21.1') expect(Object.keys(turns).map(Number).sort((a, b) => a - b).map((t) => Math.round(t * 20) + 0)).toEqual([-11, 0, 9, 17, 29, 40, 49]);
		else expect(JSON.stringify(turns)).toContain('query.anim_time - ');
		const once = JSON.stringify(JSON.parse(text(`${assets}/animations/entity/frog.animation.json`)).animations['animation.frog.once'].bones.hand.rotation);
		expect(once.includes('lerp_mode')).toBe(version === '1.21.1');
		expect(answer.text).toMatch(/only the game can evaluate expressions: [^\n]*root/);

		// A second opinion that is not ours: Blockbench opens the exported model.
		const geo = text(`${assets}/geo/entity/frog.geo.json`);
		await rig.reset();
		await rig.bb.eval((content: string) => loadModelFile({ path: '/frog.geo.json', name: 'frog.geo.json', content }), geo);
		const again = await snapshot();
		const plain = (from: Snapshot) => snapshotQuads(from).map(({ texture: _texture, ...quad }) => quad);
		expect(compareQuads(plain(model), plain(again)).differences).toEqual([]);
	});
});

test('sounds and scripts keep their time', async () => {
	mod('1.20.1');
	await rig.open('creature');
	await rig.user('Sound', () => {
		const clip = (window as any).Animation.all[1] as any;
		const { EffectAnimator } = window as any;
		clip.animators.effects ??= new EffectAnimator(clip);
		clip.animators.effects.addKeyframe({ channel: 'sound', time: 8 / 20, data_points: [{ effect: 'frogs:bite' }] });
		clip.animators.effects.addKeyframe({ channel: 'timeline', time: 11 / 20, data_points: [{ script: 'hit' }] });
	});
	await rig.tool('bb_export');
	const clip = JSON.parse(text('src/main/resources/assets/frogs/animations/entity/creature.animation.json')).animations['animation.creature.bite'];
	expect(clip.sound_effects).toEqual({ '0.4': { effect: 'frogs:bite' } });
	expect(clip.timeline).toEqual({ '0.55': 'hit;' });
	expect(await rig.bb.eval(() => (window as any).Animation.all.map((a: any) => a.snapping))).toEqual([24, 24]);
});

describe.each(['1.20.1', '1.21.1'] as const)('vanilla entity for %s', (version) => {
	test('model and animations come back equal', async () => {
		mod(version);
		await rig.tool('bb_project', { action: 'new', name: 'frog', target: `vanilla_entity.${version.replaceAll('.', '_')}`, texture_size: [64, 64] });
		await awkward(false);
		await animate();
		const answer = await rig.tool('bb_export');
		expect(answer.text).toContain(`Read back for ${version} and equal to the model`);
		expect(answer.text).toMatch(/root rotation \(expressions\)/);
		const source = text('src/main/java/net/big/frogs/client/model/FrogModel.java');
		expect(source).toContain(version === '1.20.1' ? 'new ResourceLocation("frogs", "frog")' : 'ResourceLocation.fromNamespaceAndPath("frogs", "frog")');
		expect(text('src/main/java/net/big/frogs/client/model/FrogAnimations.java')).toContain('AnimationDefinition EVERYTHING = AnimationDefinition.Builder.withLength(2.0F).looping()');
	});
});

describe.each([['block', '1.20.1'], ['item', '1.21.1']] as const)('%s model for %s', (kind, version) => {
	test('comes back equal', async () => {
		mod(version);
		await rig.open(kind);
		const answer = await rig.tool('bb_export', { kind });
		expect(answer.text).toContain('equal to the model');
		const json = JSON.parse(text(`src/main/resources/assets/frogs/models/${kind}/${kind}.json`));
		expect(Object.values(json.textures)).toEqual([`frogs:${kind}/${kind}`, `frogs:${kind}/${kind}`]);
		// What Blockbench would ask in a window, or write for the newest version, must not appear.
		expect(json.format_version).toBe('1.9.0');
	});
});

test('a block that turns: cullface in the file, four directions, code, and the project stays untouched', async () => {
	mod('1.20.1');
	await rig.open('block');
	const before = await snapshot();
	const answer = await rig.tool('bb_export', { name: 'lamp', facing: true });
	const assets = 'src/main/resources/assets/frogs';
	const { elements } = JSON.parse(text(`${assets}/models/block/lamp.json`));
	for (const { from, to, rotation, faces } of elements) {
		if (!rotation && faces.down) expect(faces.down.cullface).toBe(from[1] === 0 && Math.min(...from) >= 0 && Math.max(...to) <= 16 ? 'down' : undefined);
	}
	expect(answer.text).toMatch(/cullface set on \d+ faces/);
	expect(JSON.parse(text(`${assets}/blockstates/lamp.json`)).variants['facing=west']).toEqual({ model: 'frogs:block/lamp', y: 270 });
	expect(answer.text).toMatch(/noOcclusion[^]*HORIZONTAL_FACING[^]*Block\.box/);
	expect((await snapshot()).cubes).toEqual(before.cubes);
});

test('a size that is whole but for rounding noise is exported whole, one inside out is explained and the fix works', async () => {
	mod('1.20.1');
	await rig.open('creature');
	const size = (wide: number) => rig.user('Resize', (wide: number) => {
		const cube = Cube.all.find((c) => c.box_uv && c.size()[0] >= 2)!;
		cube.to[0] = cube.from[0] + wide;
		Canvas.updateView({ elements: [cube], element_aspects: { geometry: true, uv: true } });
	}, wide);
	await size(3 - 1e-9);
	expect(await rig.bb.eval(() => Cube.all.some((c) => c.size()[0] % 1 > 0.999))).toBe(true);
	expect((await rig.tool('bb_export', { check_only: true })).text).toContain('equal to the model');
	await size(-3);
	const { error } = (await rig.attempt('bb_export', { check_only: true })).envelope;
	const change = JSON.parse(/bb_edit change (\[.*?\}\])/.exec(error!.message)![1]);
	await rig.tool('bb_edit', { label: 'Turn it right way round', exact: true, change });
	expect((await rig.tool('bb_export', { check_only: true })).text).toContain('equal to the model');
});

test('several textures, a film strip and turned faces in a block model', async () => {
	mod('1.20.1');
	await rig.open('block');
	await rig.user('Second texture', () => {
		const t = new Texture({ name: 'Glow Ring.png' });
		t.canvas.width = t.width = 64;
		t.canvas.height = t.height = 256;
		t.internal = true;
		t.ctx.fillStyle = '#ffcc44';
		t.ctx.fillRect(0, 0, 64, 256);
		t.source = t.canvas.toDataURL('image/png', 1);
		t.img.update_from_canvas = true;
		t.img.src = t.source;
		t.frame_time = 3;
		t.add(false);
		const [foot, cage] = Cube.all;
		for (const face of Object.values(cage.faces)) face.texture = t.uuid;
		foot.faces.north.rotation = 90;
		foot.faces.up.rotation = 180;
		foot.faces.west.uv = [...foot.faces.west.uv].reverse() as BB.V4;
	});
	const answer = await rig.tool('bb_export', { name: 'lamp' });
	expect(answer.text).toContain('equal to the model');
	const assets = 'src/main/resources/assets/frogs/textures/block';
	expect(JSON.parse(text(`${assets}/lamp_glow_ring.png.mcmeta`))).toEqual({ animation: { frametime: 3 } });
	expect(readFileSync(join(rig.folder, assets, 'lamp_block.png')).length).toBeGreaterThan(50);
});

test('play order and blending of an animated texture reach the .mcmeta', async () => {
	mod('1.20.1');
	await rig.open('block');
	await rig.tool('bb_texture', { action: 'animate', frames: 3, frametime: 4, order: '1:20 2 3 2', interpolate: true });
	expect((await rig.tool('bb_export')).text).toContain('block.png.mcmeta · 3 frames');
	expect(JSON.parse(text('src/main/resources/assets/frogs/textures/block/block.png.mcmeta'))).toEqual({ animation: { frametime: 4, interpolate: true, frames: [{ index: 0, time: 20 }, 1, 2, 1] } });
});

/** The colour most pixels of the first texture have. */
const mostUsed = async () => (await rig.tool('bb_texture', { action: 'view' })).text.match(/colours: (\S+)/)![1];

test('a glow mask made with bb_texture lies where GeckoLib looks for it', async () => {
	mod('1.21.1');
	await rig.open('creature');
	await rig.tool('bb_texture', { action: 'glow', colors: [await mostUsed()] });
	const answer = await rig.tool('bb_export');
	expect(answer.text).toContain('new AutoGlowingGeoLayer<>(this)');
	expect(answer.text).not.toMatch(/left out: |another colour/);
	const [base, mask] = ['creature', 'creature_glowmask'].map((name) => decodePng(readFileSync(join(rig.folder, `src/main/resources/assets/frogs/textures/entity/${name}.png`))));
	expect([mask.width, mask.height]).toEqual([base.width, base.height]);
	const lit = [...mask.rgba.keys()].filter((i) => i % 4 === 3 && mask.rgba[i]);
	expect(lit.length).toBeGreaterThan(10);
	expect(lit.every((i) => mask.rgba[i - 3] === base.rgba[i - 3])).toBe(true);
});

test('a glowing block: Blockbench opens the exported model and finds the bright faces on top', async () => {
	mod('1.20.1');
	await rig.open('block');
	const before = (await snapshot()).cubes.length;
	await rig.tool('bb_texture', { action: 'glow', colors: [await mostUsed()] });
	const answer = await rig.tool('bb_export', { particle: 'minecraft:block/spruce_planks' });
	expect(answer.text).toContain('equal to the model');
	const json = text('src/main/resources/assets/frogs/models/block/block.json');
	expect(JSON.parse(json).textures.particle).toBe('minecraft:block/spruce_planks');
	await rig.reset();
	await rig.bb.eval((content: string) => loadModelFile({ path: '/block.json', name: 'block.json', content }), json);
	expect((await snapshot()).cubes.length).toBeGreaterThan(before);
});

test('a free angle set by the user is caught, not rounded away', async () => {
	mod('1.20.1');
	await rig.open('block');
	await rig.user('Turn', () => void (Cube.all[4].rotation = [0, 0, 31]));
	const refused = await rig.attempt('bb_export');
	expect(refused.envelope.error).toMatchObject({ code: 'TARGET_LIMIT' });
	expect(refused.text).toMatch(/brace~\w+: have an angle other than/);
	expect((await rig.tool('bb_target')).text).toContain('Does not fit yet');
});

test('switching the target sets the version Blockbench works with', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'thing', format: 'java_block' });
	const before = await rig.bb.eval(() => (Project as any).java_block_version);
	expect(before).not.toBe('1.9.0');
	expect((await rig.attempt('bb_target')).text).toContain('no target yet');
	await rig.tool('bb_target', { set: 'java_block.1_21_1' });
	expect(await rig.bb.eval(() => (Project as any).java_block_version)).toBe('1.9.0');
	expect((await rig.attempt('bb_target', { set: 'geckolib4.item' })).envelope.error!.next).toContain('bb_project new');
});

test('files changed by hand are kept, and the user\'s edits between two calls are built on', async () => {
	mod('1.21.1');
	await rig.open('creature');
	await rig.tool('bb_export');
	const geo = 'src/main/resources/assets/frogs/geo/entity/creature.geo.json';
	const first = text(geo);

	// The user changes the model: the next export takes it, says so, and replaces its own file without asking.
	await rig.user('Wider', () => void (Cube.all[0].from = [Cube.all[0].from[0] - 1, ...Cube.all[0].from.slice(1)] as BB.V3));
	const second = await rig.tool('bb_export');
	expect(second.text).toMatch(/THE USER EDITED/);
	expect(text(geo)).not.toBe(first);

	// The user changes the file: it stays.
	put(geo, `${text(geo)}\n`);
	const mine = text(geo);
	await rig.user('Back', () => void (Cube.all[0].from = [Cube.all[0].from[0] + 1, ...Cube.all[0].from.slice(1)] as BB.V3));
	const refused = await rig.attempt('bb_export');
	expect(refused.envelope.error!.code).toBe('CONFLICT');
	expect(refused.envelope.error!.message).toContain('creature.geo.json');
	expect(text(geo)).toBe(mine);
	await rig.tool('bb_export', { overwrite: true });
	expect(text(geo)).toBe(first);
});
