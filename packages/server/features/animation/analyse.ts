import { apply, subtract, type Animation, type Key, type Motion, type MotionFrame, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { clipKind, strikingChain, stutterOf } from '@bbmcp/quality';
import { flatFoot, legOf, soleAt, type Leg } from './feet.ts';
import { jolt } from './flow.ts';
import { byTime, curveOf, numericTrack, round, type Playback } from './keys.ts';
import { between, direction, invert, length, Rig, turnOnly, type Offset, type Pose } from './space.ts';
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
	/** Way of its far end in the fastest tick, pixels. */
	power: number;
}
/** What is known about a clip beyond its keys: the plan it was made from. */
export interface Plan {
	hit?: { t: number; bone: Ref };
	hits?: { t: number; bone: Ref }[];
	/** It begins and ends in the pose of another clip. */
	joined?: { start: boolean; end: boolean };
	/** Legs whose feet are sent somewhere on purpose. */
	feet?: Ref[];
	/** The walk layer made the steps. */
	walk?: boolean;
}
export interface MotionReport {
	/** The striking bone, then what it hangs on, then the rest, fastest first. */
	bones: BoneMotion[];
	/** Bones that stand in another pose than at rest without ever moving. */
	posed: string[];
	/** What a viewer would notice, worst first. Measured, not judged by taste. */
	remarks: string[];
}

/** A jump in pace that anybody sees, pixels per tick. */
const JERK = 1.5;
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
export function analyse(snapshot: Snapshot, clip: Animation, motion: Motion, playback: Playback, plan: Plan = {}): MotionReport {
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
			power: 0,
		});
	}
	/** Turn and shift together, as pixels at the far end of a bone. */
	const steps = (bone: Ref): number[][] => {
		const list = curves.get(bone)!, k = rig.radius(bone) / 57.3;
		return list.slice(1).map((o, i) => [...subtract(o.rotation, list[i].rotation).map((v) => v * k), ...subtract(o.position, list[i].position)]);
	};
	const size = (v: number[]) => Math.hypot(...v);
	for (const bone of bones) bone.power = Math.max(...steps(bone.bone).map(size));
	bones.sort((a, b) => b.power - a.power);
	const remarks: string[] = [];
	const loop = clip.loop === 'loop';

	// What the game cannot play as shown here.
	const tracks = clip.tracks;
	const count = (test: (key: Key) => boolean) => tracks.reduce((sum, track) => sum + track.keys.filter(test).length, 0);
	const lost = count((key) => key.interp === 'step' || (key.interp === 'bezier' && playback.id !== 'geckolib') || (!!key.easing && playback.id !== 'geckolib'));
	if (lost) remarks.push(`${lost} keys use step, bezier or an easing that ${playback.label} loses on export. bb_keys op "bake" rewrites them.`);
	if (!playback.molang && tracks.some((track) => !numericTrack(track.keys))) remarks.push(`${playback.label} cannot play Molang.`);
	if (playback.id === 'vanilla' && clip.loop === 'hold') remarks.push('Vanilla keyframes have no hold-on-last-frame. Keep the AnimationState running in code, or end the clip at rest.');
	const off = count((key) => Math.abs(key.t - Math.round(key.t)) > 0.01);
	if (off) remarks.push(`${off} keys are not on whole ticks.`);

	// Everything at once. Smooth keys sit at even distances and say nothing about when a bone moves.
	const evenly = (bone: Ref) => { const keys = tracks.filter((track) => track.bone === bone).flatMap((track) => track.keys); return keys.filter(({ interp }) => interp === 'catmullrom').length > keys.length / 2; };
	const movers = bones.filter((bone) => bone.turn > 1 || bone.shift > 0.15);
	if (movers.length >= 3) {
		const tally = (values: string[]): [string, number] => {
			const counts = new Map<string, number>();
			for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
			return [...counts].sort((a, b) => b[1] - a[1])[0];
		};
		const [ticks, twins] = tally(movers.map((bone) => (evenly(bone.bone) ? bone.bone : bone.keys.join(' '))));
		// A short walk has a key on every tick, and then it says nothing.
		if (twins / movers.length > 0.7 && ticks.includes(' ') && ticks.split(' ').length <= last * 0.8) remarks.push(`${twins} of ${movers.length} moving bones have keys on exactly the same ticks (${ticks}). Shift the outer ones 1-3 ticks later: lag or overlap in bb_animate, op "shift" in bb_keys.`);
		const [tick, peaks] = tally(movers.map((bone) => String(bone.peak)));
		if (peaks / movers.length > 0.7 && !plan.joined) remarks.push(`${peaks} of ${movers.length} moving bones reach their extreme on the same tick (${tick}).`);
	}

	// One blow: a wind-up, one fast movement and an end. Judged on what hits, not on the ears.
	const parentOf = (ref: Ref) => rig.bones.get(ref)?.parent ?? null;
	const line = plan.hit && rig.bones.has(plan.hit.bone) ? [plan.hit.bone, ...rig.ancestors(plan.hit.bone)].reverse() : [], known = line.some((ref) => curves.has(ref)) ? line : null;
	const chain = loop ? [] : known ? known.flatMap((ref) => bones.find(({ bone }) => bone === ref) ?? [])
		: clipKind(clip.name) === 'attack' ? (strikingChain(bones.map((m) => ({ ...m, bone: rig.bone(m.bone) })), parentOf, clip.name)?.chain.map((m) => bones.find(({ bone }) => bone === m.bone.ref)!) ?? []) : [];
	const striker = chain[chain.length - 1];
	if (striker && last > 6) {
		const parts = chain.map(({ bone, power }) => {
			const list = steps(bone), sizes = list.map(size), top = sizes.indexOf(Math.max(...sizes)), blow = list[top];
			const along = list.map((step) => step.reduce((dot, v, k) => dot + v * blow[k], 0) / (sizes[top] || 1));
			const against = along.slice(0, top).reduce((sum, v) => sum - Math.min(0, v), 0);
			// The swing itself, without the way back.
			let [first, end] = [top, top];
			while (first > 0 && along[first - 1] > 0) first--;
			while (end < last - 1 && along[end + 1] > 0) end++;
			const swing = sizes.slice(first, end + 1), quick = Math.max(...swing.map((v, i) => v + (swing[i - 1] ?? 0))) / swing.reduce((a, b) => a + b, 0);
			const breaks = ([['rotation', 2.5, '°'], ['position', 0.5, ' px']] as const).flatMap(([channel, least, unit]) => {
				const found = stutterOf(curves.get(bone)!.map((o) => o[channel]), least);
				// Right on a known blow that is the recoil.
				return found && !(plan.hits ?? (plan.hit ? [plan.hit] : [])).some(({ t }) => Math.abs(found.from - t) <= 1) ? [{ bone, unit, ...found, weight: (found.reached - found.back) / least }] : [];
			});
			return { bone, power, quick, ticks: swing.length, woundUp: against >= size(blow) * 0.15, breaks };
		}).filter(({ power }) => power > 0.35 * striker.power || power > 1);
		const [twice] = parts.flatMap(({ breaks }) => breaks).sort((a, b) => b.weight - a.weight);
		if (twice && !/death|die|dead|hurt|fall|pounce|leap|jump/i.test(clip.name)) remarks.push(`Strikes twice: ${twice.bone} comes forward until tick ${twice.from}, drifts back ${round(twice.reached - twice.back, 1)}${twice.unit} until tick ${twice.to} and starts again. One blow is one movement that gets faster: take out the keys or the pose in between, or set overshoot 0 there.`);
		const best = parts.reduce((a, b) => (b.quick > a.quick ? b : a));
		const own = parts.find(({ bone }) => bone === striker.bone) ?? best;
		if (best.quick < 0.35) remarks.push(`No fast part: ${striker.bone} swings for ${own.ticks} ticks, and the quickest 2 cover ${Math.round(own.quick * 100)}% of it. A hit covers about half of it in 1-3 ticks.`);
		if (!parts.some(({ woundUp }) => woundUp)) remarks.push(`${striker.bone} strikes at tick ${striker.fastest} without moving the other way first.`);
	}
	// Where the pace jumps. Between two ticks the eye follows speed, not place.
	const hits = plan.hits ?? (plan.hit ? [plan.hit] : striker ? [{ t: striker.fastest + 1 }] : []);
	const jerks = tracks.flatMap((track) => {
		if (track.keys.length < 2 || !numericTrack(track.keys)) return [];
		const keys = byTime(track.keys), curve = curveOf(keys, clip.loop), scale = track.channel === 'position' ? 1 : rig.radius(track.bone) / (track.channel === 'rotation' ? 57.3 : 1);
		// The faster something swings, the more of a change goes unnoticed.
		const still = Math.max(JERK, 0.3 * scale * Math.max(...Array.from({ length: clip.length }, (_, t) => length(subtract(curve(t + 1), curve(t))))));
		return keys.flatMap(({ t, post }) => {
			// A blow stops hard, on its tick and in the bones just behind it.
			if (post || hits.some((hit) => t >= hit.t - 3 && t <= hit.t + 1)) return [];
			const by = jolt(curve, [{ t, v: [0, 0, 0], interp: 'linear' }], clip.length, loop) * scale;
			return by > still ? [{ bone: track.bone, t, by }] : [];
		});
	}).sort((x, y) => y.by - x.by);
	if (jerks.length) remarks.push(`Moves in jerks: ${jerks[0].bone} changes its pace by ${round(jerks[0].by, 1)} px per tick at once on tick ${round(jerks[0].t, 1)}${jerks.length > 1 ? `, and ${jerks.length - 1} more keys jolt` : ''}. bb_keys op "smooth" spreads that; leave a blow out of it.`);
	// Something that turns round at full speed between two ticks: cloth kicked by a leg, a limit that flips.
	const flips = bones.flatMap(({ bone }) => {
		const list = steps(bone).map((step) => step.slice(0, 3)), sizes = list.map((step) => size(step)), angle = (step: number[]) => (size(step) / Math.max(rig.radius(bone), 1e-6)) * 57.3;
		return list.flatMap((step, t) => {
			const next = list[t + 1];
			if (!next || hits.some((hit) => t + 1 >= hit.t - 1 && t + 1 <= hit.t + 2)) return [];
			const least = Math.min(sizes[t], sizes[t + 1]), back = step.reduce((sum, v, k) => sum + v * next[k], 0) < -0.5 * sizes[t] * sizes[t + 1];
			return (back && least > 1.2 && Math.min(angle(step), angle(next)) > 25) || Math.max(angle(step), angle(next)) > 50 && Math.abs(sizes[t] - sizes[t + 1]) > 0.6 * Math.max(sizes[t], sizes[t + 1]) && !chain.some((one) => one.bone === bone) ? [{ bone, t: t + 1, by: Math.max(angle(step), angle(next)) }] : [];
		});
	}).sort((a, b) => b.by - a.by);
	if (flips.length) remarks.push(`Whips around: ${flips[0].bone} turns ${Math.round(flips[0].by)}° in one tick at tick ${flips[0].t}${new Set(flips.map(({ bone }) => bone)).size > 1 ? `, and so do ${[...new Set(flips.map(({ bone }) => bone))].slice(1, 4).join(', ')}` : ''}. For a dragged part take a smaller amount or avoid: [] (or only the legs), for a posed one more ticks.`);
	const lead = striker ?? bones[0];
	if (!loop && lead && last > 1 && !plan.joined?.end) {
		const list = curves.get(lead.bone)!, ending = length(subtract(list[last].rotation, list[last - 1].rotation));
		if (ending > 4) remarks.push(`${lead.bone} still turns ${round(ending, 1)}° on the last tick: the clip stops dead.`);
	}
	if (clip.loop === 'once' && !plan.joined?.end) {
		const open = bones.filter(({ bone }) => length(curves.get(bone)![last].rotation) > 2 || length(curves.get(bone)![last].position) > 0.25);
		if (open.length) remarks.push(`Ends away from rest: ${open.slice(0, 4).map(({ bone }) => `${bone} ${round(length(curves.get(bone)![last].rotation), 1)}°`).join(', ')}. The next clip has to blend from there.`);
	}
	// Feet, tick by tick.
	const feet = findLegs(rig).flatMap((ref) => {
		const leg = legOf(rig, ref);
		if (!leg || leg.floor > 0.6) return [];
		const soles = poses.map((pose) => soleAt(rig, leg, pose));
		const spots = poses.map((pose) => apply(rig.world(leg.foot[0].parent, pose), leg.sole));
		return [{ leg, soles, spots, down: soles.map((points) => Math.min(...points.map((p) => p[1])) - leg.floor < 0.25) }];
	});
	if (loop) {
		// A foot that comes down stops in one tick, and one that leaves starts in one. That tick may be the seam.
		const lands = new Set(feet.filter(({ down }) => plan.walk || new Set([down[last - 2], down[last - 1], down[0], down[1], down[2]]).size > 1).flatMap(({ leg }) => [leg.bone, leg.lower, leg.ankle]));
		for (const { bone } of bones) {
			const list = curves.get(bone)!;
			const jump = length(subtract(list[last].rotation, list[0].rotation)), hop = length(subtract(list[last].position, list[0].position));
			if (jump > 0.5 || hop > 0.05) remarks.push(`${bone} jumps by ${round(jump, 1)}° / ${round(hop, 2)} px when the loop starts over.`);
			else if (last > 2 && !lands.has(bone)) {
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
		return visible.map((cube) => ({ cube, y: Math.min(...rig.corners(cube).map((p) => (cube.parent ? apply(worlds.get(cube.parent)!, p) : p)[1])) })).reduce((low, part) => (part.y < low.y ? part : low));
	};
	// What flies is off the ground on purpose.
	const flies = !!snapshot.meta.brief?.limits?.floating || /(^|[_.])(fly|flying|flight|flap|glide|hover|swim|float|soar|dive)/i.test(clip.name);
	if (visible.length && !flies) {
		const floor = lowest().y;
		const lows = poses.map(lowest), depths = lows.map(({ y }) => y - floor);
		const under = Math.min(...depths), over = Math.min(...depths.slice(0, last + 1).filter((d) => d > 0.5).concat(Infinity));
		const deep = depths.indexOf(under), digs = (plan.hits ?? (plan.hit ? [plan.hit] : [])).some(({ t, bone }) => deep >= t - 1 && deep <= t + 12 && [bone, ...rig.inside(bone)].includes(lows[deep].cube.parent ?? ''));
		// A hammer may go into the ground it hits.
		if (under < (digs ? -4 : -0.5)) remarks.push(`Sinks into the floor: ${lows[depths.indexOf(under)].cube.ref} by ${round(-under, 1)} px at tick ${depths.indexOf(under)}.`);
		const floating = depths.filter((d) => d > 0.5).length;
		if (floating && over < Infinity && loop && floating > last * 0.9) remarks.push(`Floats: nothing touches the floor on ${floating} of ${last + 1} ticks.`);
	}
	const contacts: { bone: Ref; t: number; v: Vec3; edge: Vec3 }[] = [];
	for (const { leg, soles, spots, down } of feet) {
		const hips = poses.map((pose) => apply(rig.world(rig.bone(leg.bone).parent, pose), rig.bone(leg.bone).pivot));
		// A body that lunges takes its feet along, and a foot that was sent somewhere went there on purpose.
		const meant = (i: number) => !loop && (plan.feet?.includes(leg.bone) || Math.hypot(hips[i][0] - hips[i - 1][0], hips[i][2] - hips[i - 1][2]) > 0.5);
		for (let i = 1; i <= last; i++) {
			if (!down[i] || !down[i - 1] || meant(i)) continue;
			const [was, is] = [soles[i - 1], soles[i]], heights = is.map((p, k) => p[1] + was[k][1]), k = heights.indexOf(Math.min(...heights));
			const way = (a: Vec3, b: Vec3): Vec3 => [b[0] - a[0], 0, b[2] - a[2]];
			contacts.push({ bone: leg.bone, t: i, v: way(spots[i - 1], spots[i]), edge: way(was[k], is[k]) });
		}
	}
	// A walk on the spot moves the floor. All feet that stand have to move with it, whatever its speed.
	const median = (i: number) => contacts.map((c) => c.v[i]).sort((a, b) => a - b)[Math.floor(contacts.length / 2)] ?? 0;
	const belt: Vec3 = [median(0), 0, median(2)], pace = length(belt);
	const walks = loop && feet.length > 1 && (clipKind(clip.name) === 'walk' || pace > 0.1);
	// A stepping foot that rolls over its toes does not slide, so either its middle or the edge it touches with has to keep up.
	const slides = contacts.map(({ bone, t, v, edge }) => ({ bone, t, by: Math.min(length(subtract(v, belt)), walks ? length(subtract(edge, belt)) : Infinity), swings: walks && pace > 0.1 && v[0] * belt[0] + v[2] * belt[2] < 0 }));
	const tall = Math.max(1, ...feet.map(({ leg }) => leg.reach / 14));
	const worstOf = (list: typeof slides) => {
		const worst = list.reduce((a, b) => (b.by > a.by ? b : a), { bone: '', t: 0, by: 0, swings: false });
		const total = list.reduce((sum, { by }) => sum + by, 0) / Math.max(1, new Set(list.map(({ bone }) => bone)).size);
		// What is small against the step or the body is not seen.
		return worst.by > Math.max(0.25 * tall, 0.25 * pace) && total > tall ? { ...worst, said: `worst at tick ${worst.t} (${round(worst.by, 2)} px in one tick, ${round(total, 1)} px per foot in all)` } : null;
	};
	const slips = worstOf(slides.filter(({ swings }) => !swings)), brushes = worstOf(slides.filter(({ swings }) => swings));
	// From one stance to another feet do move with the ground of the walk.
	if (slips && !(plan.joined?.start && plan.joined.end && !plan.hit)) remarks.push(`${slips.bone} slides on the floor while it stands, ${slips.said}. ${walks ? `In a walk every standing foot moves back at one speed, here ${round(pace, 2)} px per tick: ${plan.walk ? 'shorten walk.stride, or take out what else moves the leg' : 'the walk layer of bb_animate works that out'}.` : 'Use plant or feet in bb_animate.'}`);
	if (brushes) remarks.push(`${brushes.bone} is on its way forward and brushes the floor, ${brushes.said}. It needs more lift${plan.walk ? ': walk.lift' : ' there'}.`);
	if (walks) remarks.push(...feet.flatMap((foot) => stiff(rig, foot, poses)).sort((a, b) => b.over - a.over).slice(0, 2).map(({ said }) => said));
	bones.sort((a, b) => chain.indexOf(b) - chain.indexOf(a));
	return { bones, posed, remarks };
}

/** A leg that swings too far for its length, or a flat foot that stands on its edge. */
function stiff(rig: Rig, { leg, down }: { leg: Leg; down: boolean[] }, poses: Pose[]): { over: number; said: string }[] {
	const { bone, ankle } = leg, holder = leg.foot[0].parent!, tip = ankle ? rig.bone(ankle).parent! : holder;
	const line = (pose?: Pose) => subtract(apply(rig.world(tip, pose), ankle ? rig.bone(ankle).pivot : leg.sole), apply(rig.world(bone, pose), rig.bone(bone).pivot));
	const turns = poses.map((pose) => between(line(), line(pose)).angle * 57.3);
	const home = invert(turnOnly(rig.world(holder)));
	// Height of the toes over the heel for a sole of length 1.
	const tilts = poses.map((pose, i) => (down[i] && flatFoot(leg) ? direction(turnOnly(rig.world(holder, pose)), direction(home, [0, 0, -1]))[1] : 0));
	const turn = Math.max(...turns), tilt = tilts.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0), pitch = Math.asin(Math.min(1, Math.abs(tilt))) * 57.3;
	const less = ankle ? `turn ${ankle} back against the leg, or take a shorter stride` : 'give it a foot bone or a shorter stride';
	if (pitch > 28) return [{ over: pitch / 27, said: `${bone} stands on its ${tilt < 0 ? 'toe tip' : 'heel'}, tilted ${Math.round(pitch)}° at tick ${tilts.indexOf(tilt)}: ${less}.` }];
	return turn > 40 ? [{ over: turn / 40, said: `${bone} turns ${Math.round(turn)}° at tick ${turns.indexOf(turn)}, too far for ${round(leg.span, 1)} px of leg: take a shorter stride.` }] : [];
}

/** One line per bone. `keys` also lists where the keys are, which only matters to somebody who wants to change them. */
export function describe({ bones, posed }: MotionReport, options: { limit: number; keys?: boolean; only?: Ref[] }): string[] {
	const { limit, keys, only } = options;
	const wanted = only ? bones.filter(({ bone }) => only.includes(bone)) : bones;
	const lines = wanted.slice(0, limit).map((b) => {
		const parts = [b.turn >= 0.1 ? `turns ${b.turn}° (${b.axis})` : '', b.shift >= 0.02 ? `shifts ${b.shift} px` : '', `fastest t${b.fastest}${b.speed >= 0.1 ? ` (${b.speed}°/tick)` : ''}`, `farthest t${b.peak}`];
		if (keys) parts.push(`moves t${b.from}-${b.to}`, `keys ${b.keys.join(' ') || 'none'}`);
		return `${b.bone}: ${parts.filter(Boolean).join(', ')}`;
	});
	if (wanted.length > limit) lines.push(`${wanted.length - limit} more bones, and all keys: bb_motion with detail.`);
	if (posed.length && !only) lines.push(`Held still all through the clip: ${posed.join(', ')}`);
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
