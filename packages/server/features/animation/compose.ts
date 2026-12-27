import { resolveRef, ToolError, type Channel, type Key, type Ref, type Snap, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { drag, steady } from './drag.ts';
import { easing } from './easing.ts';
import { legOf, plant } from './feet.ts';
import { closeLoop, curveOf, fit, fitTrack, playable, round, roundFor, shiftLoop, tidy, TOLERANCE, type Curve, type Playback } from './keys.ts';
import { Rig } from './space.ts';
import { Stage } from './stage.ts';
import { findLegs, walk, type Gait, type WalkReport } from './walk.ts';

export const ROLES = ['windup', 'strike', 'follow', 'recover'] as const;
export type Role = (typeof ROLES)[number];
export interface BonePose {
	rot?: Vec3;
	pos?: Vec3;
	scale?: Vec3;
	ease?: string;
	arc?: Vec3;
}
export interface PoseInput {
	t: number;
	role?: Role;
	ease?: string;
	hold?: number;
	drift?: number;
	overshoot?: number;
	settle?: number;
	hit?: boolean;
	rest?: boolean;
	bones?: Record<string, BonePose>;
	feet?: Record<string, Vec3>;
}
export interface WaveInput {
	bone: string;
	channel: 'rot' | 'pos' | 'scale';
	axis: 'x' | 'y' | 'z';
	amount: number;
	period?: number;
	delay: number;
	shape: 'sine' | 'breath' | 'flick';
	molang: boolean;
}
export interface WalkInput {
	gait?: Gait;
	legs?: { bone: string; phase?: number }[];
	knee?: 'forward' | 'back';
	body?: string;
	stride?: number;
	lift?: number;
	bob?: number;
	sway?: number;
	roll?: number;
	yaw?: number;
	arms?: { bone: string; amount: number }[];
	uneven?: number;
	backwards?: boolean;
}
export interface DragInput {
	bones: string[];
	lag: number;
	bounce: number;
	amount: number;
	max: number;
}
export interface ClipInput {
	length: number;
	loop: 'once' | 'loop' | 'hold';
	poses: PoseInput[];
	overlap: number;
	lag: Record<string, number>;
	waves: WaveInput[];
	walk?: WalkInput;
	plant: string[];
	steady: { bone: string; amount: number; late: number }[];
	drag: DragInput[];
}
export interface Composed {
	tracks: { bone: Ref; channel: Channel; keys: Key[] }[];
	snapped: Snap[];
	notes: string[];
	walk?: WalkReport;
	/** Tick on which the main blow lands, and the bone that carries it. */
	hit?: { t: number; bone: Ref };
}

const CHANNELS = { rot: 'rotation', pos: 'position', scale: 'scale' } as const;
const AXES = { x: 0, y: 1, z: 2 } as const;
const NEUTRAL: Record<Channel, Vec3> = { rotation: [0, 0, 0], position: [0, 0, 0], scale: [1, 1, 1] };
/** How each part of a move arrives when nothing else is said, how far it goes past its mark, and how long that takes to calm down. */
const HABITS: Record<Role | 'none', { ease: string; overshoot: number; settle: number }> = {
	windup: { ease: 'easeInOutQuad', overshoot: 0, settle: 2 },
	strike: { ease: 'easeInQuad', overshoot: 0.1, settle: 2 },
	follow: { ease: 'easeOutQuad', overshoot: 0, settle: 2 },
	recover: { ease: 'easeInOutSine', overshoot: 0.06, settle: 3 },
	none: { ease: 'easeInOutSine', overshoot: 0, settle: 3 },
};
const same = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
const mix = (a: Vec3, b: Vec3, k: number) => a.map((v, i) => v + (b[i] - v) * k) as Vec3;

interface Mark {
	pose: PoseInput;
	v: Vec3;
	ease?: string;
	arc?: Vec3;
}

/** One bone, one channel: from the marks the poses leave to keys with arrival, overshoot, hold and drift. */
export function keysFromPoses(marks: Mark[], options: { channel: Channel; length: number; loop: boolean; lag: number; playback: Playback }): Key[] {
	const { channel, length, loop, playback } = options;
	const neutral = NEUTRAL[channel];
	const lag = loop ? 0 : options.lag;
	const place = (v: Vec3) => roundFor(channel, v);
	const keys: Key[] = [];
	if (!loop && marks[0].pose.t > 0) keys.push({ t: 0, v: [...neutral], interp: 'linear' });
	let before: Vec3 = loop ? marks[marks.length - 1].v : neutral;
	marks.forEach(({ pose, v, ease, arc }, i) => {
		const habit = HABITS[pose.role ?? 'none'];
		const last = keys[keys.length - 1];
		const next = marks[i + 1];
		const earliest = last ? last.t + 1 : 0;
		const latest = next ? next.pose.t + lag - 1 : length;
		let t = Math.max(earliest, pose.t === 0 ? 0 : Math.min(pose.t + lag, length));
		if (t > length) return;
		const moved = !same(v, before);
		const over = moved && pose.t > 0 ? (pose.overshoot ?? habit.overshoot) : 0;
		let settle = Math.max(1, pose.settle ?? habit.settle);
		// The last pose has no room behind it, so it arrives earlier and calms down on its tick.
		if (over && !next && t + settle > length && t - settle >= earliest + 2) t -= settle;
		settle = Math.min(settle, latest - t);
		const arrives: Vec3 = over && settle >= 1 ? mix(before, v, 1 + over) : v;
		const how = ease ?? pose.ease ?? (pose.role === 'windup' && last && t - last.t <= 5 ? 'easeOutQuad' : habit.ease);
		if (how === 'hold' && last) keys.push({ t, v: [...((last.post ?? last.v) as Vec3)], post: place(arrives), interp: 'linear' });
		else if (arc && last && t - last.t >= 2) {
			const share = easing(how), [from, to, start] = [(last.post ?? last.v) as Vec3, arrives, last.t];
			const bow: Curve = (at) => {
				const x = (at - start) / (t - start);
				return from.map((f, k) => f + (to[k] - f) * share(x) + arc[k] * Math.sin(Math.PI * share(x))) as Vec3;
			};
			keys.push(...fit(bow, start, t, channel, playback));
		} else {
			easing(how === 'hold' ? 'linear' : how);
			keys.push(tidy({ t, v: place(arrives), interp: 'linear', easing: last && how !== 'hold' ? how : undefined }));
		}
		if (over && settle >= 1) keys.push(tidy({ t: (t += settle), v: place(v), interp: 'linear', easing: 'easeInOutSine' }));
		const hold = Math.min(pose.hold ?? 0, latest - t);
		if (hold >= 1) {
			// A pose that is held keeps creeping the way it came, or it looks switched off.
			const drift = pose.drift ?? (hold >= 3 && moved ? 0.04 : 0);
			keys.push(tidy({ t: t + hold, v: place(mix(before, v, 1 + drift)), interp: 'linear', easing: drift ? 'easeOutSine' : undefined }));
		}
		before = v;
	});
	if (!loop) return keys;
	const first = marks[0];
	const closed = keys[0].t === 0 && keys[keys.length - 1].t < length
		? [...keys, tidy({ t: length, v: [...keys[0].v], interp: 'linear', easing: first.ease ?? first.pose.ease ?? HABITS[first.pose.role ?? 'none'].ease })]
		: closeLoop(keys, length);
	return options.lag ? shiftLoop(closed, options.lag, length, channel, playback) : closed;
}

/** A clip out of poses, waves, steps, planted feet and loose parts. Pure: reads a snapshot, returns keys. */
export function compose(input: ClipInput, snapshot: Snapshot, playback: Playback): Composed {
	const rig = new Rig(snapshot);
	const { length, playMode, loop } = { length: input.length, playMode: input.loop, loop: input.loop === 'loop' };
	const stage = new Stage(rig, length, loop);
	const find = (name: string): Ref => resolveRef(snapshot.bones, name, 'bone').ref;
	const snapped: Snap[] = [], notes: string[] = [];
	const out: Composed = { tracks: [], snapped, notes };
	const authored = new Map<string, { bone: Ref; channel: Channel; keys: Key[] }>();

	// Poses.
	const poses = [...input.poses].sort((a, b) => a.t - b.t);
	for (const [i, pose] of poses.entries()) {
		if (pose.t > length) throw new ToolError('BAD_INPUT', `A pose sits at tick ${pose.t}, but the clip ends at ${length}.`);
		if (poses[i + 1]?.t === pose.t) throw new ToolError('BAD_INPUT', `Two poses sit at tick ${pose.t}.`, 'Put both into one pose.');
		if (loop && pose.t === length) throw new ToolError('BAD_INPUT', `In a loop, tick ${length} is tick 0 again.`, 'Leave the last pose out: the clip returns to the first one by itself.');
	}
	const marks = new Map<string, { bone: Ref; channel: Channel; marks: Mark[] }>();
	const markOf = (bone: Ref, channel: Channel) => {
		const key = `${bone} ${channel}`;
		if (!marks.has(key)) marks.set(key, { bone, channel, marks: [] });
		return marks.get(key)!.marks;
	};
	for (const pose of poses) {
		for (const [name, { ease, arc, ...values }] of Object.entries(pose.bones ?? {})) {
			const bone = find(name);
			for (const [short, channel] of Object.entries(CHANNELS)) {
				const v = values[short as keyof typeof CHANNELS];
				if (v) markOf(bone, channel).push({ pose, v, ease, arc: channel === 'rotation' ? arc : undefined });
			}
		}
	}
	for (const pose of poses.filter((p) => p.rest)) {
		for (const { channel, marks: list } of marks.values()) if (!list.some((mark) => mark.pose === pose)) list.push({ pose, v: [...NEUTRAL[channel]] });
	}
	const moving = new Set([...marks.values()].map(({ bone }) => bone));
	const depth = (bone: Ref) => rig.ancestors(bone).filter((ref) => moving.has(ref)).length;
	const own = new Map(Object.entries(input.lag).map(([name, ticks]) => [find(name), ticks]));
	const deepest = Math.max(0, ...[...moving].map(depth));
	const hit = poses.find((pose) => pose.hit);
	// With a hit the tip of the chain has to be there on that tick, so the body starts earlier instead of the tip later.
	const lagOf = (bone: Ref) => own.get(bone) ?? Math.round((depth(bone) - (hit && !loop ? deepest : 0)) * input.overlap);
	for (const [key, { bone, channel, marks: list }] of marks) {
		list.sort((a, b) => a.pose.t - b.pose.t);
		const keys = playable(keysFromPoses(list, { channel, length, loop, lag: lagOf(bone), playback }), channel, playback, input.loop).keys;
		authored.set(key, { bone, channel, keys });
		stage.add(bone, channel, curveOf(keys, input.loop), true);
	}
	if (hit) {
		const angle = (bone: Ref) => {
			const list = marks.get(`${bone} rotation`)?.marks ?? [], i = list.findIndex((mark) => mark.pose === hit);
			return i < 0 ? 0 : Math.max(...list[i].v.map((v, k) => Math.abs(v - (list[i - 1]?.v[k] ?? 0))));
		};
		// The bone that arrives on the tick itself, at the end of the arm that swings most.
		const travel = (bone: Ref) => angle(bone) + rig.ancestors(bone).reduce((sum, ref) => sum + angle(ref), 0);
		const near = Math.min(...[...moving].map((bone) => Math.abs(lagOf(bone))));
		const bone = [...moving].filter((ref) => Math.abs(lagOf(ref)) === near).sort((a, b) => travel(b) - travel(a))[0];
		if (bone) out.hit = { t: Math.min(length, hit.t + lagOf(bone)), bone };
	}

	// Waves.
	const molang = new Map<string, { bone: Ref; channel: Channel; parts: [string[], string[], string[]] }>();
	for (const wave of input.waves) {
		const bone = find(wave.bone), channel = CHANNELS[wave.channel], axis = AXES[wave.axis];
		const asked = wave.period ?? length;
		const period = loop ? length / Math.max(1, Math.round(length / asked)) : asked;
		if (Math.abs(period - asked) > 1e-6) snapped.push({ ref: bone, field: 'wave period', asked, got: round(period, 3) });
		const shape = SHAPES[wave.shape];
		const curve: Curve = (t) => {
			const u = (t - wave.delay) / period;
			// One-shot clips begin and end at rest.
			const fade = loop ? 1 : Math.max(0, Math.min(1, t / 6, playMode === 'hold' ? 1 : (length - t) / 6));
			const v: Vec3 = [...NEUTRAL[channel]];
			v[axis] += wave.amount * shape(u - Math.floor(u), period) * fade;
			return v;
		};
		stage.add(bone, channel, curve);
		const key = `${bone} ${channel}`;
		if (wave.molang) {
			if (!playback.molang) throw new ToolError('TARGET_LIMIT', `${playback.label} cannot play Molang.`, 'Leave molang out: the wave is then written as keys.');
			if (wave.shape !== 'sine' || !loop) throw new ToolError('BAD_INPUT', 'Only a sine wave in a loop can be written as Molang.', 'Leave molang out.');
			const entry = molang.get(key) ?? { bone, channel, parts: [[], [], []] as [string[], string[], string[]] };
			const speed = round(7200 / period, 4), phase = round((wave.delay / period) * 360, 2);
			entry.parts[axis].push(`math.sin(query.anim_time * ${speed}${phase ? ` ${phase > 0 ? '-' : '+'} ${Math.abs(phase)}` : ''}) * ${wave.amount}`);
			molang.set(key, entry);
		} else molang.set(key, { bone, channel, parts: [['?'], [], []] });
	}

	// Steps and planted feet.
	if (input.walk) {
		const { legs, body, arms, ...rest } = input.walk;
		const chosen = legs?.map((leg) => ({ ...leg, bone: find(leg.bone) })) ?? findLegs(rig).map((bone) => ({ bone }));
		out.walk = walk(stage, { ...rest, legs: chosen, body: body ? find(body) : undefined, arms: (arms ?? []).map((arm) => ({ ...arm, bone: find(arm.bone) })) });
		if (out.walk.dropped) notes.push(`${out.walk.body} rides ${out.walk.dropped} px lower, so that the feet reach the ground at the ends of the stride.`);
		for (const { bone, by } of out.walk.pulled) notes.push(`${bone} is pulled ${by} px out of its hip at the end of the stride. Shorten walk.stride or lower the body.`);
	}
	const walking = new Set(out.walk?.legs.map((leg) => leg.bone));
	const placed = new Set([...input.plant, ...poses.flatMap((pose) => Object.keys(pose.feet ?? {}))].map(find));
	for (const bone of placed) {
		if (walking.has(bone)) throw new ToolError('BAD_INPUT', `${bone} already walks.`, 'Leave it out of plant and feet.');
		if (moving.has(bone)) throw new ToolError('BAD_INPUT', `${bone} has angles in a pose and is also planted.`, 'Either say where the foot goes (feet, plant) or how the leg turns (bones).');
		const leg = legOf(rig, bone, input.walk?.knee);
		if (!leg) throw new ToolError('BAD_INPUT', `${bone} contains no visible cube, so it has no foot.`);
		const list: Mark[] = poses.flatMap((pose) => {
			const at = Object.entries(pose.feet ?? {}).find(([name]) => find(name) === bone)?.[1];
			return at ? [{ pose: { ...pose, overshoot: 0 }, v: at }] : pose.rest ? [{ pose: { ...pose, overshoot: 0 }, v: [0, 0, 0] as Vec3 }] : [];
		});
		let path: Curve = () => [0, 0, 0];
		if (list.some((mark) => mark.v.some(Boolean))) {
			const keys = keysFromPoses(list, { channel: 'position', length, loop, lag: own.get(bone) ?? 0, playback });
			const slide = curveOf(keys, input.loop);
			path = (t) => {
				const v = slide(t);
				const b = keys.findIndex((key) => key.t >= t - 1e-6), to = keys[b], from = keys[b - 1];
				// A foot that travels is lifted. Nobody drags it across the floor on purpose without saying so.
				if (to && from) {
					const far = Math.hypot((to.v[0] as number) - (from.v[0] as number), (to.v[2] as number) - (from.v[2] as number));
					if (far > 0.4) v[1] += Math.min(2, 0.4 * far) * Math.sin(Math.PI * Math.min(1, Math.max(0, (t - from.t) / (to.t - from.t))));
				}
				return v;
			};
		}
		const pulls = plant(stage, leg, path);
		const most = Math.max(...pulls);
		if (most > 0.6) notes.push(`${bone} is pulled ${round(most, 1)} px out of its hip at tick ${Math.round(pulls.indexOf(most) / 4)}. Lower the body there, or move the foot with it.`);
	}

	// Calm and loose parts come last: they answer to everything above.
	for (const { bone, amount, late } of input.steady) steady(stage, find(bone), amount, late);
	const chains = input.drag.map((plan) => ({ ...plan, bones: plan.bones.map(find) })).sort((a, b) => rig.ancestors(a.bones[0]).length - rig.ancestors(b.bones[0]).length);
	for (const chain of chains) {
		chain.bones.forEach((bone, i) => {
			if (i && !rig.ancestors(bone).includes(chain.bones[i - 1])) throw new ToolError('BAD_INPUT', `${bone} does not hang on ${chain.bones[i - 1]}.`, 'List a chain from its root to its tip, and separate chains as separate entries.');
		});
		drag(stage, chain, playMode === 'once');
	}

	// Keys.
	const solved = new Set([...walking, ...placed]);
	const loose = new Set(chains.flatMap((chain) => chain.bones));
	for (const key of stage.used) {
		const split = key.lastIndexOf(' ');
		const [bone, channel] = [key.slice(0, split), key.slice(split + 1) as Channel];
		const written = authored.get(key), formula = molang.get(key);
		let keys: Key[];
		if (!stage.mixed.has(key) && written) keys = written.keys;
		else if (formula && formula.parts[0][0] !== '?' && !written && !walking.has(bone) && !input.drag.some((d) => d.bones.map(find).includes(bone)) && !input.steady.some((s) => find(s.bone) === bone) && out.walk?.body !== bone) {
			const neutral = NEUTRAL[channel];
			keys = [{ t: 0, v: formula.parts.map((parts, i) => (parts.length ? [...(neutral[i] ? [String(neutral[i])] : []), ...parts].join(' + ') : neutral[i])) as Key['v'], interp: 'linear' }];
		} else {
			// Nobody sees a twentieth of a pixel, and every key that is not there is one less in the user's way.
			const tolerance = channel === 'rotation' ? Math.min(1, Math.max(0.3, (0.08 / rig.radius(bone)) * 57.3)) * (loose.has(bone) ? 2 : solved.has(bone) ? 1.6 : 1) : TOLERANCE[channel] * (solved.has(bone) ? 1.6 : 1);
			keys = fitTrack(stage.curve(bone, channel), length, channel, playback, tolerance);
			if (keys.length === 1 && same(keys[0].v as Vec3, NEUTRAL[channel])) continue;
		}
		out.tracks.push({ bone, channel, keys: keys.map(tidy) });
	}
	if (!out.tracks.length) throw new ToolError('BAD_INPUT', 'Nothing moves in this clip.', 'Give poses, waves or a walk.');
	return out;
}

const smooth = (x: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, x)))) / 2;
/** `u` runs from 0 to 1 over one period. */
const SHAPES: Record<WaveInput['shape'], (u: number, period: number) => number> = {
	sine: (u) => Math.sin(u * Math.PI * 2),
	// In a little faster than out, full for a moment, empty for a moment.
	breath: (u) => (u < 0.38 ? smooth(u / 0.38) : u < 0.46 ? 1 : 1 - smooth((u - 0.46) / 0.42)),
	// Two ticks out, a short stop, back with a small counter-move. Then nothing until the next period.
	flick: (u, period) => {
		const t = u * period;
		if (t < 2) return Math.sin((t / 2) * (Math.PI / 2));
		if (t < 3) return 1;
		if (t < 6) return 1 - 1.18 * smooth((t - 3) / 3);
		return t < 9 ? -0.18 * (1 - smooth((t - 6) / 3)) : 0;
	},
};
