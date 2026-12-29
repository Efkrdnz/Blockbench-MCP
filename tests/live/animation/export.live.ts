import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Motion, Snapshot, Vec3 } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { easing } from '../../../packages/server/features/animation/easing.ts';
import { openRig, type Rig } from '../harness/rig.ts';
import { BRUTE_CLIPS, FOX_CLIPS } from './clips.ts';
import { film } from './film.mjs';
import { geckoPlayer, vanillaPlayer, type Channel, type Player } from './players.ts';
import { BRUTE, FOX } from './rigs.ts';

/** Clips made with our tools, exported by bb_export, played by small players that follow the games' own rules, and by Blockbench after an import. */
let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache', { recursive: true });
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

const snapshot = async () => (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
const motion = async (name: string, step = 0.5) => (await rig.plugin('core.motion', { animations: [name], step })).result.motion[0] as Motion;

/** Largest difference between Blockbench's own poses and a player, per channel. */
function compare(model: Snapshot, shown: Motion, player: Player): Record<Channel, number> {
	const worst = { rotation: 0, position: 0, scale: 0 };
	for (const frame of shown.frames) {
		// At a jump and on the last frame of a loop both sides are right in their own way.
		if (player.loop && frame.t >= player.length) continue;
		for (const bone of model.bones) {
			const pose = frame.bones[bone.ref];
			const base = model.bones.find((b) => b.ref === bone.parent)?.pivot ?? [0, 0, 0];
			const seen: Record<Channel, Vec3> = {
				rotation: (pose?.rotation ?? bone.rotation).map((v, i) => v - bone.rotation[i]) as Vec3,
				position: pose ? (pose.position.map((v, i) => v + base[i] - bone.pivot[i]) as Vec3) : [0, 0, 0],
				scale: pose?.scale ?? [1, 1, 1],
			};
			for (const channel of ['rotation', 'position', 'scale'] as const) {
				const played = player.at(bone.name, channel, frame.t) ?? (channel === 'scale' ? [1, 1, 1] : [0, 0, 0]);
				played.forEach((v, i) => (worst[channel] = Math.max(worst[channel], Math.abs(v - seen[channel][i]))));
			}
		}
	}
	return worst;
}
/** What bb_export writes for one Minecraft version: the only file of that kind. */
const exported = async (minecraft: string, ending: RegExp): Promise<string> => {
	const { name } = (await snapshot()).project, folder = `out-${name}-${minecraft}`;
	await rig.tool('bb_export', { folder, mod_id: 'zoo', minecraft, mappings: 'mojmap', package: 'zoo.client' });
	const found = (readdirSync(join(rig.folder, folder), { recursive: true }) as string[]).filter((name) => ending.test(name));
	expect(found).toHaveLength(1);
	return readFileSync(join(rig.folder, folder, found[0]), 'utf8');
};
const picture = async (clip: string, file: string, options: object) => writeFileSync(`.cache/${file}.png`, Buffer.from((await film(rig.bb, clip, options)) as string, 'base64'));

test('every easing means the same here and in Blockbench', async () => {
	const names = ['Quad', 'Cubic', 'Quart', 'Quint', 'Sine', 'Expo', 'Circ', 'Back', 'Elastic', 'Bounce'].flatMap((n) => [`easeIn${n}`, `easeOut${n}`, `easeInOut${n}`]);
	await rig.tool('bb_project', { action: 'new', name: 'easings', target: 'geckolib4.entity' });
	await rig.tool('bb_build', { label: 'bones', bones: names.map((name) => ({ name, pivot: [0, 0, 0] })) });
	await rig.user('Clip', () => void new (window as any).Animation({ name: 'all', length: 1, loop: 'once' }).add(false));
	await rig.tool('bb_motion', { clip: 'all' });
	await rig.tool('bb_keys', { clip: 'all', ops: names.flatMap((name) => [{ op: 'set', bones: [name], t: 0, v: [0, 0, 0] }, { op: 'set', bones: [name], t: 20, v: [100, 0, 0], ease: name }]) });
	const { frames } = await motion('all', 1);
	const model = await snapshot();
	for (const { name, ref } of model.bones) for (const { t, bones } of frames.slice(1, -1)) expect((bones[ref]?.rotation[0] ?? 0) / 100, `${name} at ${t}`).toBeCloseTo(easing(name)(t / 20), 3);
});

test('GeckoLib: idle, walk and bite survive export, import and the rules of the game', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'fox', target: 'geckolib4.entity', texture_size: [64, 64] });
	await rig.tool('bb_build', FOX);
	for (const clip of FOX_CLIPS) {
		const { text } = await rig.tool('bb_animate', clip);
		// The tool's own measurement has nothing to complain about in the clips we show around.
		expect(text, text).toContain('Nothing stands out.');
	}
	const model = await snapshot();
	const names = FOX_CLIPS.map((clip) => clip.name);
	await rig.tool('bb_texture', { action: 'create' });
	const files = Object.fromEntries(await Promise.all(['1.20.1', '1.21.1'].map(async (version) => [version, JSON.parse(await exported(version, /\.animation\.json$/))])));
	for (const version of ['1.20.1', '1.21.1'] as const) for (const { name, length, loop } of FOX_CLIPS) {
		const file = files[version], player = geckoPlayer(file, name, version);
		expect([player.length, player.loop]).toEqual([length, loop === 'loop']);
		// A fifth of a tick: the game draws between ticks, and there a wrong curve shows first.
		const off = compare(model, await motion(name, 0.2), player);
		expect(off.rotation, `${name} on ${version}`).toBeLessThan(0.07);
		expect(off.position, `${name} on ${version}`).toBeLessThan(0.01);
	}
	// Out through Blockbench's own export and back in.
	const file = (await rig.bb.eval((names: string[]) => JSON.parse(JSON.stringify((Animator as any).buildFile(undefined, names))), names)) as any;
	const again = (await rig.bb.eval((content: string) => (Animator as any).loadFile({ path: '', content }).map((a: any) => a.name), JSON.stringify(file))) as string[];
	expect(again).toHaveLength(3);
	// In a blow smooth and straight keys meet, and its import makes both smooth. Our export goes to the game, not back.
	for (const [i, name] of names.entries()) {
		if (name === 'attack.bite') continue;
		const [before, after] = [await motion(name), await motion(again[i])];
		for (const [f, frame] of before.frames.entries()) {
			for (const [ref, pose] of Object.entries(frame.bones)) after.frames[f].bones[ref]?.rotation.forEach((v, k) => expect(v, `${name} ${ref} t${frame.t}`).toBeCloseTo(pose.rotation[k], 0));
			expect(Object.keys(after.frames[f].bones)).toEqual(Object.keys(frame.bones));
		}
	}
	await picture('misc.idle', 'anim-fox-idle', { ticks: [0, 8, 16, 24, 26, 29, 40, 52, 54, 62], yaw: 40, pitch: 15, size: 240, columns: 5, zoom: 1.3 });
	await picture('move.walk', 'anim-fox-walk', { ticks: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18], size: 240, columns: 5, zoom: 1.3 });
	await picture('attack.bite', 'anim-fox-bite', { ticks: [0, 3, 5, 8, 9, 10, 11, 12, 13, 15, 16, 18, 20, 21, 22], size: 240, columns: 5, zoom: 1.2 });
});

test('vanilla: idle, walk and smash in the exported Java move as shown', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'brute', target: 'vanilla_entity.1_21_1', texture_size: [96, 64] });
	await rig.tool('bb_build', BRUTE);
	for (const clip of BRUTE_CLIPS) {
		const { text } = await rig.tool('bb_animate', clip);
		expect(text, text).toContain('Nothing stands out.');
	}
	const model = await snapshot();
	await rig.tool('bb_texture', { action: 'create' });
	const java = await exported('1.21.1', /Animations\.java$/);
	for (const { name, length, loop } of BRUTE_CLIPS) {
		const player = vanillaPlayer(java, name);
		expect([player.length, player.loop]).toEqual([length, loop === 'loop']);
		expect(player.bones.length).toBeGreaterThan(5);
		const off = compare(model, await motion(name, 0.2), player);
		expect(off.rotation, name).toBeLessThan(0.05);
		expect(off.position, name).toBeLessThan(0.01);
	}
	await picture('IDLE', 'anim-brute-idle', { ticks: [0, 15, 30, 40, 55, 70], size: 240, columns: 6, yaw: 25, pitch: 10, zoom: 1.2 });
	await picture('WALK', 'anim-brute-walk', { ticks: [0, 3, 6, 9, 12, 16, 19, 22, 25, 28], size: 240, columns: 5, zoom: 1.3 });
	await picture('WALK', 'anim-brute-walk-front', { ticks: [0, 4, 8, 12, 16, 20, 24, 28], size: 240, columns: 8, yaw: 0, zoom: 1.2 });
	await picture('SMASH', 'anim-brute-smash', { ticks: [0, 4, 8, 12, 15, 16, 17, 18, 19, 20, 22, 25, 28, 32, 36], size: 240, columns: 5 });
});

test('steps, bezier, splines and Molang of the user leave the editor as they looked, once baked', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'mixed', target: 'geckolib4.entity' });
	await rig.tool('bb_build', { label: 'bones', bones: ['a', 'b', 'c', 'd'].map((name) => ({ name, pivot: [0, 0, 0] })), cubes: [{ name: 'box', bone: 'a', from: [0, 0, 0], size: [2, 2, 2] }] });
	await rig.tool('bb_texture', { action: 'create' });
	await rig.user('Clip', () => {
		const clip = new (window as any).Animation({ name: 'mixed', length: 1.5, loop: 'loop' }).add(false);
		const put = (bone: string, interpolation: string, values: number[], extra = {}) =>
			values.forEach((x, i) => clip.getBoneAnimator(Group.all.find((g) => g.name === bone)).addKeyframe({ channel: 'rotation', time: (i * 1.5) / (values.length - 1), interpolation, data_points: [{ x, y: 0, z: 0 }], ...extra }));
		put('a', 'step', [0, 30, -20, 0]);
		put('b', 'catmullrom', [0, 30, -20, 0]);
		put('c', 'bezier', [0, 40, 0], { bezier_right_time: [0.3, 0.3, 0.3], bezier_right_value: [25, 0, 0], bezier_left_time: [-0.2, -0.2, -0.2], bezier_left_value: [-10, 0, 0] });
		put('d', 'linear', [0]);
		clip.getBoneAnimator(Group.all.find((g) => g.name === 'd')).rotation[0].data_points[0].x = 'math.sin(query.anim_time * 240) * 10';
	});
	const said = (await rig.tool('bb_motion', { clip: 'mixed' })).text;
	expect(said).toMatch(/loses on export/);
	const jumps = [10, 20, 30];
	const before = await motion('mixed');
	await rig.tool('bb_keys', { clip: 'mixed', ops: [{ op: 'bake', bones: ['a', 'b', 'c'] }] });
	const after = await motion('mixed');
	for (const [i, frame] of before.frames.entries()) {
		// On the tick itself Blockbench shows the old value of a key with two values, and a step the new one. The game draws in between.
		if (frame.t % 1 || jumps.includes(frame.t)) continue;
		for (const [ref, pose] of Object.entries(frame.bones)) expect(after.frames[i].bones[ref]?.rotation[0] ?? 0, `${ref} t${frame.t}`).toBeCloseTo(pose.rotation[0], -0.3);
	}
	const file = JSON.parse(await exported('1.21.1', /\.animation\.json$/));
	expect(JSON.stringify(file.animations.mixed.bones.d.rotation)).toContain('math.sin');
	delete file.animations.mixed.bones.d;
	const model = await snapshot();
	model.bones = model.bones.filter((bone) => bone.name !== 'd');
	const player = geckoPlayer(file, 'mixed');
	const steps = { ...after, frames: after.frames.filter((frame) => !jumps.includes(frame.t)) };
	expect(compare(model, steps, player).rotation).toBeLessThan(0.1);
	expect((await rig.tool('bb_motion', { clip: 'mixed' })).text).not.toMatch(/loses on export/);
});
