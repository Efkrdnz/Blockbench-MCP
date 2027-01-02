import { beforeAll, expect, test } from 'vitest';
import { SKETCH, WEAPON } from '../../../tests/live/weapon/lantern.ts';
import { ENGINE, Pack } from '../read.ts';
import { buildPack } from '../pack.mjs';
import { openKit, type Ask, type Made } from './python.ts';

let kit: (ask: Ask) => Made;
const files: Record<string, string> = {};
const step = (line: string, more: Partial<Ask> = {}) => {
	const made = kit({ name: 'lamplighter', files: { ...files }, line, ...more });
	Object.assign(files, made.files);
	return made;
};
beforeAll(async () => void (kit = await openKit()), 120_000);

test('the pack holds Python, the pages and the files for every game, and is the same each time', () => {
	const data = buildPack(), pack = new Pack(data);
	for (const name of ENGINE) expect(pack.packed(name).data.length, name).toBeGreaterThan(0);
	expect(Object.keys(pack.json<object>('pages.json')).sort()).toEqual(['attacks.md', 'build.md', 'idea.md', 'motion.md']);
	for (const game of ['neoforge-1.21.1', 'neoforge-1.21.4', 'forge-1.20.1']) expect(pack.json<Record<string, string>>('game.json')[`${game}/AnimatedWeapons.java`]).toContain('class AnimatedWeapons');
	expect(buildPack().equals(data)).toBe(true);
	expect(() => new Pack(Buffer.from('something else'))).toThrow('damaged');
});

test('from nothing to a model that passes its own check', () => {
	const start = step('start --kind axe');
	expect(start.ok).toBe(true);
	expect(files['weapon.py']).toContain("kind='axe'");
	files['sketch.py'] = SKETCH;
	expect(step('sketch')).toMatchObject({ ok: true, ideas: ['lamplighter'] });
	files['weapon.py'] = WEAPON;
	const look = step('look --clay');
	expect(look.pictures).toHaveLength(1);
	expect(look.pictures![0].subarray(1, 4)).toEqual(new Uint8Array(Buffer.from('PNG')));
	expect(step('check').said).toMatch(/cubes/);

	const made = kit({ name: 'lamplighter', files: { ...files }, want: ['model', 'game'] });
	const model = JSON.parse(made.model!);
	expect(model.elements.length).toBeGreaterThan(20);
	expect(model.animations.map(({ name }: { name: string }) => name)).toEqual(['misc.idle', 'attack.swing']);
	expect(Object.keys(made.game!)).toEqual(expect.arrayContaining(['weapon.json']));
}, 120_000);

test('attacks lead with the edge and come back to the hold', () => {
	const made = step('attacks');
	expect(made.ok).toBe(true);
	expect(files['attacks.py']).toMatch(/HOLD = /);
	expect(made.pictures!.length).toBeGreaterThan(0);
	// What a part does in swing() it does in the cuts as well.
	const data = JSON.parse(Buffer.from(kit({ name: 'lamplighter', files: { ...files }, want: ['game'] }).game!['weapon.json']).toString('utf8'));
	const lamp = data.bones.findIndex(({ name }: { name: string }) => name === 'lamp');
	for (const view of ['eyes', 'body']) expect(data.stance[view].combo_1.tracks.some(({ bone }: { bone: number }) => bone === lamp), view).toBe(true);
	const wrong = kit({ name: 'lamplighter', files: { ...files, 'attacks.py': files['attacks.py'].replace('sweep=', 'sweeep=') }, line: 'attacks' });
	expect(wrong.said).toContain('words that mean nothing here: sweeep');
}, 120_000);

test('moving paint stands still while somebody works, and moves in what is finished', () => {
	const live = { ...files, 'weapon.py': WEAPON.replace("glowing('F')", "glowing('F', pulse=.6), live=True") };
	const frames = (full: boolean) => JSON.parse(kit({ name: 'lamplighter', files: live, want: ['model'], full }).model!).textures[0];
	const still = frames(false), moving = frames(true);
	expect(still.height).toBe(still.uv_height);
	expect(moving.height).toBe(moving.uv_height * 24);
}, 120_000);

test('a mistake names the line in the file', () => {
	const made = kit({ name: 'lamplighter', files: { ...files, 'weapon.py': WEAPON.replace("ramp('S'", "rampp('S'") }, line: 'look' });
	expect(made.ok).toBe(false);
	expect(made.said).toMatch(/NameError.*rampp[\s\S]*weapon\.py, line 4/);
});
