import type { Ref } from '@bbmcp/contract';
import type { Curve } from './keys.ts';
import type { Rig } from './space.ts';
import type { Stage } from './stage.ts';

const TAU = Math.PI * 2;
const TORSO = /chest|torso|spine|waist|abdomen|belly|ribs|thorax|hips|pelvis|upper_?body|g(ö|o)vde/i, NECK = /neck|boyun/i, HEAD = /head|skull|kafa/i, ARM = /arm(?!o)|wing|kol/i, LIMB = /arm(?!o)|leg|wing|hand|foot|paw|tail|ear|cloak|cape|cloth|hair|hammer|sword|shield/i;

/** The parts that carry a body, found by their names. */
export interface Trunk {
	torso: Ref[];
	neck?: Ref;
	head?: Ref;
	arms: Ref[];
}
export function trunkOf(rig: Rig, body: Ref | undefined): Trunk {
	const inside = rig.snapshot.bones.filter(({ ref }) => ref !== body && (!body || rig.ancestors(ref).includes(body)));
	const name = (ref: Ref) => rig.bone(ref).name;
	/** Not part of a limb or of something the body wears. */
	const plain = inside.filter(({ ref }) => ![ref, ...rig.ancestors(ref)].some((at) => at !== body && LIMB.test(name(at))));
	const depth = (ref: Ref) => rig.ancestors(ref).length;
	const torso = plain.filter(({ name }) => TORSO.test(name)).map(({ ref }) => ref).sort((a, b) => depth(a) - depth(b));
	const top = (list: Ref[]) => list.filter((ref) => !rig.ancestors(ref).some((at) => list.includes(at)));
	return {
		torso,
		neck: plain.find(({ name }) => NECK.test(name))?.ref,
		head: plain.find(({ name }) => HEAD.test(name))?.ref,
		arms: top(inside.filter((bone) => ARM.test(bone.name) && rig.cubes(bone.ref).length).map(({ ref }) => ref)),
	};
}

export interface SpinePlan {
	bones: Ref[];
	neck?: Ref;
	/** Share of the usual amount. */
	amount: number;
	/** Bones that already have a movement of their own. */
	taken: Set<Ref>;
}
/** What a walk looks like from above the legs. `beat`: 0..1 over the cycle, 0 when the left foot lands. `sink`: 1 when the body is lowest. */
export interface Beat {
	upright: boolean;
	yaw: number;
	roll: number;
	middle: number;
	beat(t: number): number;
	sink(t: number): number;
}
/**
 * A trunk is no box on legs. Upright, the chest turns against the hips and answers a moment later. On four legs a wave runs from the hips to the
 * shoulders, and the neck gives way at every landing. Returns the bones it moved.
 */
export function spine(stage: Stage, { bones, neck, amount, taken }: SpinePlan, { upright, yaw, roll, middle, beat, sink }: Beat): Ref[] {
	const { rig } = stage;
	const moved: Ref[] = [];
	bones.forEach((bone, i) => {
		if (taken.has(bone)) return;
		moved.push(bone);
		const late = 0.05 * (i + 1), share = amount / Math.sqrt(bones.length);
		if (upright) {
			const turn: Curve = (t) => [-1.1 * share * sink(t - 2 - i), 1.7 * yaw * share * Math.cos(TAU * (beat(t) - late)), 1.3 * roll * share * Math.cos(TAU * (beat(t) - 0.28 - late))];
			return void stage.add(bone, 'rotation', turn);
		}
		const cubes = rig.cubes(bone), z = cubes.length ? cubes.reduce((sum, cube) => sum + (cube.from[2] + cube.to[2]) / 2, 0) / cubes.length : rig.bone(bone).pivot[2];
		const front = z < middle ? 1 : -1;
		stage.add(bone, 'rotation', (t) => [front * 0.9 * share * Math.cos(TAU * 2 * (beat(t) - (front > 0 ? 0.2 : 0.1))), front * (1.2 + yaw) * share * Math.cos(TAU * (beat(t) - (front > 0 ? 0.14 : 0.04))), (0.6 + roll) * share * Math.cos(TAU * (beat(t) - (front > 0 ? 0.4 : 0.25)))]);
	});
	if (neck && !taken.has(neck)) {
		moved.push(neck);
		stage.add(neck, 'rotation', (t) => [-(upright ? 1.2 : 2.2) * amount * sink(t - 2.5), 0, 0]);
	}
	return moved;
}

export interface IdlePlan {
	amount: number;
	body?: Ref;
	trunk: Trunk;
	taken: Set<Ref>;
	/** Shortest leg, pixels. */
	reach: number;
	weight: boolean;
}
/**
 * Standing still without being switched off: breath that starts in the chest and arrives in arms and head later, weight that wanders from one leg to
 * the other, a head that never quite rests. Every part has its own slow rhythm and all of them fit the loop, so nothing repeats before the clip does.
 */
export function idle(stage: Stage, { amount, body, trunk, taken, reach, weight }: IdlePlan): { moved: Ref[]; left: Ref[] } {
	const { rig, length } = stage;
	const moved = new Set<Ref>(), left = new Set<Ref>();
	// On a small body the same angle moves next to nothing.
	const angle = Math.min(2, Math.max(1, 9 / reach));
	const add = (bone: Ref | undefined, channel: 'rotation' | 'position', curve: Curve) => {
		if (!bone) return;
		if (taken.has(bone)) return void left.add(bone);
		moved.add(bone);
		stage.add(bone, channel, (t) => curve(t).map((v) => v * amount * (channel === 'rotation' ? angle : 1)) as ReturnType<Curve>);
	};
	const breaths = Math.max(1, Math.round(length / (reach < 6 ? 42 : 58))), period = length / breaths;
	/** 0 empty, 1 full. In is quicker than out, and no breath is as deep as the last one. */
	const breath = (t: number) => {
		const u = t / period, x = u - Math.floor(u), turn = Math.floor(u) % breaths;
		const deep = breaths > 1 ? 1 + 0.16 * Math.cos(TAU * ((turn + smooth((x - 0.85) / 0.15)) / breaths) + 0.6) : 1;
		return deep * (x < 0.4 ? smooth(x / 0.4) : 1 - smooth((x - 0.44) / 0.5));
	};
	/** Slow and never even: a few whole waves per loop. Between -1 and 1. */
	const drift = (seed: number, waves = [1, 2, 3]) => (t: number) => waves.reduce((sum, n, i) => sum + Math.sin(TAU * ((n * t) / length + seed * (0.37 + i * 0.61))) / (i + 1), 0) / 1.5;
	const chest = trunk.torso.at(-1);
	const big = Math.min(1.6, Math.max(0.8, reach / 12));
	add(chest ?? body, 'rotation', (t) => [1.3 * breath(t), 0, 0]);
	if (chest && trunk.torso.length > 1) add(trunk.torso[0], 'rotation', (t) => [-0.6 * breath(t - 2), 0, 0]);
	if (body) {
		const [side, turn] = [drift(1, [1, 2]), drift(4, [1, 3])];
		add(body, 'position', (t) => [weight ? 0.45 * big * side(t) : 0, 0.22 * big * (breath(t - 3) - 0.5), 0]);
		add(body, 'rotation', (t) => [0, 0.8 * turn(t), weight ? 0.9 * side(t - 4) : 0]);
	}
	const [yaw, pitch, tilt] = [drift(7, [1, 2, 3]), drift(9, [2, 3, 5]), drift(12, [1, 3, 4])];
	add(trunk.neck, 'rotation', (t) => [-0.7 * breath(t - 3) + 0.5 * pitch(t + 3), 0.9 * yaw(t + 3), 0]);
	add(trunk.head, 'rotation', (t) => [-0.4 * breath(t - 5) + 1.1 * pitch(t), 2 * yaw(t), 0.9 * tilt(t)]);
	for (const arm of trunk.arms) {
		const right = rig.bone(arm).pivot[0] > 0 ? 1 : -1, own = drift(right * 3 + 5, [1, 2]);
		add(arm, 'rotation', (t) => [-0.8 * breath(t - 4) + 0.8 * own(t), 0, right * (0.9 * breath(t - 4) + 0.4 * own(t + 5))]);
	}
	return { moved: [...moved], left: [...left] };
}
const smooth = (x: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, x)))) / 2;
