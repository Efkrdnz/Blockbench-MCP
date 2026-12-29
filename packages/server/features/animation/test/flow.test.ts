import { apply, makeRef, resolveRef, subtract, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { BRUTE, FOX } from '../../../../../tests/live/animation/rigs.ts';
import { controllerCode } from '../../target/controller.ts';
import { compose, type Composed } from '../compose.ts';
import { kneesOf, legOf, soleAt } from '../feet.ts';
import { flow, shock, soften, type Mark } from '../flow.ts';
import { curveOf, playbackOf, type Curve } from '../keys.ts';
import { seams } from '../seams.ts';
import { length, Rig } from '../space.ts';
import { findLegs } from '../walk.ts';
import { built, clipInput, clipOf, creature, pawed, player, refOf } from './helpers.ts';

const make = (snapshot: Snapshot, input: Parameters<typeof clipInput>[0]) => compose(clipInput({ overlap: 1, ...input }), snapshot, playbackOf(snapshot));
const pace = (curve: Curve, t: number, h = 0.01) => length(subtract(curve(t + h), curve(t))) / h;
const x = (v: number): Vec3 => [v, 0, 0];
const at = (made: Composed, bone: Ref, channel = 'rotation'): Curve => curveOf(made.tracks.find((t) => t.bone === bone && t.channel === channel)?.keys ?? [{ t: 0, v: [0, 0, 0], interp: 'linear' }]);

describe('flow', () => {
	const marks = (...list: [number, number][]): Mark[] => list.map(([t, v]) => ({ t, v: x(v), interp: 'linear', easing: 'easeInOutSine', soft: true }));
	test('a pose on the way is passed, one where it turns back is a stop', () => {
		const curve = flow(marks([0, 0], [10, 20], [20, 50], [30, 0]), false);
		expect(curve(10)[0]).toBeCloseTo(20, 5);
		expect(pace(curve, 10)).toBeGreaterThan(1.5);
		expect(pace(curve, 20)).toBeLessThan(0.1);
	});
	test('softened everywhere but on the tick of a blow', () => {
		const kinked: Curve = (t) => x(t < 10 ? 0 : t < 20 ? (t - 10) * 5 : 50), soft = soften(kinked, 30, false, 2, [20]);
		expect(pace(soft, 9.5)).toBeGreaterThan(0.2);
		expect(pace(soft, 10.5)).toBeLessThan(4.5);
		expect(soft(20)[0]).toBeCloseTo(50, 5);
		expect(pace(soft, 19.8)).toBeGreaterThan(4);
	});
	test('a blow throws the arm back and rings out, a cut that goes on does not', () => {
		const stops: Curve = (t) => x(Math.min(t, 10) * 8), felt = shock(stops, 10, 30, 1, 7)!;
		expect(felt(10)[0]).toBe(0);
		expect(felt(11.5)[0]).toBeLessThan(-1);
		expect(felt(14.5)[0]).toBeGreaterThan(0.2);
		expect(Math.abs(felt(26)[0])).toBeLessThan(0.1);
		expect(shock((t) => x(t * 8), 10, 30, 1, 7)).toBeNull();
	});
	test('each blow of a combo lands on its own tick, and with shock 0 it passes through', () => {
		const model = creature(), head = refOf(model, 'head'), body = refOf(model, 'body');
		const swing = (side: number, t: number, shock?: number) => ({ t, role: 'strike' as const, hit: 'head', shock, bones: { body: { rot: [0, 12 * side, 0] as Vec3 }, head: { rot: [0, 45 * side, 0] as Vec3 } } });
		const combo = (shock?: number) => make(model, { length: 40, poses: [{ t: 7, role: 'windup', bones: { body: { rot: [0, -8, 0] }, head: { rot: [0, -30, 0] } } }, swing(1, 11, shock), swing(-1, 22), { t: 40, role: 'recover', rest: true }] });
		const hard = combo(), through = combo(0);
		expect(hard.hits).toEqual([{ t: 11, bone: head }, { t: 22, bone: head }]);
		expect(pace(at(hard, head), 11.2)).toBeLessThan(pace(at(through, head), 11.2));
		expect(at(hard, head)(22)[1]).toBeCloseTo(-45, 0);
		expect(at(hard, body)(21)[1]).toBeLessThan(-8);
	});
});

const idOf = (name: string, start: string) => { const uuid = `${start}-0000-0000-0000-000000000000`; return { uuid, ref: makeRef(name, uuid) }; };
/** A model with a walk and an idle, as the project would hold it. */
function lively(): { model: Snapshot; feet(made: Composed, t: number): number[] } {
	const model = built(FOX), rig = new Rig(model);
	const add = (name: string, ticks: number, input: Parameters<typeof clipInput>[0]) => model.animations.push({ ...clipOf(make(model, { length: ticks, loop: 'loop', ...input }).tracks, ticks, 'loop', name), ...idOf(name, `${model.animations.length + 1}`.padStart(8, '0')) });
	add('misc.idle', 100, { idle: { amount: 1 } });
	add('move.walk', 24, { walk: {} });
	const legs = findLegs(rig).map((bone) => legOf(rig, bone)!);
	return { model, feet: (made, t) => { const pose = player(made.tracks)(t); return legs.map((leg) => Math.min(...soleAt(rig, leg, pose).map((p) => p[1])) - leg.floor); } };
}
describe('neighbours', () => {
	const { model, feet } = lively(), of = (name: string, bone: Ref, channel = 'rotation') => curveOf(model.animations.find((clip) => clip.name === name)!.tracks.find((t) => t.bone === bone && t.channel === channel)?.keys ?? [{ t: 0, v: [0, 0, 0], interp: 'linear' }], 'loop');
	test('a transition starts and ends in the pose and the pace of its neighbours, and a foot always carries', () => {
		const made = make(model, { length: 12, start: { clip: 'misc.idle' }, end: { clip: 'move.walk' } });
		for (const bone of ['body', 'chest', 'head', 'left_front_leg'].map((name) => refOf(model, name))) {
			const curve = at(made, bone);
			for (const [t, there] of [[0, of('misc.idle', bone)(0)], [12, of('move.walk', bone)(0)]] as const) expect(length(subtract(curve(t), there)), `${bone} at ${t}`).toBeLessThan(0.6);
		}
		const chest = refOf(model, 'chest');
		expect(Math.abs(pace(at(made, chest), 11.9) - pace(of('move.walk', chest), 23.9))).toBeLessThan(0.5);
		for (let t = 0; t <= 12; t += 0.5) {
			expect(Math.min(...feet(made, t)), `lowest foot at ${t}`).toBeGreaterThan(-0.25);
			expect(Math.min(...feet(made, t)), `lowest foot at ${t}`).toBeLessThan(0.3);
		}
	});
	test('a move out of the idle and back: no pose is needed for the end, and what no pose names goes on', () => {
		const made = make(model, { length: 30, start: { clip: 'misc.idle' }, end: { clip: 'misc.idle', t: 30 }, poses: [{ t: 10, bones: { head: { rot: [20, 0, 0] } } }] });
		const [head, chest] = [refOf(model, 'head'), refOf(model, 'chest')];
		expect(at(made, head)(10)[0]).toBeGreaterThan(17);
		expect(length(subtract(at(made, head)(30), of('misc.idle', head)(30)))).toBeLessThan(0.5);
		for (const t of [0, 10, 20, 30]) expect(length(subtract(at(made, chest)(t), of('misc.idle', chest)(t))), `chest at ${t}`).toBeLessThan(0.7);
	});
	test('loops have no neighbours, and neither has vanilla', () => {
		expect(() => make(model, { length: 20, loop: 'loop', start: { clip: 'misc.idle' } })).toThrow(/no start and no end/);
		expect(() => make(model, { length: 20, start: { clip: 'misc.idle' } })).toThrow(/both start and end/);
	});
	test('bb_motion says how far clips are apart and leaves out what is joined', () => {
		const [idle, walk] = model.animations, bridge = { ...clipOf(make(model, { length: 12, start: { clip: idle.name }, end: { clip: walk.name } }).tracks, 12, 'once', 'move.walk_start'), ...idOf('move.walk_start', 'b1b1b1b1') };
		const whole = { ...model, animations: [idle, walk, bridge] }, rig = new Rig(whole);
		expect(seams(rig, playbackOf(whole)).join('\n')).toMatch(/misc\.idle to move\.walk: at its worst moment [\d.]+ px/);
		const said = seams(rig, playbackOf(whole), { [bridge.ref]: { input: { start: { clip: idle.name }, end: { clip: walk.name } } } }).join('\n');
		expect(said).toMatch(/Joined by start, end or a clip in between: misc\.idle to move\.walk/);
		whole.meta = { ...whole.meta, ext: { animation: { recipes: { [bridge.uuid]: [{ input: { start: { clip: idle.name }, end: { clip: walk.name } } }] } } } } as unknown as Snapshot['meta'];
		const [code, warning] = controllerCode(whole, '1.21.1', 6);
		expect(code).toContain('RawAnimation.begin().thenPlay("move.walk_start").thenLoop("move.walk")');
		expect(code).toContain('AnimationController.State.TRANSITIONING ? EasingType.EASE_IN_OUT_SINE : null');
		expect(code).toContain('import software.bernie.geckolib.animation.*)');
		expect(controllerCode(whole, '1.20.1', 6)[0]).toContain('software.bernie.geckolib.core.animation');
		expect(warning).toMatch(/One controller/);
	});
});

describe('standing and hanging', () => {
	test('idle breathes on top of a stance, keeps the feet down, and says which bones it leaves alone', () => {
		const model = built(FOX), chest = refOf(model, 'chest'), rig = new Rig(model);
		const made = make(model, { length: 100, loop: 'loop', idle: { amount: 1 }, poses: [{ t: 0, bones: { chest: { rot: [8, 0, 0] } } }] });
		const list = Array.from({ length: 100 }, (_, t) => at(made, chest)(t)[0]);
		expect(Math.min(...list)).toBeGreaterThan(6);
		expect(Math.max(...list) - Math.min(...list)).toBeGreaterThan(0.8);
		const play = player(made.tracks, 'loop');
		for (const ref of findLegs(rig)) for (let t = 0; t < 100; t += 5) expect(Math.abs(Math.min(...soleAt(rig, legOf(rig, ref)!, play(t)).map((p) => p[1])) - legOf(rig, ref)!.floor)).toBeLessThan(0.2);
		const waved = make(model, { length: 100, loop: 'loop', idle: { amount: 1 }, waves: [{ bone: 'chest', channel: 'rot', axis: 'x', amount: 2, delay: 0, shape: 'sine', molang: false }] });
		expect(waved.notes.join()).toMatch(/Not chest~\w+/);
	});
	/** A post with a cloth or a rod in front of a leg. */
	const hung = (wide: number) => built({
		bones: [{ name: 'body', pivot: [0, 20, 0] }, { name: 'left_leg', parent: 'body', pivot: [0, 14, 0] }, { name: 'cloth', parent: 'body', pivot: [0, 14, -5] }],
		cubes: [{ name: 'trunk', bone: 'body', from: [-4, 14, -3], size: [8, 8, 6] }, { name: 'thigh', bone: 'left_leg', from: [-2, 0, -2], size: [4, 14, 4] }, { name: 'sheet', bone: 'cloth', from: [-wide / 2, 4, -5], size: [wide, 10, 1] }],
	});
	const kick = (model: Snapshot, avoid?: string[]) => make(model, { length: 24, loop: 'loop', overlap: 0, poses: [{ t: 0, bones: { left_leg: { rot: [0, 0, 0] } } }, { t: 12, bones: { left_leg: { rot: [40, 0, 0] } } }], drag: [{ bones: ['cloth'], lag: 2, bounce: 0.3, amount: 1, max: 50, avoid }] });
	test('cloth gives way to a leg instead of letting it through, never beyond its limit', () => {
		const model = hung(4), cloth = refOf(model, 'cloth'), swing = (made: Composed) => Math.max(...Array.from({ length: 25 }, (_, t) => length(at(made, cloth)(t))));
		expect(swing(kick(model))).toBeGreaterThan(12);
		expect(swing(kick(model))).toBeLessThan(52);
		expect(() => swing(kick(model, []))).not.toThrow();
		expect(swing(kick(model, []))).toBeLessThan(1);
	});
	test('a chain that is pushed from two sides gives way calmly instead of flapping', () => {
		const model = built(BRUTE), chain = ['cloth1', 'cloth2'].map((name) => refOf(model, name));
		const made = make(model, { length: 32, loop: 'loop', walk: { stride: 9, lift: 2.5 }, drag: [{ bones: chain, lag: 3, bounce: 0.35, amount: 1, max: 35 }] });
		for (const ref of chain) expect(Math.max(...Array.from({ length: 32 }, (_, t) => length(subtract(at(made, ref)(t + 1), at(made, ref)(t))))), ref).toBeLessThan(25);
	});
	test('a wide sheet swings to and fro but hardly turns in its own plane', () => {
		const roll = (wide: number) => { const model = hung(wide), made = make(model, { length: 24, loop: 'loop', waves: [{ bone: 'body', channel: 'pos', axis: 'x', amount: 5, delay: 0, shape: 'sine', molang: false }], drag: [{ bones: ['cloth'], lag: 3, bounce: 0.4, amount: 1, max: 40, avoid: [] }] }); return Math.max(...Array.from({ length: 25 }, (_, t) => Math.abs(at(made, refOf(model, 'cloth'))(t)[2]))); };
		expect(roll(24)).toBeLessThan(roll(2) * 0.4);
	});
});

test('knees: as the leg is bent at rest, else elbows and hocks back, knees and wrists forward', () => {
	const model = pawed({ high: 14, shin: true, foot: 'paw' }), rig = new Rig(model), legs = findLegs(rig), ways = kneesOf(rig, legs);
	const low = (ref: Ref) => { const leg = legOf(rig, ref)!, hip = rig.bone(ref).pivot[1]; return (rig.bone(leg.lower!).pivot[1] - leg.floor) / (hip - leg.floor) <= 0.55; };
	for (const ref of legs) expect(ways.get(ref), ref).toBe(/front/.test(ref) === low(ref) ? 'forward' : 'back');
	const bent = structuredClone(model), shin = resolveRef(bent.bones, 'left_hind_shin', 'bone');
	shin.pivot[2] -= 3;
	expect(kneesOf(new Rig(bent), legs).get(refOf(bent, 'left_hind_leg'))).toBe('forward');
	expect(apply(rig.world(null), [0, 0, 0])).toEqual([0, 0, 0]);
});
