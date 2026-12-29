import type { Ref, Snapshot, Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { analyse } from '../analyse.ts';
import { compose, cycleOf, type Composed, type WalkInput } from '../compose.ts';
import { legOf, soleAt } from '../feet.ts';
import { playbackOf } from '../keys.ts';
import { Rig } from '../space.ts';
import { clipInput, clipOf, key, motionOf, pawed, player, refOf } from './helpers.ts';

const make = (model: Snapshot, input: Parameters<typeof clipInput>[0]) => compose(clipInput(input), model, playbackOf(model));
const walked = (model: Snapshot, walk: WalkInput = {}, length = 20) => make(model, { length, loop: 'loop', walk });
const remarks = (model: Snapshot, tracks: Composed['tracks'], length: number, plan = {}, name = 'move.walk') => {
	const clip = clipOf(tracks, length, 'loop', name);
	return analyse(model, clip, motionOf(model, clip), playbackOf(model), plan).remarks;
};
/** Heights of toes and heel above the floor, and where the toes are. */
function feet(model: Snapshot, made: Composed, name: string, loop: 'once' | 'loop' = 'loop') {
	const rig = new Rig(model), leg = legOf(rig, refOf(model, name))!, play = player(made.tracks, loop);
	return (t: number) => {
		// Every other corner of a box is its south end.
		const ends = soleAt(rig, leg, play(t)), low = (part: Vec3[]) => part.reduce((a, b) => (b[1] < a[1] ? b : a));
		const [toe, heel] = [low(ends.filter((_p, i) => !(i % 2))), low(ends.filter((_p, i) => i % 2))];
		return { toe: toe[1], heel: heel[1], z: toe[2] };
	};
}

describe('ankles', () => {
	test('a foot is known by its name or by a joint near the floor, and a shin is no foot', () => {
		const of = (model: Snapshot, name = 'left_hind_leg') => { const { ankle, lower } = legOf(new Rig(model), refOf(model, name))!; return [lower, ankle].map((ref?: Ref) => ref?.split('~')[0]); };
		for (const foot of ['foot', 'paw', 'hoof', 'talon', 'toes', 'ankle', 'end']) expect(of(pawed({ high: 10, foot }))).toEqual([undefined, `left_hind_${foot}`]);
		expect(of(pawed({ high: 10, foot: 'paw', shin: true }))).toEqual(['left_hind_shin', 'left_hind_paw']);
		expect(of(pawed({ high: 10, shin: true }))).toEqual(['left_hind_shin', undefined]);
		expect(of(pawed())).toEqual([undefined, undefined]);
	});
	test.each([['a low body', {}], ['a tall one', { high: 12, sole: 7 }], ['with knees', { high: 14, sole: 9, shin: true }], ['two legs, long talons', { high: 22, sole: 17, shin: true, two: true }]] as const)('%s: flat while it carries, the heel leaves first, the toes come up before it lands', (_name, shape) => {
		const model = pawed({ ...shape, foot: 'foot' }), made = walked(model, {}, 24);
		const { lands } = made.walk!;
		for (const name of ['left_hind_leg', 'right_hind_leg']) {
			const { tick, lifts } = lands.find(({ bone }) => bone === refOf(model, name))!, foot = feet(model, made, name), down = (lifts - tick + 24) % 24;
			for (let k = 1; k < down * 0.65; k++) {
				const { toe, heel } = foot((tick + k) % 24);
				expect(Math.max(Math.abs(toe), Math.abs(heel)), `${name} ${k} ticks after landing`).toBeLessThan(0.3);
			}
			const off = foot((tick + down - 1) % 24), late = foot((tick - 2 + 24) % 24);
			expect(off.heel - off.toe).toBeGreaterThan(0.25);
			expect(Math.abs(off.toe)).toBeLessThan(0.3);
			expect(late.toe - late.heel).toBeGreaterThan(0.1);
			// Moderate angles.
			const length = shape && 'sole' in shape ? shape.sole : 5;
			for (let t = 0; t < 24; t++) expect(Math.abs(foot(t).heel - foot(t).toe) / length).toBeLessThan(Math.sin(25 / 57.3));
		}
		expect(remarks(model, made.tracks, 24, { walk: true })).toEqual([]);
	});
	test('backwards the toes land first', () => {
		const model = pawed({ high: 12, sole: 7, foot: 'foot' }), made = walked(model, { backwards: true }, 24), foot = feet(model, made, 'left_hind_leg');
		const { tick } = made.walk!.lands.find(({ bone }) => bone === refOf(model, 'left_hind_leg'))!;
		expect(foot((tick + 1) % 24).heel).toBeGreaterThan(foot((tick + 1) % 24).toe + 0.2);
	});
	test('a planted foot stays level whatever the body does, and a pose may still raise its heel', () => {
		const model = pawed({ high: 12, sole: 7, foot: 'foot' }), legs = ['left_front_leg', 'right_front_leg', 'left_hind_leg', 'right_hind_leg'];
		const lunge = (heel: number) => make(model, { length: 20, plant: legs.slice(1), poses: [{ t: 8, bones: { body: { rot: [8, 10, 5], pos: [0, -2, -3] }, ...(heel && { left_hind_foot: { rot: [-heel, 0, 0] as Vec3 } }) }, feet: { left_front_leg: [0, 0, -4] } }] });
		const flat = lunge(0);
		for (const leg of legs.slice(1)) for (let t = 0; t <= 20; t++) for (const h of [feet(model, flat, leg, 'once')(t).toe, feet(model, flat, leg, 'once')(t).heel]) expect(Math.abs(h), `${leg} at ${t}`).toBeLessThan(0.2);
		expect(feet(model, flat, 'left_front_leg', 'once')(8)).toMatchObject({ toe: expect.closeTo(0, 1), heel: expect.closeTo(0, 1) });
		const raised = feet(model, lunge(20), 'left_hind_leg', 'once');
		expect(Math.abs(raised(8).toe)).toBeLessThan(0.1);
		expect(raised(8).heel).toBeCloseTo(7 * Math.sin(20 / 57.3), 0);
		// The toes it stands on do not move.
		expect(raised(8).z).toBeCloseTo(raised(0).z, 0);
	});
});

describe('stride', () => {
	test.each([[3, 5], [4, 5], [5, 3], [9, 7], [14, 14], [24, 17]])('legs of %i px on soles of %i px: nothing to say about a plain walk, with or without feet', (high, sole) => {
		for (const foot of ['foot', undefined]) for (const shin of high > 8 ? [true, false] : [false]) for (const two of [true, false]) {
			const model = pawed({ high, sole, foot, shin, two });
			// A stiff boot as long as its leg cannot be set down gently.
			const boot = !foot && sole >= high;
			expect(remarks(model, walked(model).tracks, 20, { walk: true }).filter((said) => !(boot && /^Moves in jerks/.test(said))), JSON.stringify({ foot, shin, two })).toEqual([]);
		}
	});
	test('a foot bone allows a longer stride than a stiff paw, and a speed keeps to it too', () => {
		const [stiff, free] = [pawed(), pawed({ foot: 'paw' })].map((model) => walked(model).walk!.stride);
		expect(free).toBeGreaterThan(stiff * 1.2);
		for (const foot of ['paw', undefined]) {
			const model = pawed({ high: 6, sole: 5, foot }), length = cycleOf({ walk: { speed: 0.03 } }, model)!, made = walked(model, { speed: 0.03 }, length);
			expect(made.walk!.stride / made.walk!.natural).toBeLessThan(1.15);
			expect(remarks(model, made.tracks, length, { walk: true })).toEqual([]);
		}
	});
});

describe('what a walk gets told', () => {
	test('a stiff paw on its tip needs a foot bone or a shorter stride, a leg that swings too far a shorter stride', () => {
		const stiff = pawed(), free = pawed({ foot: 'paw' });
		expect(remarks(stiff, walked(stiff, { stride: 5 }).tracks, 20, { walk: true })[0]).toMatch(/_leg~\w+ stands on its (toe tip|heel), tilted \d\d° at tick \d+: give it a foot bone or a shorter stride/);
		expect(remarks(free, walked(free, { stride: 5 }).tracks, 20, { walk: true }).join()).toMatch(/_leg~\w+ turns \d\d° at tick \d+, too far for 3 px of leg/);
	});
	/** Two feet on the floor on a belt, the third swings forward `up` px above it. */
	const steps = (model: Snapshot, up: number, skid = 0): Composed['tracks'] => ['left_front_leg', 'right_hind_leg', 'right_front_leg', 'left_hind_leg'].map((name, i) => ({
		bone: refOf(model, name), channel: 'position' as const,
		keys: i < 2 ? [key(0, [0, 0, -3]), key(6, [0, 0, skid && i ? skid : 0]), key(12, [0, 0, 3]), key(15, [0, 2, 0]), key(20, [0, 0, -3])] : [key(0, [0, 0, 1.5]), key(3, [0, 0, 3]), key(5, [0, up, 2]), key(9, [0, up, -2]), key(11, [0, 0, -3]), key(20, [0, 0, 1.5])],
	}));
	test('a foot in the air that brushes the floor needs lift, one that stands and slides needs something else', () => {
		const model = pawed();
		const brush = remarks(model, steps(model, 0.1), 20).join('\n');
		expect(brush).toMatch(/(right_front|left_hind)_leg~\w+ is on its way forward and brushes the floor.*It needs more lift there/);
		expect(brush).not.toMatch(/slides/);
		expect(remarks(model, steps(model, 2), 20).join('\n')).not.toMatch(/brushes|slides/);
		const skid = remarks(model, steps(model, 2, -2.5), 20).join('\n');
		expect(skid).toMatch(/slides on the floor while it stands.*the walk layer of bb_animate/);
		expect(skid).not.toMatch(/Use plant/);
		expect(remarks(model, steps(model, 0.1), 20, { walk: true }).join()).toMatch(/more lift: walk\.lift/);
	});
});
