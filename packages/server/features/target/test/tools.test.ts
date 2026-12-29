import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { apply, makeRef, rotation, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { cube, fixture, model } from '@bbmcp/contract/fixtures';
import { FakeBridge } from '@bbmcp/server/testing';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Runner } from '../../../core/runner.ts';
import feature from '../index.ts';
import { explain, fitDisplay, framing, holdOf, SIDES } from '../displayFit.ts';
import { inspectMod } from '../mod.ts';
import { className, constantName, resourceName, variableName } from '../names.ts';
import { decodePng } from '../png.ts';
import { fileAccess } from '../../../core/files.ts';
import { awkward } from './models.ts';

let root: string;
beforeEach(() => void (root = realpathSync(mkdtempSync(join(tmpdir(), 'bbmcp-mod-')))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, text = '') => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const forge = (folder = '.') => {
	put(join(folder, 'build.gradle'), "plugins { id 'net.minecraftforge.gradle' }\nminecraft { mappings channel: 'official' }\ndependencies { minecraft \"net.minecraftforge:forge:${minecraft_version}-${forge_version}\" }");
	put(join(folder, 'gradle.properties'), 'minecraft_version=1.20.1\nforge_version=47.2.0\nmod_id = frogs\n');
	put(join(folder, 'src/main/resources/META-INF/mods.toml'), 'modLoader="javafml"\n[[mods]]\nmodId="${mod_id}" #mandatory\nversion="1"\n[[dependencies.frogs]]\nmodId="forge"');
	put(join(folder, 'src/main/java/net/big/frogs/FrogsMod.java'), 'package net.big.frogs;\n\nimport net.minecraftforge.fml.common.Mod;\n\n@Mod(FrogsMod.ID)\npublic class FrogsMod {}');
	put(join(folder, 'src/main/java/net/big/frogs/a/Other.java'), 'package net.big.frogs.a;\nclass Other {}');
};
const neoforge = () => {
	put('build.gradle', "plugins { id 'net.neoforged.moddev' version '1.0.0' }");
	put('gradle.properties', 'neo_version=21.1.77\nmod_id=frogs\nmod_group_id=net.big');
	put('src/main/templates/META-INF/neoforge.mods.toml', 'modId="${mod_id}"');
	put('src/main/java/net/big/FrogsMod.java', 'package net.big;\n@Mod("frogs")\npublic class FrogsMod {}');
};
const fabric = (more = '') => {
	put('build.gradle', `plugins { id 'fabric-loom' version '1.7' }\ndependencies { mappings "net.fabricmc:yarn:\${project.yarn_mappings}:v2" }${more}`);
	put('gradle.properties', 'minecraft_version=1.21.1');
	put('src/main/resources/fabric.mod.json', '{ "schemaVersion": 1, "id": "frogs", "entrypoints": { "main": ["net.big.frogs.Frogs"], "client": ["net.big.frogs.client.FrogsClient"] } }');
	put('src/client/java/net/big/frogs/client/FrogsClient.java', 'package net.big.frogs.client;');
};

describe('what kind of mod is it', () => {
	const inspect = () => inspectMod(fileAccess([root]), root);
	test('Forge 1.20.1', async () => {
		forge();
		expect(await inspect()).toMatchObject({ loader: 'forge', minecraft: '1.20.1', modId: 'frogs', package: 'net.big.frogs', mappings: 'mojmap', java: 'src/main/java' });
	});
	test('NeoForge 1.21.1, version only in the NeoForge number', async () => {
		neoforge();
		expect(await inspect()).toMatchObject({ loader: 'neoforge', minecraft: '1.21.1', modId: 'frogs', package: 'net.big' });
	});
	test('Fabric with Yarn names and separate client sources', async () => {
		fabric();
		expect(await inspect()).toMatchObject({ loader: 'fabric', minecraft: '1.21.1', modId: 'frogs', package: 'net.big.frogs', mappings: 'yarn', java: 'src/client/java' });
		fabric('\nloom.officialMojangMappings()');
		expect((await inspect())!.mappings).toBe('mojmap');
	});
	test('MCreator writes the version into build.gradle', async () => {
		put('build.gradle', "dependencies { minecraft 'net.minecraftforge:forge:1.20.1-47.3.0' }");
		put('src/main/resources/META-INF/mods.toml', 'modId="frogs"');
		put('src/main/java/net/mcreator/frogs/FrogsMod.java', 'package net.mcreator.frogs;\n@Mod("frogs")\npublic class FrogsMod {}');
		expect(await inspect()).toMatchObject({ loader: 'forge', minecraft: '1.20.1', modId: 'frogs', package: 'net.mcreator.frogs' });
	});
	test('a folder without a mod', async () => expect(await inspect()).toBeNull());
});

function session(model: Snapshot, more: Record<string, (params: any) => unknown> = {}) {
	const bridge = new FakeBridge(model, {
		'core.meta': ({ patch }) => void (bridge.snapshot = { ...bridge.snapshot, rev: bridge.snapshot.rev + 1, meta: { ...bridge.snapshot.meta, ...patch } }),
		'target.settings': () => ({ changed: [] }),
		'target.display': () => ({ display: {} }),
		...more,
	});
	const runner = new Runner([feature], bridge, { roots: [root], script: false });
	return { bridge, run: (name: string, args: object = {}) => runner.run(name, args as never) };
}
const block = (kind: 'java_block.1_20_1' | 'java_block.1_21_1' = 'java_block.1_20_1') => {
	const model = fixture('block');
	model.project.name = 'Magma Lantern';
	model.meta.target = kind;
	const scale = 16 / model.project.uvWidth;
	const compiled = {
		textures: [{ id: '0', ref: model.textures[0].ref, particle: false }],
		model: {
			credit: 'Made with Blockbench',
			textures: { 0: 'block' },
			elements: model.cubes.map((cube) => ({
				from: [...cube.from], to: [...cube.to],
				...(cube.rotation[2] ? { rotation: { angle: cube.rotation[2], axis: 'z', origin: cube.origin } } : {}),
				faces: Object.fromEntries(Object.entries(cube.faces).map(([side, face]) => [side, { uv: face.uv.map((v) => v * scale), texture: '#0' }])),
			})),
		},
	};
	return { model, compiled, ...session(model, { 'target.compile': () => compiled }) };
};
const ASSETS = 'src/main/resources/assets/frogs';

describe('bb_export into a mod', () => {
	test('a block: files where the game looks for them, links that match', async () => {
		forge();
		const { run } = block();
		const answer = await run('bb_export', { companions: true });
		expect(answer.error).toBeUndefined();
		const json = JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`));
		expect(json.parent).toBe('minecraft:block/block');
		expect(json.textures).toEqual({ 0: 'frogs:block/magma_lantern', particle: 'frogs:block/magma_lantern' });
		expect(read(`${ASSETS}/textures/block/magma_lantern.png`).length).toBeGreaterThan(100);
		expect(JSON.parse(read(`${ASSETS}/blockstates/magma_lantern.json`)).variants[''].model).toBe('frogs:block/magma_lantern');
		expect(JSON.parse(read(`${ASSETS}/models/item/magma_lantern.json`)).parent).toBe('frogs:block/magma_lantern');
		expect(answer.text).toContain('equal to the model');
	});

	test('faces on the border get their cullface, one set by hand stays, an item gets none', async () => {
		forge();
		const { run, compiled, model } = block();
		const [foot] = compiled.model.elements as any[];
		// Down lies on the border, up inside the block.
		expect([foot.from[1], foot.to[1] < 16]).toEqual([0, true]);
		foot.faces.north.cullface = 'up';
		const faces = () => JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`)).elements[0].faces;
		const answer = await run('bb_export');
		expect(faces().down.cullface).toBe('down');
		expect(faces().up.cullface).toBeUndefined();
		expect(faces().north.cullface).toBe('up');
		const count = JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`)).elements.flatMap((e: any) => Object.values(e.faces)).filter((f: any) => f.cullface).length - 1;
		expect(answer.text).toContain(`cullface set on ${count} faces`);
		expect(foot.faces.down.cullface).toBeUndefined();
		delete foot.faces.north.cullface;
		// Half of it hangs over the edge: the neighbour covers only the rest.
		model.cubes[0].from[0] = foot.from[0] = -3;
		await run('bb_export');
		expect(faces().down.cullface).toBeUndefined();
		await run('bb_export', { kind: 'item' });
		expect(read(`${ASSETS}/models/item/magma_lantern.json`)).not.toContain('cullface');
	});

	test('facing: four directions, our own blockstate is renewed, a foreign one stays and the answer has the variants', async () => {
		forge();
		const { run } = block();
		const state = () => JSON.parse(read(`${ASSETS}/blockstates/magma_lantern.json`)).variants;
		const first = await run('bb_export', { companions: true });
		expect(first.text).toMatch(/looks clearly different from the front.*facing: true/);
		expect(first.text).toMatch(/noOcclusion[^]*VoxelShape SHAPE[^]*getShape\(/);
		expect(first.text).not.toContain('FACING');
		const second = await run('bb_export', { facing: true });
		expect(state()).toEqual({ 'facing=north': { model: 'frogs:block/magma_lantern' }, 'facing=east': { model: 'frogs:block/magma_lantern', y: 90 }, 'facing=south': { model: 'frogs:block/magma_lantern', y: 180 }, 'facing=west': { model: 'frogs:block/magma_lantern', y: 270 } });
		expect(second.text).toContain('FACING, context.getHorizontalDirection().getOpposite()');
		expect(second.text).not.toContain('looks clearly different');
		// Remembered, and the code is not said twice.
		const third = await run('bb_export');
		expect(third.text).toContain('In the mod: the same lines as before.');
		expect(third.text).not.toContain('getOpposite');
		await run('bb_export', { facing: false });
		expect(Object.keys(state())).toEqual(['']);
		await run('bb_export', { facing: true });
		put(`${ASSETS}/blockstates/magma_lantern.json`, '{"variants":{"mine":{}}}');
		expect((await run('bb_export', { companions: true })).text).toMatch(/not ours.*"facing=west":\{"model":"frogs:block\/magma_lantern","y":270\}/);
		expect(state()).toEqual({ mine: {} });
		expect((await run('bb_export', { facing: false })).text).not.toMatch(/looks clearly different|FACING/);
		expect((await run('bb_export', { facing: true, kind: 'item' })).error!.message).toContain('for blocks');
	});

	test('files that were changed by hand are safe, untouched ones are renewed, starters are never replaced', async () => {
		forge();
		const { run, compiled, model } = block();
		const file = `${ASSETS}/models/block/magma_lantern.json`;
		await run('bb_export', { companions: true });
		put(`${ASSETS}/blockstates/magma_lantern.json`, '{"mine":true}');
		// Same model again: fine. Changed model: our own file may go.
		expect((await run('bb_export', { companions: true })).text).toContain('unchanged');
		model.cubes[0].from[1] = -1;
		(compiled.model.elements[0].from as number[])[1] = -1;
		const again = await run('bb_export', { companions: true });
		expect(again.error).toBeUndefined();
		expect(JSON.parse(read(file)).elements[0].from[1]).toBe(-1);
		expect(read(`${ASSETS}/blockstates/magma_lantern.json`)).toBe('{"mine":true}');

		put(file, `${read(file)} `);
		const texture = read(`${ASSETS}/textures/block/magma_lantern.png`);
		const stopped = await run('bb_export');
		expect(stopped.error).toMatchObject({ code: 'CONFLICT' });
		expect(read(`${ASSETS}/textures/block/magma_lantern.png`)).toBe(texture);
		expect((await run('bb_export', { overwrite: true })).error).toBeUndefined();
	});

	test('an export that shows something else is not written', async () => {
		forge();
		const { run, compiled } = block();
		(compiled.model.elements[2].to as number[])[0] += 1;
		const answer = await run('bb_export');
		expect(answer.error).toMatchObject({ code: 'TARGET_LIMIT' });
		expect(answer.error!.message).toMatch(/roof~/);
		expect(() => read(`${ASSETS}/models/block/magma_lantern.json`)).toThrow();
		expect((await run('bb_export', { allow_differences: true })).text).toContain('DIFFERENT IN THE GAME');
	});

	test('what the game cannot load is stopped before the export', async () => {
		forge();
		const { run, model } = block();
		model.cubes[4].rotation = [0, 0, 30];
		model.cubes[0].to[1] = 40;
		model.cubes[1].faces.up.texture = null;
		const { error } = await run('bb_export');
		expect(error!.message).toMatch(/brace~\w+: have an angle other than/);
		expect(error!.message).toMatch(/foot~\w+: reach outside/);
		expect(error!.message).toMatch(/cage~\w+: have faces without a texture/);
	});

	test('target and mod of different versions', async () => {
		neoforge();
		const { run } = block('java_block.1_20_1');
		expect((await run('bb_export')).error!.next).toContain('java_block.1_21_1');
		expect((await run('bb_target', { set: 'java_block.1_21_1' })).error).toBeUndefined();
		expect((await run('bb_export')).error).toBeUndefined();
	});

	test('a mod for another version of the game is not served silently', async () => {
		forge();
		put('gradle.properties', 'minecraft_version=1.19.2\nmod_id=frogs');
		const { run } = block();
		expect((await run('bb_export')).error!.message).toContain('1.19.2');
		expect((await run('bb_export', { minecraft: '1.20.1' })).error).toBeUndefined();
	});

	test('the mod may lie in a folder below, and outside is refused', async () => {
		forge('mods/frogs');
		const { run } = block();
		expect((await run('bb_export')).error!.message).toContain('not a mod project');
		expect((await run('bb_export', { folder: 'mods/frogs' })).error).toBeUndefined();
		// Remembered.
		expect((await run('bb_export')).error).toBeUndefined();
		expect((await run('bb_export', { folder: '..' })).error!.message).toContain('outside');
	});

	test('without a mod the files lie side by side', async () => {
		const { run } = block();
		expect((await run('bb_export', { folder: 'out', companions: true })).error).toBeUndefined();
		expect(JSON.parse(read('out/magma_lantern.json')).elements).toHaveLength(5);
		expect(JSON.parse(read('out/magma_lantern.item.json')).parent).toBe('modid:block/magma_lantern');
	});

	test('a vanilla entity becomes two classes next to the mod\'s own', async () => {
		fabric();
		const model = awkward();
		model.meta.target = 'vanilla_entity.1_21_1';
		model.project.name = 'bog frog';
		const { run } = session(model);
		const answer = await run('bb_export');
		expect(answer.error).toBeUndefined();
		const source = read('src/client/java/net/big/frogs/client/model/BogFrogModel.java');
		expect(source).toContain('package net.big.frogs.client.model;');
		expect(source).toContain('Identifier.of("frogs", "bog_frog")');
		expect(read(`${ASSETS}/textures/entity/bog_frog.png`)).toBeTruthy();
	});
});

/** A second picture of the same size that holds the first `count` pixels of the first one. */
function addMask(model: Snapshot, name: string, count = 40): Snapshot {
	const [base] = model.textures;
	const uuid = '99999999-0000-4000-8000-000000000000';
	const mask = { ...base, uuid, ref: makeRef(name, uuid), name, renderMode: 'emissive' };
	const pixels = new Uint8Array(model.pixels![base.ref].length);
	for (let at = 0, found = 0; at < pixels.length && found < count; at += 4) if (model.pixels![base.ref][at + 3]) {
		pixels.set(model.pixels![base.ref].subarray(at, at + 4), at);
		found++;
	}
	model.textures.push(mask);
	model.pixels![mask.ref] = pixels;
	return model;
}

describe('glow masks', () => {
	test('a vanilla entity: beside the texture, with the layer to add, and not in place of the texture', async () => {
		forge();
		const model = addMask(awkward(), 'frog_eyes.png');
		model.meta.target = 'vanilla_entity.1_20_1';
		model.project.name = 'frog';
		model.textures.reverse();
		const answer = await session(model).run('bb_export');
		expect(answer.error).toBeUndefined();
		const pixels = (name: string) => Buffer.from(decodePng(readFileSync(join(root, `${ASSETS}/textures/entity/${name}.png`))).rgba);
		expect(pixels('frog').equals(Buffer.from(model.pixels![model.textures[1].ref]))).toBe(true);
		expect(pixels('frog_eyes').equals(Buffer.from(model.pixels![model.textures[0].ref]))).toBe(true);
		expect(answer.text).toContain('RenderType.eyes(new ResourceLocation("frogs", "textures/entity/frog_eyes.png"))');
		expect(answer.text).not.toMatch(/left out: |another colour/);
		model.pixels![model.textures[0].ref][0] ^= 1;
		model.pixels![model.textures[0].ref][3] = 255;
		expect((await session(model).run('bb_export', { check_only: true })).text).toMatch(/1 of \d+ px in frog_eyes.* have another colour/);
	});

	test.each([[forge, '1_20_1', 'forge_data'], [neoforge, '1_21_1', 'neoforge_data']] as const)('a block: faces with shining pixels are drawn once more at full light', async (mod, version, key) => {
		mod();
		const { model, compiled } = block(`java_block.${version}`);
		addMask(model, 'block_emissive.png');
		const bench = session(model, { 'target.compile': () => ({ ...compiled, textures: model.textures.map((t, i) => ({ id: String(i), ref: t.ref, particle: false })) }) });
		const answer = await bench.run('bb_export');
		expect(answer.error).toBeUndefined();
		const json = JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`));
		expect(json.textures).toEqual({ 0: 'frogs:block/magma_lantern', 1: 'frogs:block/magma_lantern_emissive', particle: 'frogs:block/magma_lantern' });
		expect(json.render_type).toBe('minecraft:cutout');
		const bright = json.elements.filter((element: any) => element[key]);
		expect(bright.length).toBeGreaterThan(0);
		expect(bright.length).toBeLessThan(json.elements.length / 2);
		for (const element of bright) {
			expect(element[key].block_light).toBe(15);
			const twin = json.elements.find((other: any) => !other[key] && String([other.from, other.to]) === String([element.from, element.to]));
			for (const [side, face] of Object.entries<any>(element.faces)) expect({ ...face, texture: '#0' }).toEqual(twin.faces[side]);
		}
		expect(answer.text).toContain('equal to the model');
	});

	test('without Forge the picture is written and the answer says that nothing shines', async () => {
		fabric();
		const { model, compiled } = block('java_block.1_21_1');
		addMask(model, 'block_emissive.png');
		const answer = await session(model, { 'target.compile': () => compiled }).run('bb_export');
		expect(answer.text).toContain('nothing shines yet');
		expect(read(`${ASSETS}/textures/block/magma_lantern_emissive.png`)).toBeTruthy();
		expect(JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`)).elements).toHaveLength(5);
	});
});

describe('see-through pixels', () => {
	/** Clears or thins the paint of the first face, and turns every part into a sheet where asked. */
	function thin(target: Parameters<typeof block>[0], alpha: number, sheets = false) {
		const { model, compiled } = block(target);
		const pixels = model.pixels![model.textures[0].ref];
		for (let at = 3; at < pixels.length; at += 4) pixels[at] = (at >> 2) % 5 ? pixels[at] : alpha;
		if (sheets) for (const [i, cube] of model.cubes.entries()) {
			const element = (compiled.model.elements as any[])[i];
			cube.to[2] = element.to[2] = cube.from[2];
			element.shade = cube.shade = false;
		}
		return session(model, { 'target.compile': () => compiled });
	}
	const json = () => JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`));

	test.each([[forge, 'java_block.1_20_1'], [neoforge, 'java_block.1_21_1']] as const)('Forge and NeoForge: the model says how it is drawn', async (mod, target) => {
		mod();
		const holes = await thin(target, 0).run('bb_export', { overwrite: true });
		expect(json().render_type).toBe('minecraft:cutout');
		expect(holes.text).toContain('"render_type": "minecraft:cutout" is in the model');
		expect(holes.text).not.toContain('BlockRenderLayerMap');
		await thin(target, 128).run('bb_export', { overwrite: true });
		expect(json().render_type).toBe('minecraft:translucent');
		await block(target).run('bb_export', { overwrite: true });
		expect(json().render_type).toBeUndefined();
	});
	test('Fabric: the line for the client, and nothing in the file that the game would not know', async () => {
		fabric();
		const answer = await thin('java_block.1_21_1', 0).run('bb_export', { overwrite: true });
		expect(json().render_type).toBeUndefined();
		expect(answer.text).toMatch(/BlockRenderLayerMap\.INSTANCE\.putBlock\(<the block>, Render(Layer\.getCutout|Type\.cutout)\(\)\);/);
	});
	test('a check needs no mod folder, and a sword written as a block is noticed', async () => {
		const { run, model, compiled } = block();
		expect((await run('bb_export', { check_only: true })).text).toContain('equal to the model');
		expect((await run('bb_export')).error!.message).toContain('is not a mod project');
		const top = model.cubes.findIndex((c) => c.to[1] === 16);
		model.cubes[top].to[1] = (compiled.model.elements as any[])[top].to[1] = 30;
		expect((await run('bb_export', { check_only: true })).text).toMatch(/reaches far out of its own 0\.\.16: y .*30.*kind: "item"/);
		expect((await run('bb_export', { check_only: true, kind: 'item' })).text).not.toContain('0..16');
	});
	test('a plant of flat drawings: no dark corners, and one can walk through it', async () => {
		forge();
		const answer = await thin('java_block.1_20_1', 0, true).run('bb_export', { overwrite: true });
		expect(json().ambientocclusion).toBe(false);
		expect(answer.text).toContain('.noCollission()');
		await thin('java_block.1_20_1', 0).run('bb_export', { overwrite: true });
		expect(json().ambientocclusion).toBeUndefined();
	});
});

test('breaking particles: chosen, remembered, and a warning when much of the texture is empty', async () => {
	forge();
	const { run, model } = block();
	const particle = () => JSON.parse(read(`${ASSETS}/models/block/magma_lantern.json`)).textures.particle;
	const pixels = model.pixels![model.textures[0].ref];
	const clear = (share: number) => pixels.forEach((_v, i) => i % 4 === 3 && (pixels[i] = i / pixels.length < share ? 0 : 255));
	clear(0.15);
	expect((await run('bb_export')).text).not.toContain('Breaking particles');
	clear(0.4);
	expect((await run('bb_export')).text).toMatch(/Breaking particles .* 40% of it is transparent.*Pass particle/);
	expect((await run('bb_export', { particle: 'block/spruce_planks' })).text).not.toContain('Breaking particles');
	expect(particle()).toBe('minecraft:block/spruce_planks');
	await run('bb_export');
	expect(particle()).toBe('minecraft:block/spruce_planks');
	await run('bb_export', { particle: model.textures[0].name });
	expect(particle()).toBe('frogs:block/magma_lantern');
	expect((await run('bb_export', { particle: 'minecraft:spruce' })).error!.next).toContain('minecraft:block/spruce_planks');
	expect((await run('bb_export', { particle: 'nothing' })).error!.code).toBe('NOT_FOUND');
});

test('names', () => {
	expect(resourceName('Bog Frog.png')).toBe('bog_frog');
	expect(resourceName('BogFrogKing')).toBe('bog_frog_king');
	expect(resourceName('Işıklı Çığ')).toBe('isikli_cig');
	expect(className('bog_frog-2')).toBe('BogFrog2');
	expect(variableName('class')).toBe('classPart');
	expect(variableName('left arm')).toBe('leftArm');
	expect(constantName('animation.bog_frog.idle', 'bog_frog')).toBe('IDLE');
});

describe('display values', () => {
	const fit = (options: object = {}, model = fixture('item')) => fitDisplay(model, { style: 'handheld', grip: [8, 3, 8], size: 1, centred: false, ...options });
	const turned = (values: { rotation?: Vec3 }, v: Vec3) => apply(rotation(values.rotation!, 'XYZ'), v).map((n) => Math.round(n * 100) / 100 || 0);

	test('the fist closes at the grip, and a flat vanilla sword would get vanilla\'s own numbers', () => {
		const values = fit();
		expect(values.thirdperson_righthand).toMatchObject({ rotation: [0, -90, 10], scale: [0.85, 0.85, 0.85] });
		// Holding it further up moves it down by as much, along the blade.
		const higher = fit({ grip: [8, 5, 8] });
		const moved = Math.hypot(...higher.thirdperson_righthand.translation!.map((v, i) => v - values.thirdperson_righthand.translation![i]));
		expect(moved).toBeCloseTo(2 * 0.85, 1);
		expect(values).not.toHaveProperty('thirdperson_lefthand');
	});

	test('every side can be the edge: it ends up where vanilla has it, the blade stays', () => {
		const vanilla = fit({ edge: 'west' });
		for (const edge of ['east', 'north', 'south'] as const) {
			const values = fit({ edge });
			for (const slot of ['thirdperson_righthand', 'gui', 'fixed']) {
				expect(turned(values[slot], [...SIDES[edge]])).toEqual(turned(vanilla[slot], [-1, 0, 0]));
				expect(turned(values[slot], [0, 1, 0])).toEqual(turned(vanilla[slot], [0, 1, 0]));
			}
		}
		expect(fit({ edge: 'east' }).thirdperson_righthand.rotation).toEqual([0, 90, -10]);
	});

	test('the edge is guessed from what stands out, a lying model is picked up', () => {
		const at = (from: Vec3, to: Vec3) => cube(1, 'part', { from, to });
		const axe = model({ cubes: [at([7.5, 0, 7.5], [8.5, 16, 8.5]), at([7.5, 11, 8.5], [8.5, 16, 13])] });
		axe.project.format = 'java_block';
		expect(holdOf(axe, { centred: false })).toMatchObject({ points: 'up', side: 'south', edge: [0, 0, 1] });
		const lying = model({ cubes: [at([7.5, 7, -8], [8.5, 9, 12])] });
		expect(holdOf(lying, { grip: [8, 8, 11], centred: false })).toMatchObject({ points: 'north', blade: [0, 0, -1] });
	});

	test.each([0.6, 1, 1.4, 1.8])('first person keeps the item in the picture at size %d', (size) => {
		for (const edge of ['west', 'east', 'north', 'south'] as const) for (const yaw of [-20, 0, 25]) {
			const text = framing(fixture('item'), fit({ size, edge, yaw }).firstperson_righthand, false);
			expect(text).not.toContain('CUT');
		}
		expect(framing(fixture('item'), { ...fit().firstperson_righthand, translation: [14, 3, 0] }, false)).toContain('CUT OFF at the right');
	});

	test('the explanation tells the truth: moving a value moves the item that way', () => {
		const item = fixture('item');
		const values = fit().firstperson_righthand;
		const text = explain('firstperson', values, holdOf(item, { centred: false }));
		expect(text).toMatch(/translation: x right, y up, z nearer/);
		expect(text).toContain('y west side left');
		const more = values.rotation!.map((v, i) => v + (i === 1 ? 5 : 0)) as Vec3;
		expect(turned({ rotation: more }, [-1, 0, 0])[0]).toBeLessThan(turned(values, [-1, 0, 0])[0]);
		// The player's arm hangs down: what the numbers call z is up there.
		expect(explain('thirdperson', fit().thirdperson_righthand, holdOf(item, { centred: false }))).toContain('translation: x outwards, y forward, z up');
	});

	test('bb_display shows what was asked for and refuses arguments that do nothing', async () => {
		const item = fixture('item');
		item.meta.target = 'java_block.1_20_1';
		let display = {};
		const { run } = session(item, { 'target.setDisplay': ({ slots }) => ({ display: (display = Object.fromEntries(Object.entries(slots).filter(([, v]) => v))) }), 'target.drawDisplay': () => ({}), 'target.display': () => ({ display }) });
		expect((await run('bb_display', { edge: 'east' })).error!.message).toContain('fit');
		const { text } = await run('bb_display', { fit: 'handheld', edge: 'east', views: ['firstperson'] });
		expect(text).toMatch(/^Taken as: tip up, edge east\.\nfirstperson_righthand: .*\n  covers .*\n  more rotation: /);
		expect(text!.match(/more rotation/g)).toHaveLength(1);
	});
});
