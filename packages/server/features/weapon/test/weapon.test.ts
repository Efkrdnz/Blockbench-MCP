import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { writePack } from '../../../../kit/pack.mjs';
import { fileAccess } from '../../../core/files.ts';
import { fixture } from '@bbmcp/contract/fixtures';
import { fakeRunner, reply } from '../../../core/testing.ts';
import { deliver, parcel } from '../game.ts';
import { Shelf } from '../shelf.ts';

let root: string;
const old = { ...process.env };
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'bbmcp-weapon '));
	process.env.BBMCP_HOME = join(root, 'home');
	process.env.BBMCP_PATIENT = '0.3';
	process.env.BBMCP_KIT = writePack(join(root, 'kit.pack'));
});
afterAll(() => {
	process.env = old;
	rmSync(root, { recursive: true, force: true });
});

const GAME = { 'weapon.json': Buffer.from('{}'), 'texture.png': Buffer.from('png') };
let count = 0, mod: string;
const put = (path: string, text: string) => {
	mkdirSync(join(mod, path, '..'), { recursive: true });
	writeFileSync(join(mod, path), text);
};
beforeEach(() => void mkdirSync((mod = join(root, `mod${count++}`))));
const neoforge = (version = '1.21.1') => {
	put('build.gradle', "plugins { id 'net.neoforged.moddev' version '2.0.1' }\n");
	put('gradle.properties', `mod_id=lanterns\nminecraft_version=${version}\nneo_version=21.1.77\n`);
	put('src/main/java/net/example/Lanterns.java', 'package net.example;\n@Mod("lanterns")\npublic class Lanterns {}\n');
};
const give = () => deliver(fileAccess([root]), mod, 'lamplighter', GAME);
const RENDERER = 'src/main/java/net/example/client/AnimatedWeapons.java';

test('a weapon goes into the mod, with its renderer in the package of the mod', async () => {
	neoforge();
	const said = (await give()).join('\n');
	expect(said).toContain('Written into lanterns (neoforge 1.21.1)');
	expect(readFileSync(join(mod, RENDERER), 'utf8')).toMatch(/^package net\.example\.client;/m);
	expect(existsSync(join(mod, 'src/main/resources/assets/lanterns/animated_weapons/lamplighter/weapon.json'))).toBe(true);
	expect(said).toContain('Left to do');
	expect(said).not.toContain('<modid>');
});

test('a renderer that its owner changed stays', async () => {
	neoforge();
	await give();
	const mine = `${readFileSync(join(mod, RENDERER), 'utf8')}// mine\n`;
	put(RENDERER, mine);
	expect((await give()).join('\n')).toContain('was left as it is');
	expect(readFileSync(join(mod, RENDERER), 'utf8')).toBe(mine);
});

test('a mod the renderer does not fit is refused before anything is written', async () => {
	await expect(give()).rejects.toThrow('no mod');
	neoforge('1.20.4');
	await expect(give()).rejects.toThrow('The renderer exists for');
	expect(existsSync(join(mod, 'src/main/resources'))).toBe(false);
});

test('the zip for placing it by hand', () => {
	const zip = parcel('1.21.1', 'lamplighter', GAME, '{}').toString('latin1');
	for (const name of ['STEPS.txt', 'AnimatedWeapons.java', 'animated_weapons/lamplighter/weapon.json', 'lamplighter.bbmodel']) expect(zip).toContain(name);
});

test('the newer of file and model wins, and a model cannot write anywhere else', () => {
	const shelf = new Shelf('lamplighter');
	expect(shelf.empty).toBe(true);
	shelf.put({ 'weapon.py': 'one' }, 100);
	expect(shelf.follow({ v: 1, name: 'lamplighter', files: { 'weapon.py': 'old' }, at: 50, form: '' })).toBe(false);
	expect(shelf.follow({ v: 1, name: 'lamplighter', files: { 'weapon.py': 'two', '../../out.txt': 'x' }, at: 150, form: '' })).toBe(true);
	expect(new Shelf('lamplighter').files).toEqual({ 'weapon.py': 'two' });
	expect(existsSync(join(root, 'home/out.txt'))).toBe(false);
	expect(Shelf.names()).toEqual(['lamplighter']);
});

test('a long step comes back in time, and the same words again get its result', async () => {
	const { default: weapon } = await import('../index.ts');
	let begun = 0, ready = false;
	const { run } = fakeRunner(weapon, fixture('item'), {
		'weapon.note': () => ({}),
		'weapon.begin': ({ parts }: { parts?: unknown }) => (parts || begun ? { job: ++begun } : { need: true }),
		'weapon.fetch': () => (ready ? reply({ answer: { ok: true, said: 'IDEAS here', files: { 'sketch.py': 'IDEAS', 'weapon.py': '# empty' } }, labels: [] }) : { busy: true }),
	});
	const first = await run('bb_weapon', { name: 'slow_one', run: 'start --kind sword' });
	expect(`${first.text} ${first.next}`).toMatch(/Still at work[\s\S]*run: "start --kind sword", without file/);
	ready = true;
	const second = await run('bb_weapon', { name: 'slow_one', run: 'start --kind sword' });
	expect(second.text).toMatch(/# 1\. Idea[\s\S]*IDEAS here/);
	expect(begun).toBe(1);
	expect((await run('bb_weapon', { name: 'slow_one', file: 'sketch.py' })).text).toContain('IDEAS');
});
