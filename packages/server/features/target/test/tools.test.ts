import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Snapshot } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { FakeBridge } from '@bbmcp/server/testing';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Runner } from '../../../core/runner.ts';
import feature from '../index.ts';
import { fitDisplay } from '../displayFit.ts';
import { inspectMod } from '../mod.ts';
import { className, constantName, resourceName, variableName } from '../names.ts';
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

test('names', () => {
	expect(resourceName('Bog Frog.png')).toBe('bog_frog');
	expect(resourceName('BogFrogKing')).toBe('bog_frog_king');
	expect(resourceName('Işıklı Çığ')).toBe('isikli_cig');
	expect(className('bog_frog-2')).toBe('BogFrog2');
	expect(variableName('class')).toBe('classPart');
	expect(variableName('left arm')).toBe('leftArm');
	expect(constantName('animation.bog_frog.idle', 'bog_frog')).toBe('IDLE');
});

test('display values: the fist closes at the grip, and a flat vanilla sword would get vanilla\'s own numbers', () => {
	const model = fixture('item');
	const values = fitDisplay(model, { style: 'handheld', grip: [8, 3, 8], size: 1, centred: false });
	expect(values.thirdperson_righthand).toMatchObject({ rotation: [0, -90, 10], scale: [0.85, 0.85, 0.85] });
	// Holding it further up moves it down by as much, along the blade.
	const higher = fitDisplay(model, { style: 'handheld', grip: [8, 5, 8], size: 1, centred: false });
	const moved = Math.hypot(...higher.thirdperson_righthand.translation!.map((v, i) => v - values.thirdperson_righthand.translation![i]));
	expect(moved).toBeCloseTo(2 * 0.85, 1);
	expect(values).not.toHaveProperty('thirdperson_lefthand');
});
