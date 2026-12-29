import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { multiply, rotation, translation, type Matrix, type Vec3 } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { afterAll, describe, test } from 'vitest';
import { gameKeys } from '../curves.ts';
import { boxQuads, writeEffectLayer, writeJavaAnimations, writeJavaModel, type JavaOptions } from '../javaModel.ts';
import { MAPPINGS, MINECRAFT, type Mappings, type MinecraftVersion } from '../mod.ts';
import { compareQuads, snapshotQuads, transformQuad, type Quad } from '../quads.ts';
import { awkward } from './models.ts';
import { blockCode } from '../blockCode.ts';
import { blockStubs, layerStubs, stubs } from './stubs.ts';

/** Compiles the generated classes with a real Java compiler and lets them build their model. Skipped where there is no JDK 17. */
const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
const usable = javac.status === 0 && Number(/(\d+)/.exec(javac.stdout + javac.stderr)?.[1]) >= 17;
const work = mkdtempSync(join(tmpdir(), 'bbmcp-java-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Without the options some machines give to every Java program: they are announced on stderr. */
const { JAVA_TOOL_OPTIONS: _options, ...env } = process.env;
const run = (command: string, args: string[]) =>
	new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => execFile(command, args, { env }, (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr })));

async function build(name: string, mappings: Mappings, version: MinecraftVersion, sources: Record<string, string>, base = stubs(mappings, version)) {
	const folder = join(work, name);
	const files = Object.entries({ ...base, ...sources }).map(([path, text]) => {
		const file = join(folder, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
		return file;
	});
	const { ok, stdout, stderr } = await run('javac', ['-encoding', 'UTF-8', '-nowarn', '-d', join(folder, 'out'), ...files]);
	return { ok, errors: (stdout + stderr).split(/\r?\n/).filter((line) => line.includes('error:')), folder };
}

function quadsOf(output: string): Quad[] {
	const [, width, height] = /size (\d+) (\d+)/.exec(output)!.map(Number);
	const world = new Map<string, Matrix>([['', [-1, 0, 0, 0, 0, -1, 0, 24, 0, 0, 1, 0]]]);
	return [...output.matchAll(/^part (.*)\|(.*)\|(.*)\|(.*)$/gm)].flatMap(([, path, parent, pose, cubes]) => {
		const [x, y, z, ...angles] = JSON.parse(pose) as number[];
		const matrix = multiply(multiply(world.get(parent)!, translation([x, y, z])), rotation(angles.map((v) => (v * 180) / Math.PI) as Vec3));
		world.set(`${path}/`, matrix);
		return cubes.split(';').filter(Boolean).flatMap((text) => {
			const [u, v, mirror, ...rest] = JSON.parse(text) as number[];
			return boxQuads(rest.slice(0, 6), [u, v], mirror === 1, rest[6], path).map((quad) => {
				for (const corner of quad.corners) corner.uv = [corner.uv[0] / width, corner.uv[1] / height];
				return transformQuad(quad, matrix);
			});
		});
	});
}

describe.skipIf(!usable).concurrent.each(MINECRAFT.flatMap((minecraft) => MAPPINGS.map((mappings) => ({ minecraft, mappings }))))('$minecraft $mappings', ({ minecraft, mappings }) => {
	const options: JavaOptions = { name: 'thing', modId: 'testmod', package: 'com.example.client.model', minecraft, mappings };
	const sources = (model = awkward()) => {
		const animated = fixture('creature');
		const clips = animated.animations.map((animation) => ({ animation, tracks: animation.tracks.map((track) => ({ bone: track.bone.split('~')[0], channel: track.channel, keys: gameKeys(track) })) }));
		return { 'com/example/client/model/ThingModel.java': writeJavaModel(model, options), 'com/example/client/model/ThingAnimations.java': writeJavaAnimations(clips, options) };
	};

	test('compiles, runs and builds the model', async ({ expect }) => {
		const model = awkward();
		const { ok, errors, folder } = await build(`${minecraft}-${mappings}`, mappings, minecraft, sources(model));
		expect(errors).toEqual([]);
		expect(ok).toBe(true);
		const game = await run('java', ['-cp', join(folder, 'out'), 'check.Main', 'com.example.client.model.ThingModel', 'com.example.client.model.ThingAnimations']);
		expect(game.stderr).toBe('');
		expect(compareQuads(snapshotQuads(model), quadsOf(game.stdout))).toEqual({ expected: 26, differences: [] });
		// Its only top bone is called root, and that is what the game's animation code must get for "root".
		expect(game.stdout).toContain('root root');
		expect(game.stdout).toMatch(/clip CREATURE_IDLE 2\.0 true 9/);
		expect(game.stdout).toMatch(/clip CREATURE_BITE 0\.9 false 12/);
	}, 60_000);

	test('the layer of an effect plays its pictures in turn, at full light only when it glows', async ({ expect }) => {
		for (const glow of [true, false]) {
			const layer = writeEffectLayer(options, { path: 'textures/entity/thing_fx_#.png', frames: 6, ticks: 3, glow });
			const { errors, folder } = await build(`layer-${glow}-${minecraft}-${mappings}`, mappings, minecraft, { 'com/example/client/model/ThingEffectLayer.java': layer }, layerStubs(mappings, minecraft));
			expect(errors).toEqual([]);
			const lines = (await run('java', ['-cp', join(folder, 'out'), 'check.Layer'])).stdout.trim().split(/\r?\n/);
			expect(lines).toEqual([1, 1, 2, 6, 1].map((i) => `${glow ? 'eyes' : 'cutout'} testmod:textures/entity/thing_fx_${i}.png ${glow ? 15728880 : 7}`));
		}
	}, 60_000);

	test('does not compile for the other version, for exactly one reason', async ({ expect }) => {
		const other = minecraft === '1.20.1' ? '1.21.1' : '1.20.1';
		const { ok, errors } = await build(`${minecraft}-as-${other}-${mappings}`, mappings, other, sources());
		expect(ok).toBe(false);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(/ResourceLocation|Identifier|fromNamespaceAndPath|\bof\b|cannot find symbol/);
	}, 60_000);
});

describe.skipIf(!usable).concurrent.each(MAPPINGS)('the code for a block, %s', (mappings) => {
	test('compiles, faces the player, and its shape turns like the model', async ({ expect }) => {
		const to = { folder: '.', mod: true, resources: '', java: '', modId: 'm', name: 'n', package: 'p', minecraft: '1.20.1', mappings } as const;
		const shapes = async (name: string, boxes: Parameters<typeof blockCode>[0]['boxes']) => {
			const { errors, folder } = await build(`block-${name}-${mappings}`, mappings, '1.20.1', blockStubs(mappings, blockCode({ to, facing: true, full: false, boxes })));
			expect(errors).toEqual([]);
			return (await run('java', ['-cp', join(folder, 'out'), 'thing.Thing'])).stdout.trim().split(/\r?\n/);
		};
		// A step in the west and a post in the north-west: no two directions alike.
		expect(await shapes('odd', [[0, 0, 0, 4, 8, 16], [0, 8, 0, 2, 16, 3]])).toEqual([
			'NORTH',
			'NORTH 0.0,0.0,0.0,4.0,8.0,16.0 0.0,8.0,0.0,2.0,16.0,3.0',
			'SOUTH 12.0,0.0,0.0,16.0,8.0,16.0 14.0,8.0,13.0,16.0,16.0,16.0',
			'WEST 0.0,0.0,12.0,16.0,8.0,16.0 0.0,8.0,14.0,3.0,16.0,16.0',
			'EAST 0.0,0.0,0.0,16.0,8.0,4.0 13.0,8.0,0.0,16.0,16.0,2.0',
		]);
		expect((await shapes('long', [[0, 0, 5, 16, 6, 11]])).slice(1)).toEqual(['NORTH', 'SOUTH', 'WEST', 'EAST'].map((side, i) => `${side} ${i < 2 ? '0.0,0.0,5.0,16.0,6.0,11.0' : '5.0,0.0,0.0,11.0,6.0,16.0'}`));
	}, 60_000);
});
