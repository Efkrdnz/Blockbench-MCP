import type { Animation, Key, Matrix, Ref, Vec3 } from './contract.ts';
import type { CubeFacts, Facts } from './facts.ts';
import { names, num, plural } from './geometry.ts';
import { clipFacts, farEnd, inStep, lowest, posed, strikingChain, stutterOf, twins, type BoneMotion, type ClipFacts } from './motion.ts';
import { boxOf, overlapDepth } from './space.ts';
import type { Finding, Rule, Severity } from './types.ts';

const find = (rule: string, severity: Severity, refs: Ref[], message: string, extra: Partial<Finding> = {}): Finding => ({ rule, severity, refs: [...new Set(refs)], message, ...extra });
const cache = new WeakMap<Facts, ClipFacts[]>();
export function clipsOf(facts: Facts): ClipFacts[] {
	let known = cache.get(facts);
	if (!known) cache.set(facts, (known = facts.snapshot.animations.map((clip) => clipFacts(facts, clip))));
	return known;
}
const short = (clip: Animation) => clip.name.replace(/^animation\./, '');
const boneName = (facts: Facts, ref: Ref) => facts.bones.get(ref)?.name ?? ref.split('~')[0];
const each = (id: string, about: string, severity: Severity, from: Rule['from'], judge: (c: ClipFacts, facts: Facts) => Finding | Finding[] | null | undefined | false): Rule => ({
	id, about, severity, from, area: 'animation', check: (facts) => clipsOf(facts).flatMap((c) => judge(c, facts) || []),
});

const unsupported = each('anim.easing_unsupported', 'curves the target plays differently, or cannot play', 'error', 'anim_block', ({ clip }, facts) => {
	const profile = facts.profile;
	if (!profile?.animation) return null;
	const out: Finding[] = [];
	const keys = clip.tracks.flatMap((track) => track.keys.map((key) => ({ track, key })));
	const list = (bad: typeof keys) => names(bad.map(({ track, key }) => `${boneName(facts, track.bone)} ${track.channel} at tick ${num(key.t)}`), 3);
	const vanilla = profile.format === 'modded_entity';
	const curves = keys.filter(({ key }) => !profile.interpolations.includes(key.interp) || (vanilla && ((key.easing && key.easing !== 'linear') || [...key.v, ...(key.post ?? [])].some((v) => typeof v === 'string'))));
	// The export writes these out tick by tick, so they look right. They only stop being keys that somebody can edit.
	if (curves.length) out.push(find('anim.easing_unsupported', 'note', [clip.ref], `${short(clip)}: ${plural(curves.length, 'key')} with ${names([...new Set(curves.map(({ key }) => (profile.interpolations.includes(key.interp) ? key.easing ?? 'a formula' : key.interp)))])}, which ${profile.label} does not have: ${list(curves)}. The export will write one key per tick there.`, { limit: profile.interpolations.join(', '), fix: 'Fine if the game code needs no clean keys. Otherwise use linear or catmullrom and add a key where the curve needs more shape.' }));
	const easings = vanilla ? [] : keys.filter(({ key }) => key.easing && key.easing !== 'linear' && !profile.easings.includes(key.easing));
	if (easings.length) out.push(find('anim.easing_unsupported', 'error', [clip.ref], `${short(clip)}: ${plural(easings.length, 'key')} with the easing ${names([...new Set(easings.map(({ key }) => key.easing!))])}, which ${profile.label} does not know: ${list(easings)}.`, { fix: 'Use one of the GeckoLib easings, such as easeInOutSine or easeOutQuad. For a hold use the step interpolation.' }));
	return out;
});

const lost = each('anim.lost_bone', 'tracks for bones that do not exist', 'tell', 'anim_block', ({ clip }, facts) => {
	const gone = [...new Set(clip.tracks.filter((track) => !facts.bones.has(track.bone)).map((track) => track.bone.split('~')[0]))];
	return gone.length > 0 && find('anim.lost_bone', 'tell', [clip.ref], `${short(clip)} moves ${plural(gone.length, 'bone')} that the model does not have: ${names(gone)}.`, { fix: 'Remove these tracks, or rename the bone back.' });
});

const number = (value: Key['v'][number]) => (typeof value === 'number' ? value : NaN);
const loopPop = each('anim.loop_pop', 'loops that jump when they start again', 'tell', 'anim_block', ({ clip }, facts) => {
	if (clip.loop !== 'loop') return null;
	const jumps: { bone: Ref; text: string; size: number }[] = [];
	for (const { bone, channel, keys } of clip.tracks) {
		if (keys.length < 2) continue;
		const first = (keys[0].post ?? keys[0].v).map(number), last = keys[keys.length - 1].v.map(number);
		const gaps = first.map((v, i) => {
			const gap = Math.abs(v - last[i]);
			// A full turn ends where it began.
			return channel === 'rotation' ? Math.min(gap % 360, 360 - (gap % 360)) : gap;
		});
		const limit = channel === 'rotation' ? 3 : channel === 'position' ? 0.25 : 0.05;
		const worst = Math.max(...gaps.filter((gap) => !Number.isNaN(gap)), 0);
		if (worst > limit) jumps.push({ bone, size: worst / limit, text: `${boneName(facts, bone)} ${channel} by ${num(worst)}${channel === 'rotation' ? ' degrees' : channel === 'position' ? ' px' : ''}` });
	}
	jumps.sort((a, b) => b.size - a.size);
	return jumps.length > 0 && find('anim.loop_pop', 'tell', [clip.ref, ...jumps.map((j) => j.bone)], `${short(clip)} jumps when it loops: ${names(jumps.map((j) => j.text))}.`, { limit: '3 degrees, 0.25 px', fix: `Give the last key (tick ${num(clip.length)}) the same value as the first.` });
});

const twinning = each('anim.twinning', 'every bone keyed on the same ticks', 'tell', 'anim_polish', (c, facts) => {
	const twin = twins(c);
	if (!twin || twin.share < 0.85) return null;
	// Different easing or lag can hide it from the eye. Then it is no tell.
	const together = inStep(c);
	if (together !== null && together < 0.35) return null;
	return find('anim.twinning', 'tell', [c.clip.ref, ...twin.bones], `${short(c.clip)}: ${twin.bones.length} of ${Math.round(twin.bones.length / twin.share)} moving bones have their keys on exactly the same ticks (${names(twin.times.map((t) => num(t)), 5)}). Everything starts and stops at once, like a machine.`, {
		measured: `${num(twin.share * 100, 0)}%`, limit: '85%', fix: `Let the body lead and the rest follow: move the keys of ${names(twin.bones.slice(1).map((b) => boneName(facts, b)), 3)} 1 to 3 ticks later, the tips last.`,
	});
});

interface Strike {
	bone: BoneMotion;
	/** Frames between which the bone swings without turning back. */
	from: number;
	to: number;
	degrees: number;
	/** How far it went the other way first, as a share of the swing. */
	back: number;
	/** Fastest tick compared with the average of the clip. */
	snap: number;
	/** Speed of the whole figure in the last tick compared with the fastest. */
	ending: number;
	/** The striking bone and what it hangs on, as far as it moves. */
	chain: BoneMotion[];
}
export function strikeOf(c: ClipFacts, facts: Facts): Strike | null {
	const movers = c.moving.map((m) => ({ ...m, power: Math.max(...m.turn.flat().map(Math.abs)) > 5 ? Math.max(...m.speed) : 0 }));
	const found = strikingChain(movers, (ref) => facts.bones.get(ref)?.parent ?? null, c.clip.name);
	if (!found) return null;
	const { striker: bone, chain } = found;
	const steps = bone.speed.length, peak = bone.speed.indexOf(Math.max(...bone.speed));
	const way = bone.turn[peak + 1].map((v, i) => v - bone.turn[peak][i]) as Vec3;
	const size = Math.hypot(...way) || 1;
	const along = bone.turn.map((r) => r.reduce((sum, v, i) => sum + (v * way[i]) / size, 0));
	let from = peak, to = peak + 1;
	while (from > 0 && along[from - 1] < along[from]) from--;
	while (to < steps && along[to + 1] > along[to]) to++;
	const degrees = along[to] - along[from];
	const sum = (list: BoneMotion[]) => bone.speed.map((_v, i) => list.reduce((total, m) => total + m.speed[i], 0));
	const hit = sum(chain), all = sum(c.moving);
	return { bone, chain, from, to, degrees, back: degrees ? (along[0] - along[from]) / degrees : 0, snap: Math.max(...hit) / (hit.reduce((a, b) => a + b, 0) / steps), ending: all[steps - 1] / Math.max(...all) };
}
const attacks = (id: string, about: string, severity: Severity, judge: (c: ClipFacts, s: Strike, facts: Facts) => Finding | null | undefined | false) =>
	each(id, about, severity, 'anim_polish', (c, facts) => {
		// A looped "attack" is a state (aiming, firing), and a short held one is a pose. Neither needs a strike.
		if (c.kind !== 'attack' || c.clip.loop === 'loop' || c.clip.length < (c.clip.loop === 'hold' ? 10 : 6)) return null;
		const strike = strikeOf(c, facts);
		return strike && strike.degrees > 10 ? judge(c, strike, facts) : null;
	});
const even = attacks('anim.even_spacing', 'attacks at one constant speed, or with a strike that turns back half way', 'tell', (c, s) => turnsBack(c, s) ?? constant(c, s));
const constant = ({ clip }: ClipFacts, s: Strike) =>
	s.snap < 1.3 ? find('anim.even_spacing', 'tell', [clip.ref, s.bone.bone.ref], `${short(clip)} moves at the same speed from start to end: ${s.bone.bone.name} needs ${s.to - s.from} ticks for ${num(s.degrees, 0)} degrees. Nothing hits.`, {
		measured: `fastest tick ${num(s.snap, 1)} times the average`, limit: '1.3', fix: 'Take 4 to 8 ticks to wind up, 1 to 3 ticks for the strike itself, hold 1 to 2 ticks, and 4 to 10 ticks to recover.',
	}) : null;
/** One blow is one movement. Two strike poses in a row, or an overshoot before the follow-through, make the body lunge twice. */
function turnsBack({ clip }: ClipFacts, s: Strike): Finding | null {
	const found = s.chain.flatMap((m) => ([[m.shift, 0.5, 'px'], [m.turn, 2.5, 'degrees']] as const).flatMap(([values, least, unit]) => {
		const stutter = stutterOf(values, least);
		return stutter ? [{ m, unit, ...stutter, share: (stutter.reached - stutter.back) / least }] : [];
	})).sort((a, b) => b.share - a.share)[0];
	return found ? find('anim.even_spacing', 'tell', [clip.ref, found.m.bone.ref], `${short(clip)} strikes twice: ${found.m.bone.name} comes forward until tick ${found.from}, drifts back ${num(found.reached - found.back, 1)} ${found.unit} until tick ${found.to}, then starts again.`, {
		fix: 'Make it one movement that speeds up until the blow lands: delete the keys in between, or give the strike poses before the hit no overshoot.',
	}) : null;
}
/** Does what hits first go away from where it will land? The arm or the whole body may have carried it back, which its own angles do not show. */
function windsUp(c: ClipFacts, { bone }: Strike, facts: Facts): boolean {
	const path = farEnd(facts, c.motion!, bone.bone), apart = (a: Vec3, b: Vec3) => Math.hypot(...a.map((v, k) => v - b[k]));
	const speed = path.slice(1).map((p, i) => apart(p, path[i])), peak = speed.indexOf(Math.max(...speed));
	// It lands where it is braked or turns back. A swing over the head bends, so its direction says less than how far there is to go.
	let end = peak + 1;
	while (end < speed.length && speed[end] > speed[peak] / 4 && apart(path[end + 1], path[peak]) > apart(path[end], path[peak])) end++;
	const left = path.slice(0, peak + 1).map((p) => apart(p, path[end]));
	return Math.max(...left) > left[0] * 1.08;
}
const anticipation = attacks('anim.no_anticipation', 'attacks without a wind-up', 'note', (c, s, facts) =>
	s.back < 0.08 && s.from < 2 && !windsUp(c, s, facts) && find('anim.no_anticipation', 'note', [c.clip.ref, s.bone.bone.ref], `${short(c.clip)} strikes from tick ${s.from} without winding up: ${s.bone.bone.name} never moves the other way first.`, { fix: `Pull ${s.bone.bone.name} back by a fifth to a third of the swing for 3 to 6 ticks before the strike. The player needs it to react.` }));
const settle = attacks('anim.no_settle', 'attacks that end in full motion', 'tell', ({ clip }, s) =>
	clip.loop === 'once' && s.ending > 0.9 && s.snap > 1.05 && find('anim.no_settle', 'tell', [clip.ref, s.bone.bone.ref], `${short(clip)} ends in full motion and then freezes.`, { measured: `${num(s.ending * 100, 0)}% of top speed on the last tick`, limit: '90%', fix: 'Add a recovery: a small overshoot of 5 to 15 degrees, then 3 to 6 ticks easing back to rest.' }));

const sine = each('anim.sine_body', 'the whole body bobbing as one', 'tell', 'anim_polish', (c, facts) => {
	if (!c.motion || c.moving.length < 3 || c.clip.loop !== 'loop') return null;
	const frames = c.motion.frames.length;
	if (frames < 12) return null;
	// Is a curve one clean sine wave? Compare it with its own best fit.
	const wave = (values: number[]): { phase: number; share: number; cycles: number } | null => {
		const mean = values.reduce((a, b) => a + b, 0) / frames;
		const total = values.reduce((sum, v) => sum + (v - mean) ** 2, 0);
		if (total / frames < 1e-4) return null;
		let best = { phase: 0, share: 0, cycles: 0 };
		for (const cycles of [1, 2, 3, 4]) {
			let s = 0, k = 0;
			values.slice(0, -1).forEach((v, i) => {
				const a = (2 * Math.PI * cycles * i) / (frames - 1);
				s += (v - mean) * Math.sin(a);
				k += (v - mean) * Math.cos(a);
			});
			const share = (2 * (s * s + k * k)) / (frames - 1) / total;
			if (share > best.share) best = { phase: Math.atan2(k, s), share, cycles };
		}
		return best;
	};
	const main = c.moving.map((m) => {
		const curves = [...[0, 1, 2].map((i) => m.turn.map((r) => r[i])), ...[0, 1, 2].map((i) => m.shift.map((p) => p[i] * 6))];
		const reach = curves.map((v) => Math.max(...v) - Math.min(...v));
		const i = reach.indexOf(Math.max(...reach));
		return { bone: m.bone, wave: wave(curves[i]) };
	});
	const waves = main.filter((m) => m.wave && m.wave.share > 0.985);
	if (waves.length < 3 || waves.length / main.length < 0.8) return null;
	const first = waves[0].wave!;
	const locked = waves.filter(({ wave: w }) => {
		const apart = Math.abs(Math.sin(w!.phase - first.phase));
		return w!.cycles === first.cycles && apart < 0.15;
	});
	return locked.length === waves.length && find('anim.sine_body', 'tell', [c.clip.ref, ...locked.map((m) => m.bone.ref)], `${short(c.clip)}: ${names(locked.map((m) => m.bone.name))} all follow the same sine wave in the same moment. It floats instead of breathing.`, {
		fix: `Give it weight: rise in a third of the time, sink slower, hold 2 to 4 ticks. Let ${boneName(facts, locked[locked.length - 1].bone.ref)} follow 2 to 4 ticks later, and let some bones rest.`,
	});
});

const offTick = each('anim.off_tick', 'attack keys between two game ticks', 'note', 'anim_polish', ({ clip, kind }) => {
	if (kind !== 'attack') return null;
	const off = clip.tracks.flatMap((track) => track.keys).filter((key) => Math.abs(key.t - Math.round(key.t)) > 0.05);
	return off.length > 0 && find('anim.off_tick', 'note', [clip.ref], `${short(clip)} has ${plural(off.length, 'key')} between two ticks, such as tick ${num(off[0].t)}. The game deals damage on whole ticks, so hit and picture drift apart.`, { fix: 'Set the snapping of the clip to 20 and move the keys to whole ticks.' });
});
const smooth = each('anim.all_smooth', 'attacks made of soft curves only', 'note', 'anim_polish', ({ clip, kind }) => {
	if (kind !== 'attack') return null;
	const keys = clip.tracks.flatMap((track) => track.keys);
	const soft = keys.filter((key) => key.interp === 'catmullrom').length;
	// Smooth keys are fine as long as something stops hard: a straight key in the middle of a track that moves.
	if (clip.tracks.some((track) => track.keys.length > 2 && track.keys.slice(1, -1).some((key) => key.interp !== 'catmullrom'))) return null;
	return keys.length >= 6 && soft / keys.length > 0.8 && find('anim.all_smooth', 'note', [clip.ref], `${short(clip)}: ${num((soft / keys.length) * 100, 0)}% of the keys are smooth curves, so the strike has no hard edge.`, { limit: '80%', fix: 'Name the blow with hit in bb_animate, or make the keys into and out of the strike linear.' });
});

const FOOT = /leg|foot|feet|paw|hoof|shin|toe|calf/i;
/** The lowest cube of each leg, found by name and by standing on the ground in the rest pose. */
function feetOf(facts: Facts): CubeFacts[] {
	const floor = facts.min[1];
	return facts.snapshot.bones.filter((bone) => FOOT.test(bone.name)).flatMap((bone) => {
		const own = (facts.inBone.get(bone.ref) ?? []).filter((cube) => !cube.overlay);
		return own.length ? [own.reduce((low, cube) => (cube.min[1] < low.min[1] ? cube : low))] : [];
	}).filter((cube) => cube.min[1] - floor < 0.6);
}
const poses = new WeakMap<ClipFacts, Map<CubeFacts, Matrix>[]>();
function posesOf(c: ClipFacts, facts: Facts): Map<CubeFacts, Matrix>[] {
	let known = poses.get(c);
	if (!known) poses.set(c, (known = (c.motion?.frames ?? []).map((frame) => posed(facts, frame).matrices)));
	return known;
}
const ground = each('anim.ground', 'feet under the floor, or a walk that hovers', 'tell', 'anim_block', (c, facts) => {
	if (facts.kind !== 'entity' || !c.motion || c.moving.length === 0 || facts.limit('floating') || /swim|fly|flight|flap|glide|hover|float|soar|dive|jump|dig|emerge|death|die|dead|sit|sleep|lay|spawn|water/i.test(c.clip.name)) return null;
	const feet = feetOf(facts);
	if (feet.length < 2) return null;
	const floor = facts.min[1];
	const lows = posesOf(c, facts).map((matrices) => feet.map((foot) => ({ foot, y: lowest(foot, matrices.get(foot)!)[1] - floor })));
	const deepest = lows.map((frame, t) => ({ t, ...frame.reduce((low, f) => (f.y < low.y ? f : low)) })).reduce((low, f) => (f.y < low.y ? f : low));
	const out: Finding[] = [];
	const depth = Math.max(1.5, (facts.max[1] - floor) * 0.06);
	if (-deepest.y > depth) out.push(find('anim.ground', 'tell', [c.clip.ref, deepest.foot.cube.parent ?? deepest.foot.ref], `${short(c.clip)}: ${deepest.foot.cube.name} sinks ${num(-deepest.y, 1)} px into the floor at tick ${c.motion.frames[deepest.t].t}.`, { limit: `${num(depth, 1)} px`, fix: 'Raise the body on that tick, bend the leg more, or swing it less.' }));
	if (c.kind === 'walk') {
		const air = lows.map((frame) => Math.min(...frame.map((f) => f.y)));
		const lowestStep = Math.min(...air);
		if (lowestStep > 1) out.push(find('anim.ground', 'tell', [c.clip.ref], `${short(c.clip)} never touches the floor: the closest foot stays ${num(lowestStep, 1)} px above it.`, { limit: '1 px', fix: 'Lower the root until the standing foot is on the ground.' }));
	}
	return out;
});
const slide = each('anim.foot_slide', 'standing feet that slide over the ground', 'note', 'anim_polish', (c, facts) => {
	if (c.kind !== 'walk' || !c.motion || facts.kind !== 'entity') return null;
	const feet = feetOf(facts);
	if (feet.length < 2) return null;
	const floor = facts.min[1], frames = posesOf(c, facts);
	// Speed over ground of every foot that is down in two frames running. Planted feet must agree.
	const speeds: number[] = [];
	for (let t = 1; t < frames.length; t++) for (const foot of feet) {
		const [a, b] = [lowest(foot, frames[t - 1].get(foot)!), lowest(foot, frames[t].get(foot)!)];
		if (a[1] - floor < 0.4 && b[1] - floor < 0.4) speeds.push(centreZ(foot, frames[t].get(foot)!) - centreZ(foot, frames[t - 1].get(foot)!));
	}
	if (speeds.length < 6) return null;
	const forward = speeds.filter((v) => v < -0.15).length / speeds.length;
	return forward > 0.45 && find('anim.foot_slide', 'note', [c.clip.ref], `${short(c.clip)}: feet on the ground move forward as often as back, so the figure skates.`, { measured: `${num(forward * 100, 0)}% of the ground contact`, limit: '45%', fix: 'A foot that stands moves backwards at a steady speed. Lift it by 1 to 2 px on its way forward.' });
});
const centreZ = (cube: CubeFacts, m: Matrix) => boxOf(cube, m).centre[2];

const clipping = each('anim.clip', 'parts that push through each other while moving', 'note', 'anim_polish', (c, facts) => {
	if (!c.motion || facts.cubes.length > 60) return null;
	const boxes = facts.cubes.filter((cube) => !cube.plane && !cube.overlay);
	// Limbs sink into the trunk in vanilla all the time, and nobody minds. Limbs through limbs look broken.
	const trunk = Math.max(...boxes.map((cube) => cube.volume)) * 0.5;
	const solid = boxes.filter((cube) => cube.volume < trunk && !/body|torso|chest|trunk/i.test(facts.bones.get(cube.cube.parent ?? '')?.name ?? ''));
	const near = (a: CubeFacts, b: CubeFacts) => {
		const [p, q] = [a.cube.parent, b.cube.parent];
		return p === q || facts.bones.get(p ?? '')?.parent === q || facts.bones.get(q ?? '')?.parent === p;
	};
	const pairs: [CubeFacts, CubeFacts, number][] = [];
	for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) if (!near(solid[i], solid[j])) pairs.push([solid[i], solid[j], Math.max(0, overlapDepth(boxOf(solid[i]), boxOf(solid[j])))]);
	const frames = posesOf(c, facts), step = Math.max(1, Math.ceil(frames.length / 24));
	const worst = new Map<string, { a: CubeFacts; b: CubeFacts; depth: number; t: number }>();
	for (let t = 0; t < frames.length; t += step) {
		const posedBoxes = new Map(solid.map((cube) => [cube, boxOf(cube, frames[t].get(cube)!)]));
		for (const [a, b, rest] of pairs) {
			const [p, q] = [posedBoxes.get(a)!, posedBoxes.get(b)!];
			if (Math.hypot(...p.centre.map((v, i) => v - q.centre[i])) > Math.hypot(...p.half) + Math.hypot(...q.half)) continue;
			const depth = overlapDepth(p, q) - rest;
			const key = `${a.ref} ${b.ref}`;
			if (depth > (worst.get(key)?.depth ?? Math.min(5, 0.9 * Math.min(...a.size, ...b.size)))) worst.set(key, { a, b, depth, t: c.motion.frames[t].t });
		}
	}
	const list = [...worst.values()].sort((a, b) => b.depth - a.depth);
	return list.length > 0 && find('anim.clip', 'note', [c.clip.ref, ...list.slice(0, 3).flatMap(({ a, b }) => [a.ref, b.ref])], `${short(c.clip)}: ${names(list.map(({ a, b, depth, t }) => `${a.cube.name} goes ${num(depth, 1)} px into ${b.cube.name} at tick ${t}`), 3)}.`, { limit: '5 px, or right through a thin part', fix: 'Swing it less, or turn it around a second axis so that it passes beside the other part.' });
});

export const animationRules: Rule[] = [unsupported, lost, loopPop, ground, twinning, even, settle, anticipation, sine, clipping, slide, smooth, offTick];
