import type { Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(async () => {
	await rig.reset();
	await rig.open('creature');
	await rig.tool('bb_context');
});

/** The clips straight out of Blockbench: keys, lengths, grids, and tracks that are empty. */
const clips = () =>
	rig.bb.eval(() =>
		(window as any).Animation.all.map((a: any) => ({
			name: a.name, length: Math.round(a.length * 1e4) / 1e4, loop: a.loop, snapping: a.snapping,
			keys: Object.values<any>(a.animators).flatMap((n) => n.keyframes.map((k: any) => [n.name, k.channel, Math.round(k.time * 1e4) / 1e4, k.interpolation, k.easing ?? null, k.data_points.map((p: any) => [p.x, p.y, p.z].map(Number))].flat(1).join(' '))).sort(),
		})),
	) as Promise<{ name: string; length: number; loop: string; snapping: number; keys: string[] }[]>;
const history = () => rig.bb.eval(() => (Undo as any).history.slice(0, (Undo as any).index).map((e: any) => e.action)) as Promise<string[]>;
const snapshot = async () => (await rig.plugin('core.snapshot')).result.snapshot as Snapshot;
const [IDLE, BITE] = ['animation.creature.idle', 'animation.creature.bite'];
const nod = (extra = {}) => ({
	name: 'misc.nod', length: 24,
	poses: [{ t: 5, role: 'windup', bones: { head: { rot: [12, 0, 0] }, body: { rot: [3, 0, 0] } } }, { t: 8, role: 'strike', bones: { head: { rot: [-24, 0, 0] }, body: { rot: [-5, 0, 0], pos: [0, -0.5, 0] } } }, { t: 24, role: 'recover', rest: true }],
	drag: [{ bones: ['tail'] }],
	...extra,
});

test('one call is one undo step: a new clip, a rework, small edits and a removal go back and forth exactly', async () => {
	const states = [await clips()];
	const steps: [string, object][] = [
		['bb_animate', nod()],
		// Longer than before, with other bones: Blockbench alone would keep the length and the extra keys.
		['bb_animate', { name: BITE, replace: true, length: 40, loop: 'hold', poses: [{ t: 10, bones: { tail: { rot: [0, 30, 0] }, right_back_leg: { rot: [20, 0, 0] } } }, { t: 40, bones: { tail: { rot: [0, 0, 0] } } }] }],
		['bb_keys', { clip: IDLE, ops: [{ op: 'shift', bones: ['tail'], by: 5 }, { op: 'set', bones: ['jaw'], t: 10, v: [-8, 0, 0], ease: 'easeOutSine' }], length: 60 }],
		['bb_keys', { clip: 'misc.nod', ops: [{ op: 'retime', from: 0, to: 5, ticks: 2 }], rename: 'misc.quick_nod' }],
		['bb_keys', { clip: IDLE, duplicate_as: 'misc.calm', ops: [{ op: 'scale', factor: 0.5 }] }],
		['bb_keys', { clip: BITE, remove: true }],
	];
	const before = await history();
	for (const [tool, input] of steps) {
		await rig.tool(tool, input as Record<string, unknown>);
		states.push(await clips());
	}
	expect((await history()).slice(before.length)).toEqual(['AI: Animate misc.nod', `AI: Rework ${BITE}`, `AI: Change ${IDLE}`, 'AI: Change misc.nod', `AI: Copy ${IDLE}`, `AI: Delete ${BITE}`]);
	expect(states[2].find((c) => c.name === BITE)!.length).toBe(2);
	expect(states[4].find((c) => c.name === 'misc.quick_nod')!.length).toBe(1.05);

	const sorted = (list: Awaited<ReturnType<typeof clips>>) => [...list].sort((a, b) => a.name.localeCompare(b.name));
	for (let round = 0; round < 2; round++) {
		for (let i = steps.length; i > 0; i--) {
			// Ctrl+Z by the user, not our tool.
			await rig.bb.eval(() => void (Undo as any).undo());
			expect(sorted(await clips()), `undo of step ${i}`).toEqual(sorted(states[i - 1]));
		}
		for (let i = 1; i <= steps.length; i++) {
			await rig.bb.eval(() => void (Undo as any).redo());
			expect(sorted(await clips()), `redo of step ${i}`).toEqual(sorted(states[i]));
		}
	}
});

test('undo also repairs the steps of the user', async () => {
	const before = await clips();
	await rig.user('Longer', () => {
		const clip = (window as any).Animation.all[1];
		clip.getBoneAnimator(Group.all.find((g) => g.name === 'left_back_leg')).addKeyframe({ channel: 'rotation', time: 2.5, data_points: [{ x: 9, y: 0, z: 0 }] });
		clip.setLength(3);
	});
	expect(await clips()).not.toEqual(before);
	await rig.bb.eval(() => void (Undo as any).undo());
	expect(await clips()).toEqual(before);
});

test('keys the user moved are not overwritten by an old plan, and edits elsewhere keep them', async () => {
	await rig.tool('bb_motion', { clip: BITE });
	await rig.user('Drag keyframe', () => {
		const head = Object.values<any>((window as any).Animation.all[1].animators).find((a) => a.name === 'head');
		head.rotation[2].time = 0.45;
		head.rotation[2].data_points[0].x = -31;
	});
	const refused = await rig.attempt('bb_animate', nod({ name: BITE, replace: true }));
	expect(refused.envelope.error?.code).toBe('CONFLICT');
	expect(refused.text).toMatch(/THE USER EDITED/);
	const now = await clips();
	expect(now[1].keys).toContain('head rotation 0.45 linear easeInCubic -31,0,0');
	// The answer above told the AI. From here on it works around the user's key.
	await rig.tool('bb_keys', { clip: BITE, ops: [{ op: 'shift', bones: ['jaw'], by: 1 }] });
	const after = await clips();
	expect(after[1].keys.filter((k) => k.startsWith('head'))).toEqual(now[1].keys.filter((k) => k.startsWith('head')));
	expect(after[1].keys.filter((k) => k.startsWith('jaw'))).not.toEqual(now[1].keys.filter((k) => k.startsWith('jaw')));
});

test('a refused change leaves nothing behind, length included', async () => {
	const before = await clips();
	const steps = (await history()).length;
	await rig.bb.eval(() => (window as any).__bbmcp.setLocks([(window as any).Animation.all[1].uuid]));
	const locked = await rig.attempt('bb_animate', nod({ name: BITE, replace: true, length: 60 }));
	expect(locked.envelope.error?.code).toBe('LOCKED');
	expect(await clips()).toEqual(before);
	await rig.bb.eval(() => (window as any).__bbmcp.setLocks([]));
	await expect(rig.plugin('animation.write', { label: 'bad', clips: [{ name: 'x', length: 10, tracks: [{ bone: 'head', channel: 'rotation', keys: [{ t: 3, v: [null, 0, 0], interp: 'linear' }] }] }] })).rejects.toThrow(/valid time or value/);
	expect(await clips()).toEqual(before);
	expect((await history()).length).toBe(steps);
});

test('the user keeps their view: mode, selected clip, playhead and pose', async () => {
	await rig.bb.eval(() => {
		Modes.options.animate.select();
		(window as any).Animation.all[0].select();
		Timeline.setTime(0.7);
		Animator.preview();
	});
	const view = () => rig.bb.eval(() => ({ mode: Modes.selected.id, clip: (window as any).Animation.selected?.name, time: Timeline.time, tail: Group.all.find((g) => g.name === 'tail')!.mesh.rotation.y, playing: Timeline.playing, bone: Group.first_selected?.name ?? null }));
	const before = await view();
	await rig.tool('bb_animate', nod());
	await rig.tool('bb_keys', { clip: BITE, ops: [{ op: 'scale', bones: ['head'], factor: 1.2 }] });
	await rig.tool('bb_motion', {});
	expect(await view()).toEqual(before);
	// The clip on screen changes under the playhead, and nothing else does.
	await rig.tool('bb_keys', { clip: IDLE, ops: [{ op: 'scale', bones: ['tail'], factor: 2 }] });
	const { tail, ...rest } = await view();
	const { tail: was, ...same } = before;
	expect(rest).toEqual(same);
	expect(tail).toBeCloseTo(was * 2, 1);
	await rig.bb.eval(() => Modes.options.edit.select());
});

test('keys leave the editor on game ticks, also in a clip that was set to 24 per second', async () => {
	await rig.user('Clip', () => {
		const clip = new (window as any).Animation({ name: 'old', length: 1, snapping: 24 }).add(false);
		clip.getBoneAnimator(Group.all.find((g) => g.name === 'head')).addKeyframe({ channel: 'rotation', time: 1 / 24, data_points: [{ x: 5, y: 0, z: 0 }] });
	});
	await rig.tool('bb_motion', { clip: 'old' });
	await rig.tool('bb_keys', { clip: 'old', ops: [{ op: 'set', bones: ['jaw'], t: 1, v: [-9, 0, 0] }, { op: 'set', bones: ['jaw'], t: 13, v: [0, 0, 0] }] });
	const times = (await rig.bb.eval(() => {
		const { bones } = (Animator as any).buildFile(undefined, ['old']).animations.old;
		return { jaw: Object.keys(bones.jaw.rotation).map(Number), grid: (window as any).Animation.all.find((a: any) => a.name === 'old').snapping };
	})) as { jaw: number[]; grid: number };
	expect(times).toEqual({ jaw: [0, 0.05, 0.65], grid: 120 });
});

test('Molang, sounds and markers survive an edit', async () => {
	await rig.user('Extras', () => {
		const clip = (window as any).Animation.all[0];
		clip.getBoneAnimator(Group.all.find((g) => g.name === 'jaw')).addKeyframe({ channel: 'rotation', time: 0, data_points: [{ x: 'math.sin(query.anim_time * 180) * 3', y: 0, z: 0 }] });
		const { EffectAnimator } = window as any;
		clip.animators.effects = new EffectAnimator(clip);
		clip.animators.effects.addKeyframe({ channel: 'sound', time: 0.4, data_points: [{ effect: 'mob.frog.ambient' }] });
	});
	await rig.tool('bb_motion', { clip: IDLE });
	await rig.tool('bb_animate', { name: IDLE, replace: true, length: 40, loop: 'loop', waves: [{ bone: 'jaw', axis: 'x', amount: -4, molang: true }, { bone: 'head', axis: 'y', amount: 5 }] });
	const idle = (await snapshot()).animations.find((a) => a.name === IDLE)!;
	expect(idle.effects).toEqual([{ t: 8, channel: 'sound', value: 'mob.frog.ambient' }]);
	expect(idle.tracks.find((t) => t.bone.startsWith('jaw'))!.keys[0].v[0]).toBe('math.sin(query.anim_time * 180) * -4');
	const refused = await rig.attempt('bb_keys', { clip: IDLE, ops: [{ op: 'bake', bones: ['jaw'] }] });
	expect(refused.text).toMatch(/written in Molang/);
	expect(rig.bb.dialogs).toEqual([]);
});

test('a clip remembers its recipe: updates, edits by hand, undo, rename and the saved file', async () => {
	const track = async (bone: string) => (await clips()).find((c) => c.name === 'misc.nod')!.keys.filter((key) => key.startsWith(`${bone} rotation`));
	await rig.tool('bb_animate', nod());
	const first = await clips();
	// The same recipe again changes no key.
	await rig.tool('bb_animate', { name: 'misc.nod', update: true });
	expect(await clips()).toEqual(first);

	const steps = (await history()).length;
	const tail = await track('tail'), head = await track('head');
	expect((await rig.tool('bb_animate', { name: 'misc.nod', update: true, poses: [{ t: 8, bones: { head: { rot: [-30, 0, 0] } } }] })).text).toMatch(/pose t8 changed/);
	expect((await history()).length).toBe(steps + 1);
	expect(await track('tail')).toEqual(tail);
	expect(await track('head')).not.toEqual(head);

	// Undo takes back the keys. The recipe that belongs to them is found again, so nothing counts as changed by hand.
	await rig.bb.eval(() => void (Undo as any).undo());
	expect(await track('head')).toEqual(head);
	const recipe = (await rig.tool('bb_motion', { clip: 'misc.nod', recipe: true })).text;
	expect(recipe).toMatch(/Recipe: .*"head~\w+":\{"rot":\[-24,0,0\]/);
	expect(recipe).not.toMatch(/by hand/);

	// The user moves a key and renames the bone. The AI hears about it, then works on something else, then on that very track.
	await rig.user('Drag keyframe', () => {
		const group = Group.all.find((g) => g.name === 'head')!;
		(window as any).Animation.all.find((a: any) => a.name === 'misc.nod').getBoneAnimator(group).rotation[1].data_points[0].x = 17;
		group.name = 'skull_bone';
	});
	expect((await rig.tool('bb_motion', { clip: 'misc.nod', recipe: true })).text).toMatch(/by hand since: skull_bone~\w+ rotation/);
	expect((await rig.tool('bb_animate', { name: 'misc.nod', update: true, drag: [] })).text).toMatch(/left as it was: skull_bone~\w+ rotation/);
	await rig.user('Name', () => void (Group.all.find((g) => g.name === 'skull_bone')!.name = 'head'));
	await rig.tool('bb_context');
	const mine = await track('head');
	expect((await rig.tool('bb_animate', { name: 'misc.nod', update: true, drag: [{ bones: ['tail'], lag: 4 }] })).text).toMatch(/left as it was: head~\w+ rotation/);
	expect(await track('head')).toEqual(mine);
	const asks = await rig.attempt('bb_animate', { name: 'misc.nod', update: true, poses: [{ t: 8, bones: { head: { rot: [-12, 0, 0] } } }] });
	expect(asks.envelope.error).toMatchObject({ code: 'CONFLICT' });
	expect(await track('head')).toEqual(mine);
	await rig.tool('bb_animate', { name: 'misc.nod', update: true, edits: 'drop', poses: [{ t: 8, bones: { head: { rot: [-12, 0, 0] } } }] });
	expect(await track('head')).not.toEqual(mine);

	// It lives in the .bbmodel, one entry per clip, and goes when the clip goes.
	const notes = () => rig.bb.eval(() => Object.values((Project as any).bbmcp.ext.animation.recipes).map((list: any) => list.length)) as Promise<number[]>;
	expect(await notes()).toEqual([3]);
	await rig.tool('bb_keys', { clip: 'misc.nod', remove: true });
	await rig.tool('bb_animate', nod({ name: 'misc.other' }));
	expect(await notes()).toEqual([1]);
});

test('a block model says why it cannot move', async () => {
	await rig.reset();
	await rig.open('block');
	expect((await rig.attempt('bb_animate', { name: 'x', length: 10, waves: [{ bone: 'cage', axis: 'y', amount: 5 }] })).envelope.error).toMatchObject({ code: 'TARGET_LIMIT' });
});
