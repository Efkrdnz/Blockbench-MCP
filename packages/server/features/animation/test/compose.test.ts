import { apply, subtract, TARGETS, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { BRUTE, FOX } from '../../../../../tests/live/animation/rigs.ts';
import { compose, cycleOf, type Composed, type PoseInput } from '../compose.ts';
import { legOf } from '../feet.ts';
import { curveOf, playbackOf } from '../keys.ts';
import { length, Rig } from '../space.ts';
import { built, clipInput, creature, player, refOf } from './helpers.ts';

const fox = () => built(FOX);
const brute = () => built(BRUTE, 'modded_entity');
const make = (snapshot: Snapshot, input: Parameters<typeof clipInput>[0]) => compose(clipInput(input), snapshot, playbackOf(snapshot));
const keysOf = (made: Composed, bone: Ref, channel = 'rotation') => made.tracks.find((t) => t.bone === bone && t.channel === channel)?.keys ?? [];
const at = (made: Composed, bone: Ref, t: number) => curveOf(keysOf(made, bone))(t);
const ticksOf = (made: Composed, bone: Ref) => keysOf(made, bone).map((k) => k.t);

/** Where a foot is and how low its box reaches, from the finished keys. */
function footprint(snapshot: Snapshot, made: Composed, name: string, loop: 'once' | 'loop') {
	const rig = new Rig(snapshot);
	const leg = legOf(rig, refOf(snapshot, name))!;
	const play = player(made.tracks, loop);
	return (t: number) => {
		const world = rig.world(leg.foot[0].parent, play(t));
		return { at: apply(world, leg.sole), low: Math.min(...leg.foot.flatMap((cube) => rig.corners(cube).map((p) => apply(world, p)[1]))) - leg.floor };
	};
}

describe('poses', () => {
	const swing: PoseInput[] = [
		{ t: 6, role: 'windup', bones: { body: { rot: [0, 10, 0] }, head: { rot: [15, 0, 0] }, jaw: { rot: [-30, 0, 0] } } },
		{ t: 9, role: 'strike', hit: true, bones: { body: { rot: [0, -10, 0] }, head: { rot: [-20, 0, 0] }, jaw: { rot: [2, 0, 0] } } },
		{ t: 20, role: 'recover', rest: true },
	];
	test('without overlap everything arrives together, with overlap the body leads and the tip hits on the tick', () => {
		const model = creature();
		const [body, head, jaw] = ['body', 'head', 'jaw'].map((name) => refOf(model, name));
		const stiff = make(model, { poses: swing });
		const turns = (made: Composed, bone: Ref, axis: number) => { const curve = curveOf(keysOf(made, bone)), list = Array.from({ length: 81 }, (_, i) => curve(i / 4)[axis]); return list.indexOf(Math.max(...list)) / 4; };
		const wound = (made: Composed) => [turns(made, body, 1), turns(made, head, 0), 0];
		expect(wound(stiff).slice(0, 2)).toEqual([6, 6]);
		const loose = make(model, { poses: swing, overlap: 1 });
		const [first, then] = wound(loose);
		expect(first).toBeLessThanOrEqual(then);
		expect(then).toBeLessThan(6);
		expect(at(loose, jaw, 9)[0]).toBeCloseTo(2, 0);
		// The jaw still travels fast one tick before the blow and is stopped by it.
		expect(at(loose, jaw, 9)[0] - at(loose, jaw, 8)[0]).toBeGreaterThan(3 * Math.abs(at(loose, jaw, 10)[0] - at(loose, jaw, 9)[0]));
		expect(loose.hit).toMatchObject({ t: 9 });
	});
	test('a blow stops on its tick, eases off from there without a dead stop, and the clip ends at rest', () => {
		const model = creature(), head = refOf(model, 'head'), made = make(model, { poses: swing, overlap: 1 });
		const x = Array.from({ length: 21 }, (_, t) => at(made, head, t)[0]), pace = x.slice(1).map((v, i) => Math.abs(v - x[i]));
		expect(Math.min(...x)).toBeLessThan(-19);
		// Fast in, slow out, and never still in between.
		expect(Math.max(...pace)).toBe(Math.max(...pace.slice(5, 9)));
		for (let t = 9; t < 15; t++) expect(pace[t], `tick ${t}`).toBeGreaterThan(0.3);
		expect(x[20]).toBe(0);
		expect(Math.abs(x[19])).toBeLessThan(1);
	});
	test('machines: no overlap leaves the poses and their easings as they are written', () => {
		const keys = keysOf(make(creature(), { poses: swing }), refOf(creature(), 'head'));
		expect(keys.find(({ t }) => t === 9)).toMatchObject({ v: [-20, 0, 0] });
		expect(keys).toHaveLength(5);
	});
	test('overshoot is modest, can be set for one bone, and gives way to a pose that goes on', () => {
		const model = creature(), head = refOf(model, 'head'), jaw = refOf(model, 'jaw');
		const far = (poses: PoseInput[], bone = head) => Math.min(...keysOf(make(model, { poses }), bone).map((k) => k.v[0] as number));
		const rest: PoseInput = { t: 20, role: 'recover', rest: true, overshoot: 0 };
		expect(far([{ t: 6, role: 'strike', bones: { head: { rot: [-150, 0, 0] } } }, rest])).toBeCloseTo(-154, 1);
		expect(far([{ t: 6, role: 'strike', overshoot: 0.1, bones: { head: { rot: [-100, 0, 0] } } }, rest])).toBeCloseTo(-110, 1);
		const both = [{ t: 6, role: 'strike', bones: { head: { rot: [-20, 0, 0] }, jaw: { rot: [-20, 0, 0], overshoot: 0 } } }, rest] as PoseInput[];
		expect([far(both), far(both, jaw)]).toEqual([-21.6, -20]);
		expect(far([{ t: 6, role: 'strike', bones: { head: { rot: [-20, 0, 0] } } }, { t: 9, role: 'follow', bones: { head: { rot: [-22, 0, 0] } } }, rest])).toBe(-22);
	});
	test('strike poses in a row are one movement that only gets faster', () => {
		const model = creature(), body = refOf(model, 'body'), at = (t: number, z: number, more = {}): PoseInput => ({ t, role: 'strike', bones: { body: { pos: [0, 0, z] } }, ...more });
		const clip = (...poses: PoseInput[]) => make(model, { length: 30, poses: [{ t: 8, role: 'windup', bones: { body: { pos: [0, 0, 3] } } }, ...poses, { t: 30, role: 'recover', rest: true }] });
		const speeds = (made: Composed) => { const curve = curveOf(keysOf(made, body, 'position')); return Array.from({ length: 8 }, (_, i) => curve(8 + i)[2] - curve(9 + i)[2]); };
		const lunge = clip(at(12, -6), at(16, -9, { hit: true, overshoot: 0 }));
		const steps = speeds(lunge);
		for (const [i, step] of steps.entries()) if (i) expect(step, `tick ${9 + i}`).toBeGreaterThan(steps[i - 1] - 0.35);
		expect(Math.min(...steps)).toBeGreaterThan(0);
		expect(curveOf(keysOf(lunge, body, 'position'))(16)[2]).toBe(-9);
		expect(lunge.snapped).toEqual([expect.objectContaining({ ref: body, asked: 12 })]);
		// A point that fits an accelerating movement keeps its tick.
		const fits = clip(at(12, 0.5), at(16, -9, { hit: true, overshoot: 0 }));
		expect(curveOf(keysOf(fits, body, 'position'))(12)[2]).toBeCloseTo(0.5, 0);
		expect(fits.snapped).toEqual([]);
		// Two blows, or a stop in between, are left as they are.
		for (const made of [clip(at(12, -6, { hit: true }), at(16, -9)), clip(at(12, -6, { hold: 1 }), at(16, -9))]) expect(curveOf(keysOf(made, body, 'position'))(12)[2]).toBe(-6);
	});
	test('the blow is carried by the head with the tusks, and it arrives on the tick', () => {
		const model = creature(), head = refOf(model, 'head');
		const charge = make(model, { overlap: 1, name: 'attack.charge', poses: [{ t: 6, role: 'windup', bones: { body: { pos: [0, 0, 3] }, head: { rot: [-10, 0, 0] } } }, { t: 12, hit: true, bones: { body: { pos: [0, 0, -9] }, head: { rot: [32, 0, 0] }, jaw: { rot: [-9, 0, 0] } } }, { t: 20, rest: true }] });
		expect(charge.hit).toEqual({ t: 12, bone: head });
		expect(ticksOf(charge, head)).toContain(12);
		expect(ticksOf(charge, refOf(model, 'jaw'))).toContain(13);
	});
	test('hit may name the bone, also one that is only carried along', () => {
		const model = creature(), [head, jaw] = ['head', 'jaw'].map((name) => refOf(model, name));
		const named = (hit: string | true, from = swing) => make(model, { overlap: 1, poses: from.map((pose) => (pose.hit ? { ...pose, hit } : pose)) });
		expect(named(true).hit).toEqual({ t: 9, bone: jaw });
		const byHead = named('head');
		expect(byHead.hit).toEqual({ t: 9, bone: head });
		expect(at(byHead, head, 9)[0]).toBeCloseTo(-20, 0);
		// The jaw has no pose here, so the head that carries it arrives on the tick.
		const carried = named('jaw', swing.map((pose) => ({ ...pose, bones: pose.bones && { body: pose.bones.body, head: pose.bones.head } })));
		expect(carried.hit).toEqual({ t: 9, bone: jaw });
		expect(at(carried, head, 9)[0]).toBeCloseTo(-20, 0);
		expect(() => make(model, { poses: [{ t: 4, hit: 'tail', bones: { head: { rot: [9, 0, 0] } } }] })).toThrow(/tail~\w+ is to land the blow, but neither/);
	});
	test('a held pose after a blow also stops what only the blow moved', () => {
		const model = creature(), [head, jaw, tail] = ['head', 'jaw', 'tail'].map((name) => refOf(model, name));
		const hold = (more: Partial<PoseInput>, after: Partial<PoseInput> = {}) => make(model, { length: 30, poses: [
			{ t: 0, bones: { tail: { rot: [0, 0, 0] } } }, swing[0], { ...swing[1], overshoot: 0 }, { t: 12, role: 'follow', bones: { head: { rot: [-24, 0, 0] } }, ...more }, { t: 28, role: 'recover', bones: { head: { rot: [0, 0, 0] }, jaw: { rot: [-20, 0, 0] }, tail: { rot: [0, 30, 0] } }, overshoot: 0, ...after },
		] });
		const held = hold({ hold: 7 });
		for (const t of [9, 12, 15, 19]) expect(Math.abs(at(held, jaw, t)[0] - 2), `jaw at ${t}`).toBeLessThan(0.6);
		expect(at(held, jaw, 23)[0]).toBeLessThan(-3);
		expect(at(held, head, 19)[0]).toBeCloseTo(-24, 0);
		// The tail was no part of the blow and goes on, and so does everything where nothing is held.
		expect(at(held, tail, 15)[1]).toBeGreaterThan(8);
		expect(at(hold({}), jaw, 15)[0]).toBeLessThan(0);
		// What has nowhere to go gets no key.
		expect(ticksOf(hold({ hold: 7 }, { bones: { head: { rot: [0, 0, 0] } } }), jaw)).not.toContain(19);
		// Feet too.
		const step = make(fox(), { length: 30, poses: [{ t: 8, role: 'strike', hit: true, bones: { body: { pos: [0, -1, -3] } }, feet: { left_front_leg: [0, 0, -4] } }, { t: 10, role: 'follow', hold: 8, bones: { body: { pos: [0, -1.2, -3] } } }, { t: 30, role: 'recover', rest: true }] });
		const foot = footprint(fox(), step, 'left_front_leg', 'once');
		expect(foot(18).at[2]).toBeCloseTo(foot(8).at[2], 0);
		expect(foot(18).at[2]).toBeLessThan(foot(26).at[2] - 2);
	});
	test('a loop accepts its first pose again at the end', () => {
		const model = creature(), head = (x: number) => ({ head: { rot: [x, 0, 0] as Vec3 } });
		const loop = (...poses: PoseInput[]) => make(model, { loop: 'loop', poses });
		const plain = loop({ t: 0, bones: head(5) }, { t: 10, bones: head(-5) });
		const closed = loop({ t: 0, bones: head(5) }, { t: 10, bones: head(-5) }, { t: 20, bones: head(5) });
		expect(closed.tracks).toEqual(plain.tracks);
		expect(closed.notes).toEqual([expect.stringMatching(/tick 20 is the one at tick 0/)]);
		expect(loop({ t: 10, bones: head(-5) }, { t: 20, bones: head(5) }).tracks).toEqual(plain.tracks);
		expect(loop({ t: 0, rest: true }, { t: 10, bones: head(-5) }, { t: 20, rest: true }).tracks).toHaveLength(1);
		expect(() => loop({ t: 0, bones: head(5) }, { t: 10, bones: head(-5) }, { t: 20, bones: head(9) })).toThrow(/tick 0 again.*head rot 9, 0, 0 against 5, 0, 0/);
		expect(() => loop({ t: 0, bones: head(5) }, { t: 20, rest: true })).toThrow(/at rest against 5, 0, 0/);
	});
	test('a held pose keeps creeping the way it came', () => {
		const model = creature();
		const keys = keysOf(make(model, { poses: [{ t: 5, bones: { head: { rot: [20, 0, 0] } }, hold: 8 }] }), refOf(model, 'head'));
		expect(keys.map((k) => k.t)).toEqual([0, 5, 13]);
		expect(keys[2].v[0]).toBeCloseTo(20.8, 5);
	});
	test('an arc bends the way without changing where it leads', () => {
		const model = creature();
		const curve = curveOf(keysOf(make(model, { poses: [{ t: 10, bones: { head: { rot: [0, 40, 0], arc: [8, 0, 0] } } }] }), refOf(model, 'head')));
		expect(Math.hypot(...subtract(curve(10), [0, 40, 0]))).toBeLessThan(1);
		expect(curve(5)[0]).toBeGreaterThan(6.8);
		expect(curve(5)[0]).toBeLessThan(8.5);
	});
	test('loops close by themselves and lag wraps around', () => {
		const model = creature();
		const made = make(model, { loop: 'loop', length: 40, lag: { tail: 7 }, poses: [{ t: 0, bones: { tail: { rot: [0, -10, 0] } } }, { t: 20, bones: { tail: { rot: [0, 10, 0] } } }] });
		const curve = curveOf(keysOf(made, refOf(model, 'tail')));
		expect(curve(0)).toEqual(curve(40));
		expect(curve(7)[1]).toBeCloseTo(-10, 1);
		expect(curve(27)[1]).toBeCloseTo(10, 1);
	});
	test('mistakes are named', () => {
		const model = creature();
		const at = (poses: PoseInput[], more = {}) => () => make(model, { poses, ...more });
		expect(at([{ t: 30, bones: {} }])).toThrow(/ends at 20/);
		expect(at([{ t: 4 }, { t: 4 }])).toThrow(/Two poses/);
		expect(at([{ t: 4, bones: { nose: { rot: [1, 0, 0] } } }])).toThrow(/No bone matches/);
		expect(at([{ t: 4, bones: { head: { rot: [1, 0, 0], ease: 'bouncy' } } }])).toThrow(/no easing/);
		expect(at([])).toThrow(/Nothing moves/);
		expect(at([{ t: 4, bones: { left_front_leg: { rot: [1, 0, 0] } } }], { plant: ['left_front_leg'] })).toThrow(/also planted/);
	});
});

describe('feet', () => {
	const legs = ['left_front_leg', 'right_front_leg', 'left_back_leg', 'right_back_leg'];
	test('planted feet stay put while the body crouches, leans and turns', () => {
		const model = fox();
		const made = make(model, { length: 24, plant: legs, poses: [{ t: 8, bones: { body: { rot: [6, 8, 4], pos: [1, -2, 2] } } }, { t: 24, role: 'recover', rest: true }] });
		for (const leg of legs) {
			const foot = footprint(model, made, leg, 'once');
			const home = foot(0).at;
			for (let t = 0; t <= 24; t += 0.5) {
				const { at, low } = foot(t);
				expect(Math.abs(low), `${leg} height at ${t}`).toBeLessThan(0.21);
				// A box that tilts rolls over its edge, so the middle of the sole may wander a little, never slide.
				expect(Math.hypot(at[0] - home[0], at[2] - home[2]), `${leg} at ${t}`).toBeLessThan(0.3);
			}
		}
	});
	test.each([['fox', fox, legs], ['brute with knees', brute, ['left_leg', 'right_leg']]] as const)('walk, %s: standing feet move with the ground, the loop closes', (_name, rig, names) => {
		const model = rig();
		const made = make(model, { length: 24, loop: 'loop', walk: { legs: names.map((bone) => ({ bone })) } });
		const { stride, gait, lands } = made.walk!;
		const duty = { biped: 0.56, trot: 0.53 }[gait as 'biped' | 'trot'];
		const belt = stride / (duty * 24);
		for (const name of names) {
			const foot = footprint(model, made, name, 'loop');
			const { tick } = lands.find((l) => l.bone === refOf(model, name))!;
			let highest = 0;
			for (let k = 0; k < 24; k += 0.5) highest = Math.max(highest, foot(k).low);
			expect(highest).toBeGreaterThan(0.8);
			for (let k = 2; k < duty * 24 - 2; k++) {
				const [a, b] = [foot((tick + k) % 24), foot((tick + k + 1) % 24)];
				if ((tick + k) % 24 === 23) continue;
				expect(b.at[2] - a.at[2], `${name} ${k} ticks after landing`).toBeCloseTo(belt, 0);
				expect(Math.abs(b.at[2] - a.at[2] - belt)).toBeLessThan(0.22);
				expect(Math.abs(a.low)).toBeLessThan(0.25);
			}
		}
		for (const track of made.tracks) {
			const [first, last] = [track.keys[0], track.keys[track.keys.length - 1]];
			if (track.keys.length > 1) expect(last.v).toEqual(first.v);
		}
	});
	test.each(['trot', 'walk', 'pace', 'bound'] as const)('gait %s: every foot lands once, stays on the floor and closes the loop', (gait) => {
		const model = fox();
		const made = make(model, { length: 24, loop: 'loop', walk: { gait, uneven: 0.1 } });
		expect(made.walk!.lands).toHaveLength(4);
		for (const name of legs) {
			const lows = Array.from({ length: 48 }, (_, i) => footprint(model, made, name, 'loop')(i / 2).low);
			expect(Math.min(...lows)).toBeGreaterThan(-0.3);
			expect(lows.filter((low) => low < 0.3).length).toBeGreaterThan(15);
			expect(Math.max(...lows)).toBeGreaterThan(0.8);
		}
	});
	test('a foot out of reach comes with numbers, and following any of them helps', () => {
		const model = fox(), plan = (y: number, z: number, foot: number) => make(model, { length: 24, poses: [{ t: 8, bones: { body: { pos: [0, y, z] } }, feet: { left_back_leg: [0, 0, foot] } }, { t: 24, rest: true }] });
		const [said] = plan(-1.5, 0, -6.5).warnings;
		const [, away, lower, move, foot] = /stands ([\d.]+) px away.*lower \S+ by ([\d.]+) px.*pos \[-?[\d.]+, 0, (-?[\d.]+)\].*feet \[-?[\d.]+, 0, (-?[\d.]+)\]/.exec(said)!.map(Number);
		expect(said).toMatch(/left_back_leg~\w+ reaches 7 px/);
		expect(away).toBeGreaterThan(8);
		for (const fixed of [plan(-1.5 - lower, 0, -6.5), plan(-1.5, move, -6.5), plan(-1.5, 0, foot)]) expect(fixed.warnings).toEqual([]);
		const [, step, down] = /feet \[-?[\d.]+, 0, (-?[\d.]+)\] and lower \S+ by ([\d.]+) px/.exec(plan(0, 0, -7).warnings[0])!.map(Number);
		expect(plan(-down, 0, step).warnings).toEqual([]);
	});
	test('six legs, and knees that point backwards', () => {
		const names = ['a', 'b', 'c'].flatMap((row, i) => (['left', 'right'] as const).map((side) => ({ row, side, x: side === 'left' ? -3 : 3, z: i * 5 - 5 })));
		const bug = built({
			bones: [{ name: 'body', pivot: [0, 5, 0] }, ...names.map(({ row, side, x, z }) => ({ name: `${side}_leg_${row}`, parent: 'body', pivot: [x, 5, z] as Vec3 }))],
			cubes: [{ name: 'shell', bone: 'body', from: [-3, 4, -7], size: [6, 4, 14] }, ...names.map(({ row, side, x, z }) => ({ name: 'l', bone: `${side}_leg_${row}`, from: [x - 0.5, 0, z - 0.5] as Vec3, size: [1, 5, 1] as Vec3 }))],
		});
		const { lands } = make(bug, { length: 12, loop: 'loop', walk: {} }).walk!;
		expect(new Set(lands.map((l) => l.tick)).size).toBeGreaterThan(2);
		const model = brute();
		const shin = (knee: 'forward' | 'back') => Math.sign(keysOf(make(model, { length: 24, loop: 'loop', walk: { knee } }), refOf(model, 'left_shin')).map((k) => k.v[0] as number).sort((a, b) => Math.abs(b) - Math.abs(a))[0]);
		expect([shin('forward'), shin('back')]).toEqual([-1, 1]);
	});
	test('four legs: front knees point forward and hocks back, unless somebody says otherwise', () => {
		const horse = built({
			bones: [{ name: 'body', pivot: [0, 14, 0] }, ...(['left', 'right'] as const).flatMap((side) => (['front', 'hind'] as const).flatMap((row) => {
				const [x, z] = [side === 'left' ? -3 : 3, row === 'front' ? -8 : 8];
				return [{ name: `${side}_${row}_leg`, parent: 'body', pivot: [x, 12, z] as Vec3 }, { name: `${side}_${row}_shin`, parent: `${side}_${row}_leg`, pivot: [x, 6, z] as Vec3 }];
			}))],
			cubes: [{ name: 'trunk', bone: 'body', from: [-4, 11, -10], size: [8, 8, 20] }, ...(['left', 'right'] as const).flatMap((side) => (['front', 'hind'] as const).flatMap((row) => {
				const [x, z] = [side === 'left' ? -3 : 3, row === 'front' ? -8 : 8];
				return [{ name: 'thigh', bone: `${side}_${row}_leg`, from: [x - 1, 6, z - 1] as Vec3, size: [2, 6, 2] as Vec3 }, { name: 'shank', bone: `${side}_${row}_shin`, from: [x - 1, 0, z - 1] as Vec3, size: [2, 6, 2] as Vec3 }];
			}))],
		});
		const bends = (input: Parameters<typeof make>[1]) => ['left_front', 'right_front', 'left_hind', 'right_hind'].map((leg) => Math.sign(keysOf(make(horse, { length: 24, loop: 'loop', ...input }), refOf(horse, `${leg}_shin`)).map((k) => k.v[0] as number).sort((a, b) => Math.abs(b) - Math.abs(a))[0]));
		expect(bends({ walk: {} })).toEqual([-1, -1, 1, 1]);
		expect(bends({ walk: { knee: 'forward' } })).toEqual([-1, -1, -1, -1]);
		expect(bends({ walk: { knee: 'forward' }, knees: { left_front_leg: 'back' } })).toEqual([1, -1, -1, -1]);
		const crouch = { walk: undefined, plant: ['left_front_leg', 'right_front_leg', 'left_hind_leg', 'right_hind_leg'], poses: [{ t: 12, bones: { body: { pos: [0, -3, 0] as Vec3 } } }] };
		expect(bends(crouch)).toEqual([-1, -1, 1, 1]);
	});
	test('a speed decides length and stride: the ground passes under the feet exactly as fast', () => {
		const model = fox();
		for (const [speed, gait] of [[0.03, 'walk'], [0.1, 'trot'], [0.25, 'bound']] as const) {
			const walk = { speed, gait }, cycle = cycleOf({ walk }, model)!;
			const { stride, blocks, natural } = make(model, { length: cycle, loop: 'loop', walk }).walk!;
			expect(blocks / cycle).toBeCloseTo(speed, 3);
			expect(cycle % 2).toBe(0);
			expect(stride / natural, `${speed}`).toBeGreaterThan(0.8);
		}
		// The faster, the quicker the steps.
		expect(cycleOf({ walk: { speed: 0.1 } }, model)!).toBeLessThan(cycleOf({ walk: { speed: 0.03 } }, model)!);
		expect(cycleOf({ walk: { speed: 0.03, stride: 3 } }, model)!).toBeLessThan(cycleOf({ walk: { speed: 0.03 } }, model)!);
		const slow = make(model, { length: 40, loop: 'loop', walk: { speed: 0.1 } });
		expect(slow.warnings[0]).toMatch(new RegExp(`Length ${cycleOf({ walk: { speed: 0.1 } }, model)} fits better`));
	});
	test('left and right take turns', () => {
		const made = make(brute(), { length: 32, loop: 'loop', walk: {} });
		expect(made.walk!.gait).toBe('biped');
		expect(made.walk!.lands.map((l) => l.tick).sort((a, b) => a - b)).toEqual([0, 16]);
	});
	test('a leg that is already straight does not snap when the body breathes', () => {
		const model = brute();
		const made = make(model, { length: 60, loop: 'loop', plant: ['left_leg', 'right_leg'], waves: [{ bone: 'hips', channel: 'pos', axis: 'y', amount: -0.3, delay: 0, shape: 'breath', molang: false }] });
		const bend = Math.max(0, ...keysOf(made, refOf(model, 'left_shin')).map((k) => Math.abs(k.v[0] as number)));
		expect(bend).toBeLessThan(14);
	});
});

describe('loose parts', () => {
	const nod: PoseInput[] = [{ t: 4, bones: { body: { rot: [0, 30, 0] } }, ease: 'easeOutQuad' }];
	const yaw = (made: Composed, bone: Ref) => curveOf(keysOf(made, bone));
	test('a tail stays behind when the body turns, then passes it and comes to rest', () => {
		const model = fox();
		const [one, two, three] = ['tail1', 'tail2', 'tail3'].map((name) => refOf(model, name));
		const made = make(model, { length: 40, loop: 'hold', poses: nod, drag: [{ bones: ['tail1', 'tail2', 'tail3'], lag: 2.5, bounce: 0.6, amount: 1, max: 40 }] });
		expect(yaw(made, one)(3)[1]).toBeLessThan(-4);
		const all = Array.from({ length: 41 }, (_, t) => yaw(made, one)(t)[1]);
		expect(Math.max(...all)).toBeGreaterThan(0.5);
		expect(Math.abs(all[40])).toBeLessThan(1.5);
		const low = (bone: Ref) => { const list = Array.from({ length: 41 }, (_, t) => yaw(made, bone)(t)[1]); return list.indexOf(Math.min(...list)); };
		expect(low(three)).toBeGreaterThanOrEqual(low(two));
		expect(low(two)).toBeGreaterThanOrEqual(low(one));
	});
	test('it pulls only when something moves, and never beyond its limit', () => {
		const model = fox();
		expect(() => make(model, { drag: [{ bones: ['tail1'], lag: 2, bounce: 0.5, amount: 1, max: 40 }] })).toThrow(/Nothing moves/);
		const made = make(model, { length: 30, loop: 'hold', poses: [{ t: 2, bones: { body: { rot: [0, 120, 0] } } }], drag: [{ bones: ['tail1'], lag: 4, bounce: 0.9, amount: 2, max: 20 }] });
		expect(Math.max(...keysOf(made, refOf(model, 'tail1')).map((k) => length(k.v as Vec3)))).toBeLessThan(26);
	});
	test('in a loop it has swung in: no jump, no change of speed at the seam', () => {
		const model = fox();
		const made = make(model, { length: 30, loop: 'loop', waves: [{ bone: 'body', channel: 'rot', axis: 'y', amount: 12, delay: 0, shape: 'sine', molang: false }], drag: [{ bones: ['tail1', 'tail2'], lag: 3, bounce: 0.4, amount: 1, max: 40 }] });
		const curve = yaw(made, refOf(model, 'tail1'));
		expect(curve(0)).toEqual(curve(30));
		expect(Math.abs(curve(1)[1] - curve(0)[1] - (curve(30)[1] - curve(29)[1]))).toBeLessThan(1.6);
	});
	test('a steady head keeps most of its direction', () => {
		const model = creature();
		const made = make(model, { length: 10, loop: 'hold', poses: [{ t: 8, bones: { body: { rot: [0, 30, 0] } } }], steady: [{ bone: 'head', amount: 0.8, late: 0 }] });
		const rig = new Rig(model);
		const world = rig.world(refOf(model, 'head'), player(made.tracks)(10));
		const heading = (Math.atan2(world[2], world[10]) * 180) / Math.PI;
		expect(heading).toBeGreaterThan(3);
		expect(heading).toBeLessThan(9);
	});
	test('a chain has to be a chain', () => {
		expect(() => make(fox(), { poses: nod, drag: [{ bones: ['tail1', 'left_ear'], lag: 2, bounce: 0, amount: 1, max: 30 }] })).toThrow(/does not hang on/);
	});
});

test('a long busy clip is worked out in a few seconds', () => {
	const at = performance.now();
	make(fox(), { length: 600, loop: 'loop', waves: ['chest', 'head', 'tail1'].map((bone, i) => ({ bone, channel: 'rot', axis: 'y', amount: 8, period: 40 + 20 * i, delay: 0, shape: 'sine', molang: false })), plant: ['left_front_leg', 'right_front_leg'], drag: [{ bones: ['tail2', 'tail3'], lag: 3, bounce: 0.5, amount: 1, max: 40 }] });
	expect(performance.now() - at).toBeLessThan(10_000);
}, 20_000);

describe('waves and targets', () => {
	const wave = { bone: 'tail', channel: 'rot', axis: 'y', amount: 6, delay: 5, shape: 'sine', molang: false } as const;
	test('a period that does not fit the loop is adjusted and reported', () => {
		const made = make(creature(), { length: 60, loop: 'loop', waves: [{ ...wave, period: 23 }] });
		expect(made.snapped).toEqual([expect.objectContaining({ field: 'wave period', asked: 23, got: 20 })]);
	});
	test('Molang where the target has it', () => {
		const made = make(creature(), { length: 40, loop: 'loop', waves: [{ ...wave, molang: true }] });
		expect(made.tracks[0].keys).toEqual([{ t: 0, v: [0, 'math.sin(query.anim_time * 180 - 45) * 6', 0], interp: 'linear' }]);
		const model = brute();
		expect(() => make(model, { length: 40, loop: 'loop', waves: [{ ...wave, bone: 'head', molang: true }] })).toThrow(/cannot play Molang/);
	});
	test('a flick is over quickly and leaves the rest of the loop alone', () => {
		const made = make(creature(), { length: 80, loop: 'loop', waves: [{ ...wave, shape: 'flick', amount: 20, delay: 30 }] });
		const curve = curveOf(made.tracks[0].keys);
		expect(curve(32)[1]).toBeCloseTo(20, 0);
		expect(Math.abs(curve(20)[1])).toBeLessThan(0.3);
		expect(Math.abs(curve(45)[1])).toBeLessThan(0.3);
	});
	test('vanilla clips contain only what vanilla plays', () => {
		const made = make(brute(), { length: 30, poses: [{ t: 8, role: 'windup', bones: { chest: { rot: [10, 20, 0] }, right_arm: { rot: [140, 0, 0] } } }, { t: 11, role: 'strike', bones: { chest: { rot: [-20, 0, 0] }, right_arm: { rot: [30, 0, 0] } } }, { t: 30, role: 'recover', rest: true }] });
		for (const { keys } of made.tracks) for (const k of keys) expect(['linear', 'catmullrom']).toContain(k.interp);
		expect(made.tracks.flatMap((t) => t.keys).some((k) => k.easing)).toBe(false);
		expect(TARGETS['vanilla_entity.1_21_1'].easings).toEqual([]);
	});
	test('a block model has nothing to animate', () => {
		const model = creature();
		model.project.animated = false;
		expect(() => playbackOf(model)).toThrow(/no animations/);
	});
});
