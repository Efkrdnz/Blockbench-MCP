import type { Animation } from '@bbmcp/contract';
import { fakeRunner } from '@bbmcp/server/testing';
import { describe, expect, test } from 'vitest';
import { analyse } from '../analyse.ts';
import { edit, otherSide, type Op } from '../edit.ts';
import feature from '../index.ts';
import { curveOf, playbackOf } from '../keys.ts';
import { clipOf, creature, key, motionOf, refOf } from './helpers.ts';

const model = creature();
const playback = playbackOf(model);
const bite = model.animations.find((a) => a.name.endsWith('bite'))!;
const idle = model.animations.find((a) => a.name.endsWith('idle'))!;
const head = refOf(model, 'head'), jaw = refOf(model, 'jaw'), body = refOf(model, 'body'), tail = refOf(model, 'tail');
const run = (clip: Animation, ops: Op[], length = clip.length, loop = clip.loop) => edit(model, clip, ops, { length, loop, playback });
const keysOf = (result: ReturnType<typeof run>, bone: string, channel = 'rotation') => result.tracks.find((t) => t.bone === bone && t.channel === channel)!.keys;

describe('bb_keys', () => {
	test('set changes one key and returns only that track', () => {
		const result = run(bite, [{ op: 'set', bones: ['head'], t: 6, v: [20, 5, 0], ease: 'easeOutCubic' }]);
		expect(result.tracks.map((t) => t.bone)).toEqual([head]);
		expect(keysOf(result, head)).toHaveLength(5);
		expect(keysOf(result, head)[1]).toEqual(key(6, [20, 5, 0], 'easeOutCubic'));
	});
	test('the first key of a bone does not bend it for the whole clip', () => {
		const once = run(bite, [{ op: 'set', bones: ['tail'], t: 9, v: [0, 14, 0] }]);
		expect(keysOf(once, tail).map((k) => [k.t, k.v[1]])).toEqual([[0, 0], [9, 14]]);
		expect(once.notes[0]).toMatch(/starts at rest/);
		const loop = run(idle, [{ op: 'set', bones: ['jaw'], t: 9, v: [-5, 0, 0] }]);
		expect(keysOf(loop, jaw).map((k) => k.t)).toEqual([0, 9, 40]);
		expect(keysOf(run(bite, [{ op: 'set', bones: ['tail'], t: 0, v: [0, 14, 0] }]), tail)).toHaveLength(1);
	});
	test('set with hold jumps on its tick', () => {
		const keys = keysOf(run(bite, [{ op: 'set', bones: ['head'], t: 9, v: [0, 0, 0], ease: 'hold' }]), head);
		expect(keys.find((k) => k.t === 9)).toMatchObject({ v: [-22, 0, 0], post: [0, 0, 0] });
	});
	test('shift in a one-shot clip keeps the rest pose at 0', () => {
		expect(keysOf(run(bite, [{ op: 'shift', bones: ['jaw'], by: 2 }]), jaw).map((k) => k.t)).toEqual([0, 9, 11]);
		expect(() => run(bite, [{ op: 'shift', bones: ['head'], from: 6, to: 6, by: 2 }])).toThrow(/two keys on tick 8/);
	});
	test('shift in a loop wraps around', () => {
		const keys = keysOf(run(idle, [{ op: 'shift', bones: ['tail'], by: 6 }]), tail);
		const [now, before] = [curveOf(keys), curveOf(idle.tracks.find((t) => t.bone === tail)!.keys)];
		for (let t = 6; t <= 40; t++) expect(now(t)[1]).toBeCloseTo(before(t - 6)[1], 0);
	});
	test('retime makes a stretch faster and the clip shorter', () => {
		const result = run(bite, [{ op: 'retime', from: 0, to: 6, ticks: 10 }]);
		expect(result.length).toBe(22);
		expect(keysOf(result, head).map((k) => k.t)).toEqual([0, 10, 12, 15, 22]);
	});
	test('scale and delete', () => {
		const result = run(bite, [{ op: 'scale', bones: ['head'], factor: 0.5 }, { op: 'delete', bones: ['jaw'] }]);
		expect(keysOf(result, head)[1].v).toEqual([7, 0, 0]);
		expect(keysOf(result, jaw)).toEqual([]);
		expect(() => run(bite, [{ op: 'delete', bones: ['tail'] }])).toThrow(/finds no keys/);
	});
	test('mirror copies to the other side, later', () => {
		const left = refOf(model, 'left_front_leg'), right = refOf(model, 'right_front_leg');
		const clip = clipOf([{ bone: left, channel: 'rotation', keys: [key(0, [0, 0, 0]), key(5, [20, 4, -6], 'easeInQuad'), key(12, [0, 0, 0])] }], 16, 'once');
		const result = run(clip, [{ op: 'mirror', bones: ['left_front_leg'], by: 2 }]);
		expect(keysOf(result, right)).toEqual([key(0, [0, 0, 0]), key(7, [20, -4, 6], 'easeInQuad'), key(14, [0, 0, 0])]);
		const flipped = run(clip, [{ op: 'mirror' }]);
		expect(keysOf(flipped, left)).toEqual([]);
		expect(keysOf(flipped, right)[1].v).toEqual([20, -4, 6]);
		expect(() => run(bite, [{ op: 'mirror', bones: ['head'] }])).toThrow(/neither left nor right/);
	});
	test('names of the other side', () => {
		expect(['left_arm', 'RightLeg', 'arm_l', 'L_ear', 'wing.R', 'leg_l2', 'LEFT_EYE', 'tail', 'lower', 'collar'].map(otherSide)).toEqual(['right_arm', 'LeftLeg', 'arm_r', 'R_ear', 'wing.L', 'leg_r2', 'RIGHT_EYE', null, null, null]);
	});
	test('keys behind the end are refused', () => {
		expect(() => run(bite, [{ op: 'set', bones: ['head'], t: 30, v: [0, 0, 0] }])).toThrow(/behind the end/);
	});
});

describe('bb_motion', () => {
	const look = (tracks: Animation['tracks'], length: number, loop: Animation['loop'] = 'once', name = 'clip', plan = {}) => {
		const clip = clipOf(tracks, length, loop, name);
		return analyse(model, clip, motionOf(model, clip), playback, plan).remarks.join('\n');
	};
	const robot = [body, head, jaw, tail].map((bone, i) => ({ bone, channel: 'rotation' as const, keys: [key(0, [0, 0, 0]), key(10, [25 + i, 0, 0]), key(20, [0, 0, 0])] }));
	test('a robot is recognised', () => {
		const said = look(robot, 20, 'once', 'attack.punch');
		expect(said).toMatch(/exactly the same ticks/);
		expect(said).toMatch(/extreme on the same tick/);
		expect(said).toMatch(/No fast part/);
		expect(said).toMatch(/without moving the other way/);
	});
	test('only an attack needs a wind-up and a fast part', () => {
		expect(look(robot, 20, 'once', 'misc.bow')).not.toMatch(/fast part|other way/);
		expect(look(robot, 20, 'once', 'misc.bow', { hit: { t: 10, bone: head } })).toMatch(/fast part/);
	});
	test('what hits is judged, not the quickest ear', () => {
		const slowTail = { bone: tail, channel: 'rotation' as const, keys: Array.from({ length: 19 }, (_, t) => key(t, [0, t % 2 ? 30 : 0, 0])) };
		expect(look([...bite.tracks.filter((track) => track.bone !== body), slowTail], 18, 'once', 'attack.bite')).not.toMatch(/fast part|strikes at/);
	});
	test('a strike that turns back half way', () => {
		const lunge = (...z: [number, number][]) => look([{ bone: body, channel: 'position', keys: z.map(([t, v]) => key(t, [0, 0, v])) }, ...bite.tracks.filter((track) => track.bone !== body)], 24, 'once', 'attack.bite');
		expect(lunge([0, 0], [4, 3], [8, -6.9], [10, -6], [12, -9], [24, 0])).toMatch(/Strikes twice: body.* until tick 8, drifts back 0.9 px until tick 10/);
		expect(lunge([0, 0], [4, 3], [12, -9], [24, 0])).not.toMatch(/twice/);
	});
	test('a bite with wind-up, blow and recovery passes; only its feet, which nobody planted, are reported', () => {
		const said = look(bite.tracks, 18, 'once', 'attack.bite').split('\n');
		expect(said, said.join('\n')).toHaveLength(1);
		expect(said[0]).toMatch(/front_leg.* slides on the floor/);
		expect(look(bite.tracks.filter((track) => track.bone !== body), 18, 'once', 'attack.bite')).toBe('');
	});
	test('a loop that jumps, a loop with a hitch', () => {
		expect(look([{ bone: tail, channel: 'rotation', keys: [key(0, [0, 0, 0]), key(20, [0, 8, 0])] }], 20, 'loop')).toMatch(/jumps by 8°/);
		expect(look([{ bone: tail, channel: 'rotation', keys: [key(0, [0, 0, 0]), key(10, [0, 30, 0], 'easeOutQuad'), key(20, [0, 0, 0], 'easeInQuad')] }], 20, 'loop')).toMatch(/hitch/);
		expect(look(idle.tracks, 40, 'loop')).toBe('');
	});
	test('a bone that is bent but never moves is mentioned', () => {
		const clip = clipOf([...idle.tracks, { bone: jaw, channel: 'rotation', keys: [key(0, [-12, 0, 0])] }], 40, 'loop');
		const report = analyse(model, clip, motionOf(model, clip), playback);
		expect(report.posed).toEqual([expect.stringContaining('jaw')]);
	});
	test('sliding, sinking and unplayable keys', () => {
		const slide = [{ bone: body, channel: 'position' as const, keys: [key(0, [0, 0, 0]), key(10, [0, 0, -5]), key(20, [0, 0, 0])] }];
		expect(look(slide, 20)).toMatch(/slides on the floor/);
		// A lunge takes its feet along, and nobody has to be told.
		expect(look([{ ...slide[0], keys: [key(0, [0, 0, 0]), key(4, [0, 0, -8]), key(14, [0, 0, 0])] }], 14)).not.toMatch(/slides/);
		expect(look(slide, 20, 'once', 'clip', { feet: model.bones.filter((b) => b.name.endsWith('leg')).map((b) => b.ref) })).not.toMatch(/slides/);
		expect(look([{ bone: refOf(model, 'root'), channel: 'position', keys: [key(0, [0, 0, 0]), key(10, [0, -2, 0]), key(20, [0, 0, 0])] }], 20)).toMatch(/Sinks into the floor: .* by 2 px/);
		expect(look([{ bone: refOf(model, 'root'), channel: 'position', keys: [key(0, [0, 9, 0]), key(10, [0, -2, 0]), key(20, [0, 9, 0])] }], 20, 'loop', 'animation.wyvern.fly')).not.toMatch(/Sinks|Floats/);
		expect(look([{ bone: tail, channel: 'rotation', keys: [{ ...key(0, [0, 5, 0]), interp: 'step' }, key(10, [0, 0, 0])] }], 20)).toMatch(/loses on export/);
	});
});

describe('tools', () => {
	const write = { 'animation.write': (params: any) => ({ refs: params.clips.map((c: any) => c.ref ?? 'new~000000') }) };
	test('bb_animate sends one write with whole tracks and refuses a taken name', async () => {
		const { run: call, bridge } = fakeRunner(feature, creature(), write);
		const input = { name: 'attack.nod', length: 14, poses: [{ t: 4, role: 'windup', bones: { head: { rot: [12, 0, 0] } } }, { t: 7, role: 'strike', bones: { head: { rot: [-25, 0, 0] } } }, { t: 14, role: 'recover', rest: true }] };
		await call('bb_animate', input);
		const writes = bridge.calls.filter((c) => c.method === 'animation.write');
		expect(writes).toHaveLength(1);
		expect((writes[0].params as any).clips[0]).toMatchObject({ name: 'attack.nod', length: 14, loop: 'once', clear: true, tracks: [{ bone: head, channel: 'rotation' }] });
		const taken = await call('bb_animate', { ...input, name: bite.name });
		expect(taken.error).toMatchObject({ code: 'BAD_INPUT' });
		expect(taken.error!.next).toMatch(/replace: true/);
	});
	const nod = { name: 'attack.nod', length: 14, poses: [{ t: 4, role: 'windup', bones: { head: { rot: [12, 0, 0] } } }, { t: 7, role: 'strike', hit: true, bones: { head: { rot: [-25, 0, 0] }, jaw: { rot: [-20, 0, 0] } } }, { t: 14, role: 'recover', rest: true }], waves: [{ bone: 'tail', axis: 'y', amount: 5 }] };
	/** A project in which `nod` was made before, with one track changed by hand since, or none. */
	async function madeBefore(change?: (track: Animation['tracks'][number]) => void) {
		const snapshot = creature();
		const first = fakeRunner(feature, snapshot, write);
		await first.run('bb_animate', nod);
		const [sent] = (first.bridge.calls.find((c) => c.method === 'animation.write')!.params as any).clips;
		const clip = clipOf(sent.tracks, 14, 'once', nod.name);
		const touched = clip.tracks.find((track) => track.bone === head)!;
		change?.(touched);
		snapshot.animations = [...snapshot.animations, clip];
		const again = fakeRunner(feature, snapshot, { ...write, 'animation.recipes': () => ({ recipes: { [clip.ref]: { ...sent.recipe, edited: change ? [{ bone: head, channel: 'rotation' }] : [] } } }) });
		return { ...again, clip, recipe: sent.recipe, sent: () => (again.bridge.calls.find((c) => c.method === 'animation.write')?.params as any)?.clips[0] };
	}
	const byHand = (track: Animation['tracks'][number]) => void (track.keys[1] = key(4, [30, 0, 0]));
	const trackOf = (clip: { tracks: Animation['tracks'] }, bone: string) => clip.tracks.find((track) => track.bone === bone);
	test('the recipe goes along with the keys', async () => {
		const { recipe } = await madeBefore();
		expect(recipe.hit).toEqual({ t: 7, bone: jaw });
		expect(Object.keys(recipe.input).sort()).toEqual(['poses', 'waves']);
	});
	test('a hit that names its bone stays with it, as a handle, and the answer says when it was guessed', async () => {
		const project = await madeBefore();
		const answer = await project.run('bb_animate', { name: nod.name, update: true, poses: [{ t: 7, hit: 'head' }] });
		expect(answer.text).toMatch(/lands on tick 7 \(0.35 s\) with head~b00002\. Deal/);
		const { recipe } = project.sent();
		expect(recipe.hit).toEqual({ t: 7, bone: head });
		expect(recipe.input.poses[1].hit).toBe(head);
		const again = await madeBefore();
		expect((await again.run('bb_animate', { name: nod.name, update: true, waves: [] })).text).toMatch(/with jaw~b00003 \(guessed, hit takes a bone name\)/);
	});
	test('an update needs only what is different', async () => {
		const project = await madeBefore();
		const answer = await project.run('bb_animate', { name: nod.name, update: true, poses: [{ t: 7, bones: { jaw: { rot: [-6, 0, 0], overshoot: 0 } } }, { t: 4, move_to: 5 }] });
		expect(answer.text).toMatch(/Recipe: pose t7 changed, pose t4 moved to t5/);
		const now = project.sent();
		expect(now).toMatchObject({ length: 14, loop: 'once' });
		expect(now.recipe.input.poses.map((p: any) => p.t)).toEqual([5, 7, 14]);
		expect(now.recipe.input.poses[1]).toMatchObject({ role: 'strike', hit: true, bones: { [head]: { rot: [-25, 0, 0] }, [jaw]: { rot: [-6, 0, 0] } } });
		expect(trackOf(now, tail)).toEqual(trackOf(project.clip, tail));
		expect(trackOf(now, head)).not.toEqual(trackOf(project.clip, head));
	});
	test('taking out a pose, a bone, a layer; and mistakes', async () => {
		const change = async (input: object) => {
			const project = await madeBefore();
			const { error } = await project.run('bb_animate', { name: nod.name, update: true, ...input });
			return { error, input: project.sent()?.recipe.input };
		};
		expect((await change({ poses: [{ t: 4, remove: true }] })).input.poses).toHaveLength(2);
		expect((await change({ poses: [{ t: 7, bones: { [jaw]: null } }] })).input.poses[1].bones).toEqual({ [head]: { rot: [-25, 0, 0] } });
		expect((await change({ waves: [] })).input.waves).toEqual([]);
		expect((await change({ poses: [{ t: 9, remove: true }] })).error?.next).toMatch(/t4 t7 t14/);
		const { run: call } = fakeRunner(feature, creature(), write);
		expect((await call('bb_animate', { name: bite.name, update: true })).error?.message).toMatch(/no recipe/);
		expect((await call('bb_animate', { name: 'x' })).error?.message).toMatch(/length/);
	});
	test('changes by hand stay when nothing else is asked of that track, otherwise somebody has to choose', async () => {
		const calm = { name: nod.name, update: true, waves: [{ bone: 'tail', axis: 'y', amount: 8 }] }, bolder = { name: nod.name, update: true, poses: [{ t: 7, bones: { head: { rot: [-40, 0, 0] } } }] };
		const free = await madeBefore(byHand);
		expect((await free.run('bb_animate', calm)).text).toMatch(/left as it was: head~b00002 rotation/);
		expect(trackOf(free.sent(), head)).toEqual(trackOf(free.clip, head));
		expect(free.sent().kept).toEqual([{ bone: head, channel: 'rotation' }]);

		const asks = await madeBefore(byHand);
		const { error } = await asks.run('bb_animate', bolder);
		expect(error).toMatchObject({ code: 'CONFLICT' });
		expect(error!.message).toMatch(/head~b00002 rotation/);
		expect(asks.sent()).toBeUndefined();
		const keeps = await madeBefore(byHand);
		await keeps.run('bb_animate', { ...bolder, edits: 'keep' });
		expect(trackOf(keeps.sent(), head)).toEqual(trackOf(keeps.clip, head));
		const drops = await madeBefore(byHand);
		expect((await drops.run('bb_animate', { ...bolder, edits: 'drop' })).text).toMatch(/dropped: head/);
		expect(Math.abs(curveOf(trackOf(drops.sent(), head)!.keys)(7)[0] + 40)).toBeLessThan(2.5);
		// Writing the whole recipe again is no different.
		const whole = await madeBefore(byHand);
		expect((await whole.run('bb_animate', { ...nod, replace: true, poses: [{ ...nod.poses[0], t: 3 }, ...nod.poses.slice(1)] })).error?.code).toBe('CONFLICT');
	});
	test('answers begin with what is wrong and stay short', async () => {
		const { run: call } = fakeRunner(feature, creature());
		const { text } = await call('bb_motion', { clip: bite.name });
		expect(text!.split('\n')[0]).toBe('Look at these:');
		expect(text).not.toMatch(/keys \d/);
		expect((await call('bb_motion', { clip: bite.name, detail: true })).text).toMatch(/jaw~b00003: .*keys 0 7 9/);
		expect((await call('bb_motion', { clip: bite.name, bones: ['head'] })).text).not.toMatch(/jaw~b00003: turns/);
		expect((await call('bb_motion', { clip: bite.name, recipe: true })).text).toMatch(/no recipe/);
	});
	test('wrong arguments are refused before anything is sent', async () => {
		const { run: call, bridge } = fakeRunner(feature, creature(), write);
		for (const bad of [{ name: 'x', length: 0 }, { name: 'x', length: 20.5 }, { name: 'x', length: 20, poses: [{ t: 3, bones: { head: { rot: [1, 2] } } }] }, { name: 'x', length: 20, walk: { gait: 'moonwalk' } }]) {
			expect((await call('bb_animate', bad)).error?.code).toBe('BAD_INPUT');
		}
		expect(bridge.calls.filter((c) => c.method === 'animation.write')).toHaveLength(0);
	});
	test('a clip cannot be cut shorter than keys nobody mentioned', async () => {
		const { run: call } = fakeRunner(feature, creature(), write);
		const answer = await call('bb_keys', { clip: bite.name, length: 10 });
		expect(answer.error).toMatchObject({ code: 'BAD_INPUT' });
		expect(answer.error!.next).toMatch(/delete/);
	});
	test('bb_motion lists every clip', async () => {
		const { run: call } = fakeRunner(feature, creature());
		const { text } = await call('bb_motion');
		expect(text).toMatch(/idle.*40 ticks, loop/);
		expect(text).toMatch(/bite.*18 ticks, once/);
		const detail = await call('bb_motion', { clip: 'animation.creature.idle', bones: ['tail'], to: 4 });
		expect(detail.text).toMatch(/tail~b00008 rot: t0 /);
	});
});
