import { apply, subtract, type Animation, type Key, type Motion, type MotionFrame, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { legOf } from './feet.ts';
import { numericTrack, round, type Playback } from './keys.ts';
import { length, Rig, type Offset, type Pose } from './space.ts';
import { findLegs } from './walk.ts';

export interface BoneMotion {
	bone: Ref;
	/** Largest turn away from rest, degrees, and the largest shift, pixels. */
	turn: number;
	shift: number;
	/** Range of the axis that turns most. */
	axis: string;
	/** Tick on which it is farthest from rest, and on which it moves fastest. */
	peak: number;
	fastest: number;
	speed: number;
	from: number;
	to: number;
	keys: number[];
}
export interface MotionReport {
	bones: BoneMotion[];
	/** Bones that stand in another pose than at rest without ever moving. */
	posed: string[];
	/** What a viewer would notice, worst first. Measured, not judged by taste. */
	remarks: string[];
}

const flat = (values: number[]) => values.map((v) => round(v, 1)).join(', ');

export function offsetsOf(rig: Rig, frame: MotionFrame): Pose {
	return (ref) => {
		const pose = frame.bones[ref];
		if (!pose) return undefined;
		const bone = rig.bone(ref);
		const base: Vec3 = (bone.parent && rig.bones.get(bone.parent)?.pivot) || [0, 0, 0];
		return { rotation: subtract(pose.rotation, bone.rotation), position: subtract(pose.position, subtract(bone.pivot, base)), scale: pose.scale } satisfies Offset;
	};
}

export function keyTicks(clip: Animation, bone: Ref): number[] {
	return [...new Set(clip.tracks.filter((track) => track.bone === bone).flatMap((track) => track.keys.map((key) => round(key.t, 2))))].sort((a, b) => a - b);
}

/** Reads a clip the way a viewer does: from the poses Blockbench itself computed for every tick. */
export function analyse(snapshot: Snapshot, clip: Animation, motion: Motion, playback: Playback): MotionReport {
	const rig = new Rig(snapshot);
	const { frames } = motion;
	const poses = frames.map((frame) => offsetsOf(rig, frame));
	const last = frames.length - 1;
	const zero: Offset = { rotation: [0, 0, 0], position: [0, 0, 0], scale: [1, 1, 1] };
	const bones: BoneMotion[] = [];
	const posed: string[] = [];
	const curves = new Map<Ref, Offset[]>();
	for (const { ref } of snapshot.bones) {
		const list = poses.map((pose) => pose(ref) ?? zero);
		const steps = list.map((o, i) => (i ? length(subtract(o.rotation, list[i - 1].rotation)) + 8 * length(subtract(o.position, list[i - 1].position)) + 60 * length(subtract(o.scale, list[i - 1].scale)) : 0));
		if (Math.max(...steps) < 0.02) {
			const { rotation: turn, position: shift } = list[0];
			if (length(turn) > 0.5 || length(shift) > 0.05) posed.push(`${ref} (${flat(turn)}°${length(shift) > 0.05 ? `, ${flat(shift)} px` : ''})`);
			continue;
		}
		curves.set(ref, list);
		const far = list.map((o) => length(o.rotation) + 8 * length(o.position));
		const ranges = [0, 1, 2].map((i) => [Math.min(...list.map((o) => o.rotation[i])), Math.max(...list.map((o) => o.rotation[i]))]);
		const main = [0, 1, 2].sort((a, b) => ranges[b][1] - ranges[b][0] - (ranges[a][1] - ranges[a][0]))[0];
		const fastest = steps.indexOf(Math.max(...steps));
		bones.push({
			bone: ref,
			turn: round(Math.max(...list.map((o) => length(o.rotation))), 1),
			shift: round(Math.max(...list.map((o) => length(o.position))), 2),
			axis: `${'xyz'[main]} ${round(ranges[main][0], 1)}..${round(ranges[main][1], 1)}`,
			peak: far.indexOf(Math.max(...far)),
			fastest,
			speed: round(fastest ? length(subtract(list[fastest].rotation, list[fastest - 1].rotation)) : 0, 1),
			from: Math.max(0, steps.findIndex((s) => s > 0.05) - 1),
			to: steps.findLastIndex((s) => s > 0.05),
			keys: keyTicks(clip, ref),
		});
	}
	const remarks: string[] = [];
	const loop = clip.loop === 'loop';

	// What the game cannot play as shown here.
	const tracks = clip.tracks;
	const count = (test: (key: Key) => boolean) => tracks.reduce((sum, track) => sum + track.keys.filter(test).length, 0);
	const lost = count((key) => key.interp === 'step' || (key.interp === 'bezier' && playback.id !== 'geckolib') || (!!key.easing && playback.id !== 'geckolib'));
	if (lost) remarks.push(`${lost} keys use step, bezier or an easing that ${playback.label} loses on export. bb_keys op "bake" rewrites them.`);
	const uneven = tracks.filter((track) => track.keys.some((key) => key.interp === 'catmullrom') && (loop || track.keys.some((key) => key.interp !== 'catmullrom')));
	if (uneven.length) remarks.push(`${uneven.length} tracks use catmullrom ${loop ? 'in a loop' : 'next to other keys'}: the game bends those segments differently from Blockbench. bb_keys op "bake" makes them equal.`);
	if (!playback.molang && tracks.some((track) => !numericTrack(track.keys))) remarks.push(`${playback.label} cannot play Molang.`);
	if (playback.id === 'vanilla' && clip.loop === 'hold') remarks.push('Vanilla keyframes have no hold-on-last-frame. Keep the AnimationState running in code, or end the clip at rest.');
	const off = count((key) => Math.abs(key.t - Math.round(key.t)) > 0.01);
	if (off) remarks.push(`${off} keys are not on whole ticks.`);

	// Everything at once.
	const movers = bones.filter((bone) => bone.turn > 1 || bone.shift > 0.15);
	if (movers.length >= 3) {
		const tally = (values: string[]): [string, number] => {
			const counts = new Map<string, number>();
			for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
			return [...counts].sort((a, b) => b[1] - a[1])[0];
		};
		const [ticks, twins] = tally(movers.map((bone) => bone.keys.join(' ')));
		if (twins / movers.length > 0.7 && ticks.includes(' ')) remarks.push(`${twins} of ${movers.length} moving bones have keys on exactly the same ticks (${ticks}). Shift the outer ones 1-3 ticks later: lag or overlap in bb_animate, op "shift" in bb_keys.`);
		const [tick, peaks] = tally(movers.map((bone) => String(bone.peak)));
		if (peaks / movers.length > 0.7) remarks.push(`${peaks} of ${movers.length} moving bones reach their extreme on the same tick (${tick}).`);
	}

	// One action: is there a wind-up, a fast part and an end?
	const lead = [...bones].sort((a, b) => b.speed - a.speed)[0];
	if (!loop && lead && lead.turn > 12) {
		const list = curves.get(lead.bone)!;
		const step = (i: number) => subtract(list[i].rotation, list[i - 1].rotation);
		const total = list.reduce((sum, _o, i) => sum + (i ? length(step(i)) : 0), 0);
		const best = Math.max(...list.map((_o, i) => (i > 1 ? length(step(i)) + length(step(i - 1)) : 0)));
		if (best < total * 0.3 && last > 6) remarks.push(`No fast part: the quickest 2 ticks of ${lead.bone} cover ${Math.round((best / total) * 100)}% of its way. A hit covers about half of it in 1-3 ticks.`);
		const blow = step(lead.fastest);
		const earlier = list.slice(1, lead.fastest).map((_o, i) => step(i + 1));
		const against = earlier.reduce((sum, s) => sum + Math.min(0, s[0] * blow[0] + s[1] * blow[1] + s[2] * blow[2]) / length(blow), 0);
		if (-against < length(blow) * 0.15) remarks.push(`${lead.bone} strikes at tick ${lead.fastest} without moving the other way first.`);
		const ending = length(step(last));
		if (ending > 4) remarks.push(`${lead.bone} still turns ${round(ending, 1)}° on the last tick: the clip stops dead.`);
	}
	if (clip.loop === 'once') {
		const open = bones.filter(({ bone }) => length(curves.get(bone)![last].rotation) > 2 || length(curves.get(bone)![last].position) > 0.25);
		if (open.length) remarks.push(`Ends away from rest: ${open.slice(0, 4).map(({ bone }) => `${bone} ${round(length(curves.get(bone)![last].rotation), 1)}°`).join(', ')}. The next clip has to blend from there.`);
	}
	if (loop) {
		for (const { bone } of bones) {
			const list = curves.get(bone)!;
			const jump = length(subtract(list[last].rotation, list[0].rotation)), hop = length(subtract(list[last].position, list[0].position));
			if (jump > 0.5 || hop > 0.05) remarks.push(`${bone} jumps by ${round(jump, 1)}° / ${round(hop, 2)} px when the loop starts over.`);
			else if (last > 2) {
				const bend = (a: number, b: number, c: number) => length(subtract(subtract(list[c].rotation, list[b].rotation), subtract(list[b].rotation, list[a].rotation)));
				const inside = Math.max(...Array.from({ length: last - 1 }, (_, i) => bend(i, i + 1, i + 2)));
				const seam = length(subtract(subtract(list[1].rotation, list[0].rotation), subtract(list[last].rotation, list[last - 1].rotation)));
				if (seam > 1.5 && seam > inside * 1.3) remarks.push(`${bone} changes speed by ${round(seam, 1)}°/tick at the loop point: a hitch in every cycle.`);
			}
		}
	}

	// Feet and floor.
	const visible = snapshot.cubes.filter((cube) => cube.visible);
	const lowest = (pose?: Pose) => {
		const worlds = new Map(snapshot.bones.map((bone) => [bone.ref, rig.world(bone.ref, pose)]));
		return Math.min(...visible.flatMap((cube) => rig.corners(cube).map((p) => (cube.parent ? apply(worlds.get(cube.parent)!, p) : p)[1])));
	};
	if (visible.length) {
		const floor = lowest();
		const depths = poses.map((pose) => lowest(pose) - floor);
		const under = Math.min(...depths), over = Math.min(...depths.slice(0, last + 1).filter((d) => d > 0.5).concat(Infinity));
		if (under < -0.5) remarks.push(`Sinks ${round(-under, 1)} px below its standing height at tick ${depths.indexOf(under)}.`);
		const floating = depths.filter((d) => d > 0.5).length;
		if (floating && over < Infinity && loop && floating > last * 0.9) remarks.push(`Floats: nothing touches the floor on ${floating} of ${last + 1} ticks.`);
	}
	const slides: { bone: Ref; by: number; t: number }[] = [];
	const contacts: { bone: Ref; t: number; v: Vec3 }[] = [];
	for (const ref of findLegs(rig)) {
		const leg = legOf(rig, ref);
		if (!leg || leg.floor > 0.6) continue;
		const holder = leg.foot[0].parent!;
		const spots = poses.map((pose) => apply(rig.world(holder, pose), leg.sole));
		const down = poses.map((pose) => Math.min(...leg.foot.flatMap((cube) => rig.corners(cube).map((p) => apply(rig.world(holder, pose), p)[1]))) - leg.floor < 0.25);
		for (let i = 1; i <= last; i++) if (down[i] && down[i - 1]) contacts.push({ bone: ref, t: i, v: [spots[i][0] - spots[i - 1][0], 0, spots[i][2] - spots[i - 1][2]] });
	}
	if (contacts.length) {
		// A walk on the spot moves the floor. All feet that stand have to move with it, whatever its speed.
		const median = (i: number) => contacts.map((c) => c.v[i]).sort((a, b) => a - b)[Math.floor(contacts.length / 2)];
		const belt: Vec3 = [median(0), 0, median(2)];
		for (const { bone, t, v } of contacts) slides.push({ bone, t, by: length(subtract(v, belt)) });
		const worst = slides.sort((a, b) => b.by - a.by)[0];
		const total = slides.reduce((sum, s) => sum + s.by, 0) / Math.max(1, new Set(slides.map((s) => s.bone)).size);
		if (worst.by > 0.25 && total > 1) remarks.push(`${worst.bone} slides on the floor, worst at tick ${worst.t} (${round(worst.by, 2)} px in one tick, ${round(total, 1)} px per foot in all). Use plant or feet in bb_animate.`);
	}
	return { bones, posed, remarks };
}

export function describe({ bones, posed }: MotionReport, limit = 40): string[] {
	const lines = bones.slice(0, limit).map((b) => {
		const parts = [b.turn >= 0.1 ? `turns ${b.turn}° (${b.axis})` : '', b.shift >= 0.02 ? `shifts ${b.shift} px` : '', `farthest t${b.peak}`, `fastest t${b.fastest}${b.speed >= 0.1 ? ` (${b.speed}°/tick)` : ''}`, `moves t${b.from}-${b.to}`, `keys ${b.keys.join(' ') || 'none'}`];
		return `${b.bone}: ${parts.filter(Boolean).join(', ')}`;
	});
	if (posed.length) lines.push(`Held still all through the clip: ${posed.join(', ')}`);
	if (bones.length > limit) lines.push(`… ${bones.length - limit} more bones, name them in bones`);
	return lines;
}
/** Values tick by tick, for the bones asked for. */
export function table(snapshot: Snapshot, motion: Motion, bones: Ref[], from: number, to: number): string[] {
	const rig = new Rig(snapshot);
	const frames = motion.frames.filter((frame) => frame.t >= from && frame.t <= to);
	return bones.flatMap((bone) => {
		const list = frames.map((frame) => ({ t: frame.t, o: offsetsOf(rig, frame)(bone) }));
		const rows: string[] = [];
		if (list.some(({ o }) => o && length(o.rotation) > 0.05)) rows.push(`${bone} rot: ${list.map(({ t, o }) => `t${t} ${flat(o?.rotation ?? [0, 0, 0])}`).join(' | ')}`);
		if (list.some(({ o }) => o && length(o.position) > 0.01)) rows.push(`${bone} pos: ${list.map(({ t, o }) => `t${t} ${(o?.position ?? [0, 0, 0]).map((v) => round(v, 2)).join(', ')}`).join(' | ')}`);
		return rows.length ? rows : [`${bone}: at rest`];
	});
}
