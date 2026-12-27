import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { multiply, rotation, translation, type Matrix, type Vec3 } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { afterAll, describe, test } from 'vitest';
import { gameKeys } from '../curves.ts';
import { boxQuads, writeJavaAnimations, writeJavaModel, type JavaOptions } from '../javaModel.ts';
import { MAPPINGS, MINECRAFT, type Mappings, type MinecraftVersion } from '../mod.ts';
import { compareQuads, snapshotQuads, transformQuad, type Quad } from '../quads.ts';
import { awkward } from './models.ts';
import { stubs } from './stubs.ts';

/** Compiles the generated classes with a real Java compiler and lets them build their model. Skipped where there is no JDK 17. */
const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
const usable = javac.status === 0 && Number(/(\d+)/.exec(javac.stdout + javac.stderr)?.[1]) >= 17;
const work = mkdtempSync(join(tmpdir(), 'bbmcp-java-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Without the options some machines give to every Java program: they are announced on stderr. */
const { JAVA_TOOL_OPTIONS: _options, ...env } = process.env;
const run = (command: string, args: string[]) =>
	new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => execFile(command, args, { env }, (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr })));

async function build(name: string, mappings: Mappings, version: MinecraftVersion, sources: Record<string, string>) {
	const folder = join(work, name);
	const files = Object.entries({ ...stubs(mappings, version), ...sources }).map(([path, text]) => {
		const file = join(folder, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
		return file;
	});
	const { ok, stdout, stderr } = await run('javac', ['-encoding', 'UTF-8', '-nowarn', '-d', join(folder, 'out'), ...files]);
	return { ok, errors: (stdout + stderr).split('\n').filter((line) => line.includes('error:')), folder };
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

	test('does not compile for the other version, for exactly one reason', async ({ expect }) => {
		const other = minecraft === '1.20.1' ? '1.21.1' : '1.20.1';
		const { ok, errors } = await build(`${minecraft}-as-${other}-${mappings}`, mappings, other, sources());
		expect(ok).toBe(false);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toMatch(/ResourceLocation|Identifier|fromNamespaceAndPath|\bof\b|cannot find symbol/);
	}, 60_000);
});
