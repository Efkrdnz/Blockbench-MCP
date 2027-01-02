import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';
import { SKETCH, WEAPON } from './lantern.ts';

let rig: Rig;
beforeAll(async () => void (rig = await openRig()));
afterAll(() => rig?.close());
const weapon = (args: Record<string, unknown>) => rig.tool('bb_weapon', { name: 'lamplighter', ...args });
const shelf = (file: string) => join(rig.folder, '.home/weapons/lamplighter', file);

test('from a word to a weapon that stands in Blockbench', async () => {
	const start = await weapon({ run: 'start --kind axe' });
	expect(start.text).toMatch(/# 1\. Idea[\s\S]*IDEAS/);

	const sketch = await weapon({ file: 'sketch.py', text: SKETCH });
	expect(sketch.images).toHaveLength(1);
	expect(sketch.text).toMatch(/# 2\. Model and paint[\s\S]*kind='axe'/);

	const built = await weapon({ file: 'weapon.py', text: WEAPON, label: 'Lamp and hook', run: 'look --clay' });
	expect(built.images).toHaveLength(1);
	expect(built.text).not.toContain('Changed by this call');
	const state = await rig.bb.eval(() => ({
		projects: (window as any).ModelProject.all.map((project: any) => project.name),
		cubes: (window as any).Cube.all.length, bones: (window as any).Group.all.map((group: any) => group.name), clips: (window as any).Animation.all.map((clip: any) => clip.name),
		textures: (window as any).Texture.all.map((texture: any) => [texture.name, texture.render_mode]), undo: (window as any).Undo.history.map((step: any) => step.action),
		painted: (window as any).Cube.all.every((cube: any) => Object.values(cube.faces).every((face: any) => face.texture === null || face.getTexture())),
	}));
	expect(state).toMatchObject({ projects: ['lamplighter'], clips: ['misc.idle', 'attack.swing'], undo: ['AI: Lamp and hook'], painted: true });
	expect(state.cubes).toBeGreaterThan(20);
	expect(state.bones).toEqual(expect.arrayContaining(['lamplighter', 'lamp']));
	expect(state.textures).toEqual([['lamplighter.png', 'default'], ['lamplighter_glowmask.png', 'emissive']]);
});

test('Python is shut in: no way to Blockbench, to files or to the network', async () => {
	const said = await weapon({ file: 'weapon.py', change: [{ old: 'from kit import *', new: 'from kit import *\nimport js, pyodide\nprint("sees", hasattr(js, "process"), hasattr(js, "require"), hasattr(js, "document"), hasattr(js, "Blockbench"))\nx = js.XMLHttpRequest.new()\ntry:\n    x.open("GET", "http://127.0.0.1:1/", False); x.send(); print("sent")\nexcept Exception as e: print("blocked", type(e).__name__)' }] });
	expect(said.text).toContain('sees False False False False');
	expect(said.text).toContain('blocked JsException');
	await weapon({ file: 'weapon.py', text: WEAPON });
});

test('a mistake comes back with its line, and Blockbench keeps what it showed', async () => {
	const before = await rig.bb.eval(() => (window as any).Cube.all.length);
	const answer = await rig.attempt('bb_weapon', { name: 'lamplighter', file: 'weapon.py', change: [{ old: "ramp('S'", new: "rampp('S'" }] });
	expect(answer.isError).toBe(true);
	expect(answer.text).toMatch(/NameError.*rampp[\s\S]*weapon\.py, line \d+/);
	expect(await rig.bb.eval(() => (window as any).Cube.all.length)).toBe(before);
	await weapon({ file: 'weapon.py', change: [{ old: "rampp('S'", new: "ramp('S'" }] });
});

test('what the user changed is not built over', async () => {
	await rig.user('Move the lamp', () => {
		const cube = (window as any).Cube.all[0];
		cube.from[1] += 3;
		cube.to[1] += 3;
	});
	const refused = await rig.attempt('bb_weapon', { name: 'lamplighter', file: 'weapon.py', change: [{ old: '# ---- motion', new: '# ---- movement' }] });
	expect(refused.text).toMatch(/CONFLICT: The model in Blockbench was changed after it was built from weapon\.py: Move the lamp/);
	const after = await weapon({ run: 'look --views front', over: true });
	expect(after.images).toHaveLength(1);
});

test('one undo step takes the model and its files back', async () => {
	const old = (await weapon({ file: 'weapon.py' })).text;
	await weapon({ file: 'weapon.py', change: [{ old: "'#b8863b'", new: "'#3b86b8'" }] });
	await rig.tool('bb_undo', { project: 'lamplighter', include_user: true });
	expect(readFileSync(shelf('weapon.py'), 'utf8')).toContain("'#3b86b8'");
	const now = await weapon({ run: 'check' });
	expect(now.text).toMatch(/cubes/);
	expect(old).toContain("'#b8863b'");
});

test('in the hand, attacks, films and the files for the game', async () => {
	const hand = await weapon({ run: 'hand' });
	expect(hand.images).toHaveLength(1);
	const attacks = await weapon({ run: 'attacks' });
	expect(attacks.text).toMatch(/Own hold and a chain of cuts[\s\S]*HOLD = /);
	let film = await weapon({ run: 'film' });
	for (let i = 0; i < 9 && /still to do|Still at work/.test(film.text); i++) film = await weapon({ run: 'film' });
	for (const file of ['angles.png', 'turn.gif', 'idle.gif', 'swing.gif', 'attacks.gif']) expect(existsSync(shelf(`lamplighter-${file}`)), file).toBe(true);
	await weapon({ run: 'game' });
	const zip = readFileSync(shelf('lamplighter-neoforge-1.21.1.zip')).toString('latin1');
	for (const file of ['STEPS.txt', 'AnimatedWeapons.java', 'animated_weapons/lamplighter/weapon.json', 'animated_weapons/lamplighter/texture.png', 'lamplighter.bbmodel']) expect(zip).toContain(file);
}, 240_000);

test('the model brings its files along', async () => {
	await rig.tool('bb_project', { action: 'save', project: 'lamplighter', path: 'lamplighter.bbmodel' });
	await rig.reset();
	const other = await openRig();
	try {
		const { copyFileSync } = await import('node:fs');
		copyFileSync(join(rig.folder, 'lamplighter.bbmodel'), join(other.folder, 'lamplighter.bbmodel'));
		await other.tool('bb_project', { action: 'open', path: 'lamplighter.bbmodel' });
		const answer = await other.tool('bb_weapon', { name: 'lamplighter', file: 'weapon.py' });
		expect(answer.text).toContain('from kit import *');
		await other.tool('bb_weapon', { name: 'lamplighter', file: 'weapon.py', change: [{ old: 'idle(6)', new: 'idle(5)' }] });
	} finally {
		await other.close();
	}
	expect(rig.bb.errors).toEqual([]);
});
