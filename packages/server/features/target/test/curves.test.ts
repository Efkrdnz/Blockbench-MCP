import type { Animation, Key, Motion, MotionFrame, Snapshot } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { bakedKeys, checkTracks, gameKeys, LIMITS } from '../curves.ts';
import { ease, playGeoAnimations, seconds, writeGeoAnimations } from '../geoAnimation.ts';
import { animationConstants, playJavaAnimations, writeJavaAnimations, type JavaOptions } from '../javaModel.ts';
import { awkward } from './models.ts';

const options: JavaOptions = { name: 'thing', modId: 'testmod', package: 'com.example.client.model', minecraft: '1.20.1', mappings: 'mojmap' };
const model: Snapshot = awkward();
const arm = model.bones[1];
const key = (t: number, x: number, more: Partial<Key> = {}): Key => ({ t, v: [x, x / 2, -x], interp: 'linear', ...more });
const clip = (keys: Key[], more: Partial<Animation> = {}): Animation => ({ kind: 'animation', ref: 'a~000001', uuid: '000001', name: 'animation.thing.wave', length: 20, loop: 'once', tracks: [{ bone: arm.ref, channel: 'rotation', keys }], ...more });
/** What Blockbench would show, given the value of x per tick. */
const motion = (x: (t: number) => number): Motion => ({
	animation: 'a~000001',
	step: 1,
	frames: Array.from({ length: 21 }, (_, t): MotionFrame => ({ t, bones: { [arm.ref]: { position: [3, 10, 1], scale: [1, 1, 1], rotation: [arm.rotation[0] + x(t), arm.rotation[1] + x(t) / 2, arm.rotation[2] - x(t)] } } })),
});
const inGecko = (animation: Animation, keys = gameKeys(animation.tracks[0]), version: '1.20.1' | '1.21.1' = '1.21.1') =>
	playGeoAnimations(JSON.parse(JSON.stringify(writeGeoAnimations([{ animation, tracks: [{ bone: arm.name, channel: 'rotation', keys }] }]))), version);
const inJava = (animation: Animation, keys = gameKeys(animation.tracks[0])) =>
	playJavaAnimations(writeJavaAnimations([{ animation, tracks: [{ bone: arm.name, channel: 'rotation', keys }] }], options), animationConstants([animation], options.name));

describe.each([['GeckoLib', inGecko], ['vanilla', inJava]] as const)('%s', (_name, play) => {
	const off = (animation: Animation, shown: Motion, keys?: ReturnType<typeof gameKeys>) => checkTracks(model, animation, shown, play(animation, keys))[0].off;

	test('straight lines play as shown', () => {
		expect(off(clip([key(0, 0), key(7, 14), key(20, -12)]), motion((t) => (t < 7 ? t * 2 : 14 - (t - 7) * 2)))).toBeLessThan(0.001);
	});
	test('a held key jumps instead of sliding', () => {
		expect(off(clip([key(0, 10, { interp: 'step' }), key(12, 30), key(20, 30)]), motion((t) => (t < 12 ? 10 : 30)))).toBeLessThan(0.001);
	});
	test('two values at one time jump as well', () => {
		expect(off(clip([key(0, 0), key(10, 10, { post: [50, 25, -50] }), key(20, 40)]), motion((t) => (t <= 10 ? t : 50 - (t - 10))))).toBeLessThan(0.03);
	});
	test('a curve the game cannot play is noticed, and baking repairs it', () => {
		const curve = (t: number) => 20 * Math.sin((Math.min(t, 10) / 10) * Math.PI);
		const animation = clip([key(0, 0, { interp: 'bezier' }), key(20, 0, { interp: 'bezier' })]);
		expect(off(animation, motion(curve))).toBeGreaterThan(19);
		const keys = bakedKeys(model, animation.tracks[0], motion(curve));
		// The straight second half needs no keys of its own.
		expect(keys.length).toBe(12);
		expect(off(animation, motion(curve), keys)).toBeLessThan(LIMITS.rotation);
	});
	test('expressions are reported as unknown, not as right', () => {
		if (play === inJava) return;
		const animation = clip([{ t: 0, v: ['math.sin(query.anim_time)', 0, 0], interp: 'linear' }]);
		expect(checkTracks(model, animation, motion(() => 0), play(animation))[0].unknown).toBe(true);
	});
});

test('catmullrom: right on 1.21.1, different on 1.20.1', () => {
	const animation = clip([key(0, 0, { interp: 'catmullrom' }), key(5, 20, { interp: 'catmullrom' }), key(10, -20, { interp: 'catmullrom' }), key(20, 0, { interp: 'catmullrom' })]);
	const good = inGecko(animation), old = inGecko(animation, undefined, '1.20.1');
	expect(good(animation.name, arm.name, 'rotation', 7.5)![0]).toBeCloseTo(0.5 * (20 - 20) + 0.0625 * (20 - 20), 5);
	expect(Math.abs(good(animation.name, arm.name, 'rotation', 7)![0] - old(animation.name, arm.name, 'rotation', 7)![0])).toBeGreaterThan(1);
	expect(inJava(animation)(animation.name, arm.name, 'rotation', 7)![0]).toBeCloseTo(good(animation.name, arm.name, 'rotation', 7)![0], 2);
});

test('times are exact and stay in order', () => {
	expect([0, 1, 2, 22, 40, 11.98].map(seconds)).toEqual(['0.0', '0.05', '0.1', '1.1', '2.0', '0.599']);
	const json = JSON.parse(JSON.stringify(writeGeoAnimations([{ animation: clip([]), tracks: [{ bone: 'a', channel: 'position', keys: [10, 20, 30, 40].map((t) => ({ t, v: [1, 1, 1], into: 'linear' as const })) }] }])));
	expect(Object.keys(json.animations['animation.thing.wave'].bones.a.position)).toEqual(['0.5', '1.0', '1.5', '2.0']);
	expect(json.animations['animation.thing.wave'].bones.a.position['0.5'].vector).toEqual([-1, 1, 1]);
});

test('easings start at 0, end at 1; unknown names play straight', () => {
	for (const kind of ['sine', 'quad', 'cubic', 'quart', 'quint', 'circ', 'back', 'elastic', 'bounce']) {
		for (const way of ['in', 'out', 'inout']) {
			expect(ease(`ease${way}${kind}`, 0), `${way} ${kind}`).toBeCloseTo(0, 2);
			expect(ease(`ease${way}${kind}`, 1), `${way} ${kind}`).toBeCloseTo(1, 2);
		}
	}
	expect(ease('bezier', 0.3)).toBe(0.3);
});

test('constants are legal Java and stay apart', () => {
	const names = ['animation.thing.idle', 'idle', 'animation.thing.2fast', 'misc.idle'].map((name) => clip([], { name }));
	expect([...animationConstants(names, 'thing').values()]).toEqual(['IDLE', 'IDLE_2', 'ANIMATION_2FAST', 'MISC_IDLE']);
});
