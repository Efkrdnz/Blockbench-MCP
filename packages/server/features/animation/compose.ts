import { add, apply, resolveRef, subtract, ToolError, type Channel, type Key, type Ref, type Snap, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { goesFirst, join, liveOf, meets, stepOver, type EdgeInput, type Join } from './blend.ts';
import { idle, trunkOf } from './body.ts';
import { drag, steady } from './drag.ts';
import { flow, jolt, shock, soften, type Mark as KeyMark } from './flow.ts';
import { easing } from './easing.ts';
import { kneesOf, legOf, plant, tiltOf, type Knee, type Leg } from './feet.ts';
import { closeLoop, curveOf, fit, fitTrack, numericTrack, playable, round, roundFor, shiftLoop, tidy, TOLERANCE, type Curve, type Playback } from './keys.ts';
import { length, Rig } from './space.ts';
import { Stage, SUB } from './stage.ts';
import { strikingChain } from '@bbmcp/quality';
import { carrier as carrierOf, findLegs, rise, steps, walk, walkers, type Gait, type WalkReport } from './walk.ts';

export const ROLES = ['windup', 'strike', 'follow', 'recover'] as const;
export type Role = (typeof ROLES)[number];
export interface BonePose {
	rot?: Vec3;
	pos?: Vec3;
	scale?: Vec3;
	ease?: string;
	arc?: Vec3;
	overshoot?: number;
}
export interface PoseInput {
	t: number;
	role?: Role;
	ease?: string;
	hold?: number;
	drift?: number;
	overshoot?: number;
	settle?: number;
	/** Or the bone that carries the blow. */
	hit?: boolean | string;
	/** Share of the usual recoil after the blow. */
	shock?: number;
	rest?: boolean;
	bones?: Record<string, BonePose>;
	feet?: Record<string, Vec3>;
}
export interface WaveInput {
	/** Or a chain from its root to its tip: the wave runs along it. */
	bone?: string;
	bones?: string[];
	/** Ticks each bone of the chain comes later, and the size of its wave against the one before. */
	step?: number;
	grow?: number;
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
	/** All legs of the walk. `knees` of the clip speaks for single ones. */
	knee?: Knee;
	body?: string;
	stride?: number;
	speed?: number;
	lift?: number;
	bob?: number;
	sway?: number;
	roll?: number;
	yaw?: number;
	arms?: { bone: string; amount: number }[];
	/** Trunk bones that move with the steps. Left out: found by name. Empty: none. */
	spine?: string[];
	uneven?: number;
	backwards?: boolean;
}
export interface IdleInput {
	amount?: number;
	/** Shifts its weight from leg to leg. */
	weight?: boolean;
}
export interface DragInput {
	bones: string[];
	lag: number;
	bounce: number;
	amount: number;
	max: number;
	/** Bones it does not go through. Left out: everything it does not touch at rest. Empty: none. */
	avoid?: string[];
}
export interface ClipInput {
	/** Says what kind of blow it is: attack.tail_swipe is carried by the tail. */
	name?: string;
	length: number;
	loop: 'once' | 'loop' | 'hold';
	poses: PoseInput[];
	overlap: number;
	lag: Record<string, number>;
	waves: WaveInput[];
	idle?: IdleInput;
	walk?: WalkInput;
	/** Leg bone to the way its knee points, in a walk and under planted feet. */
	knees?: Record<string, Knee>;
	plant: string[];
	steady: { bone: string; amount: number; late: number }[];
	drag: DragInput[];
	/** The clips this one comes from and leads into. */
	start?: EdgeInput;
	end?: EdgeInput;
	/** Ticks over which a change of pace is spread. */
	smooth?: number;
}
export interface Composed {
	tracks: { bone: Ref; channel: Channel; keys: Key[] }[];
	snapped: Snap[];
	notes: string[];
	/** Needs a look: feet that leave their hips. */
	warnings: string[];
	walk?: WalkReport;
	/** Tick on which the main blow lands, and the bone that carries it. */
	hit?: { t: number; bone: Ref };
	hits?: { t: number; bone: Ref }[];
}

const CHANNELS = { rot: 'rotation', pos: 'position', scale: 'scale' } as const;
const AXES = { x: 0, y: 1, z: 2 } as const;
const NEUTRAL: Record<Channel, Vec3> = { rotation: [0, 0, 0], position: [0, 0, 0], scale: [1, 1, 1] };
/** How each part of a move arrives when nothing else is said, the share by which it goes past its mark, and how long that takes to calm down. */
const HABITS: Record<Role | 'none', { ease: string; overshoot: number; settle: number }> = {
	windup: { ease: 'easeInOutQuad', overshoot: 0, settle: 2 },
	strike: { ease: 'easeInQuad', overshoot: 0.08, settle: 2 },
	follow: { ease: 'easeOutQuad', overshoot: 0, settle: 2 },
	recover: { ease: 'easeInOutSine', overshoot: 0.06, settle: 3 },
	none: { ease: 'easeInOutSine', overshoot: 0, settle: 3 },
};
/** An overshoot nobody asked for stays small in absolute terms too: degrees, pixels, scale. */
const MODEST: Record<Channel, number> = { rotation: 4, position: 0.5, scale: 0.05 };
/** A jump in pace that shows, pixels per tick. */
const JOLT = 0.3;
const same = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
const mix = (a: Vec3, b: Vec3, k: number) => a.map((v, i) => v + (b[i] - v) * k) as Vec3;

const apart = (a: Vec3, b: Vec3) => Math.hypot(...subtract(b, a));
/** A blow is a strike, whether or not somebody wrote it down. */
const roleOf = (pose: PoseInput) => pose.role ?? (pose.hit ? 'strike' : 'none');

interface Mark {
	pose: PoseInput;
	v: Vec3;
	ease?: string;
	arc?: Vec3;
	overshoot?: number;
	/** Nobody wrote it: the bone waits here while the pose is held. */
	waits?: boolean;
}
/** A strike pose that the next one goes on from without a stop, a blow of its own or an easing of its own. */
function leadsOn(from: Vec3, mark: Mark, next: Mark | undefined): boolean {
	const { pose, v } = mark;
	if (!next || roleOf(pose) !== 'strike' || roleOf(next.pose) !== 'strike' || pose.hit || pose.hold || pose.ease || mark.ease || mark.arc || next.arc || next.waits || (mark.overshoot ?? pose.overshoot)) return false;
	const [a, b] = [subtract(v, from), subtract(next.v, v)];
	// Swinging back on purpose is a second movement.
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] >= 0 || Math.min(length(a), length(b)) < 0.25 * Math.max(length(a), length(b));
}
/**
 * A blow that lands and is held stops all it moved. Without this, a hammer that only the strike pose names would rise again at once, because its next key
 * is the recovery. Bones that the strike left alone go on with what they were doing.
 */
function waitOut(marks: Mark[], poses: PoseInput[], loop: boolean): void {
	poses.forEach((pose, i) => {
		let first = i;
		while (first > 0 && roleOf(poses[first - 1]) === 'strike') first--;
		if (!pose.hold || first === i || marks.some((mark) => mark.pose.t === pose.t)) return;
		const before = marks.findLast((mark) => mark.pose.t < pose.t);
		if (before && before.pose.t >= poses[first].t && (loop || marks.some((mark) => mark.pose.t > pose.t))) marks.splice(marks.indexOf(before) + 1, 0, { pose, v: before.v, waits: true });
	});
}
/** A point of a strike. `asked`: tick of its pose, before any lag. */
interface Point {
	t: number;
	v: Vec3;
	asked: number;
}
/** A pose that a bone passes on another tick than asked, because one movement only gets faster. */
export interface Late {
	asked: number;
	got: number;
}
/** Through all points of a strike in one go, faster and faster. As far as that allows, each point keeps its tick. */
function sweep(points: Point[], ease?: string): { curve: Curve; late: Late[] } {
	const [first, last] = [points[0], points[points.length - 1]];
	const ways = points.slice(1).reduce((list, { v }, i) => [...list, list[i] + apart(points[i].v, v)], [0]);
	const total = ways[ways.length - 1] || 1, span = last.t - first.t;
	const inner = points.slice(1, -1).map(({ t, asked }, i) => ({ t, asked, x: (t - first.t) / span, share: Math.min(0.98, Math.max(0.02, ways[i + 1] / total)) }));
	const wanted = inner.reduce((sum, { x, share }) => sum + Math.log(share) / Math.log(x), 0) / inner.length;
	const power = Math.min(3.5, Math.max(1.4, wanted));
	const pace = ease ? easing(ease) : (x: number) => x ** power;
	return {
		curve: (t) => {
			const way = pace(Math.min(1, Math.max(0, (t - first.t) / span))) * total;
			const i = Math.max(1, ways.findIndex((w) => w >= way - 1e-9)), step = ways[i] - ways[i - 1];
			return way > total ? [...last.v] : mix(points[i - 1].v, points[i].v, step ? (way - ways[i - 1]) / step : 1);
		},
		late: ease ? [] : inner.filter(({ share }) => share > 0.05).map(({ t, asked, share }) => ({ asked, got: round(asked + first.t + span * share ** (1 / power) - t, 1) })).filter(({ asked, got }) => Math.abs(got - asked) >= 1),
	};
}

/** One bone, one channel: from the marks the poses leave to keys with arrival, overshoot, hold and drift. `lands`: ticks on which this bone lands a blow. */
export function keysFromPoses(marks: Mark[], options: { channel: Channel; length: number; loop: boolean; lag: number | ((pose: PoseInput) => number); exact?: boolean; steps?: boolean; late?: Late[]; lands?: number[] }): KeyMark[] {
	const { channel, length, loop } = options;
	const neutral = NEUTRAL[channel];
	const lagOf = (pose: PoseInput) => (loop ? 0 : typeof options.lag === 'number' ? options.lag : options.lag(pose));
	const place = (v: Vec3) => roundFor(channel, v);
	const keys: KeyMark[] = [];
	if (!loop && marks[0].pose.t > 0) keys.push({ t: 0, v: [...neutral], interp: 'linear' });
	let before: Vec3 = loop ? marks[marks.length - 1].v : neutral;
	/** Strike poses on the way to the blow. */
	let through: Point[] = [];
	marks.forEach((mark, i) => {
		const { pose, v, ease, arc } = mark;
		// The body leads into a blow, but never by so much that its own way there becomes a jerk.
		const asked = lagOf(pose), lag = asked < 0 && !options.exact ? Math.max(asked, -Math.round(0.35 * (pose.t - (i ? marks[i - 1].pose.t + (marks[i - 1].pose.hold ?? 0) : 0)))) : asked;
		const role = roleOf(pose), habit = HABITS[role];
		const last = keys[keys.length - 1];
		const next = marks[i + 1];
		const earliest = last ? last.t + 1 : 0;
		const latest = next ? next.pose.t + lagOf(next.pose) - 1 : length;
		let t = Math.max(earliest, pose.t === 0 ? 0 : Math.min(pose.t + lag, length));
		if (t > length) return;
		if (!options.steps && last && leadsOn(before, mark, next)) {
			through.push({ t: Math.max(t, (through[through.length - 1]?.t ?? last.t) + 1), v, asked: pose.t });
			before = v;
			return;
		}
		const via = through.filter((point) => point.t < t);
		through = [];
		const moved = !same(v, before);
		// What follows at once is the overshoot already: past the mark, back and on again would be a jerk.
		const goesOn = next && next.pose.t - pose.t - (pose.hold ?? 0) <= 6 && ['strike', 'follow'].includes(roleOf(next.pose));
		const way = apart(before, v), wanted = mark.overshoot ?? pose.overshoot;
		// What lands a blow is stopped by what it hits.
		const lands = !!options.lands?.includes(t) && role === 'strike';
		const over = moved && pose.t > 0 ? (wanted ?? (goesOn || lands ? 0 : Math.min(habit.overshoot, MODEST[channel] / way))) : 0;
		let settle = Math.max(1, pose.settle ?? habit.settle);
		// The last pose has no room behind it, so it arrives earlier and calms down on its tick.
		if (over && !next && t + settle > length && t - settle >= earliest + 2) t -= settle;
		settle = Math.min(settle, latest - t);
		const arrives: Vec3 = over && settle >= 1 ? mix(before, v, 1 + over) : v;
		const soft = !(ease ?? pose.ease) && role !== 'strike' && !options.steps;
		const how = ease ?? pose.ease ?? (role === 'windup' && last && t - last.t <= 5 ? 'easeOutQuad' : habit.ease);
		if (how === 'hold' && last) keys.push({ t, v: [...((last.post ?? last.v) as Vec3)], post: place(arrives), interp: 'linear' });
		else if (via.length && last) {
			const { curve, late } = sweep([{ t: last.t, v: (last.post ?? last.v) as Vec3, asked: last.t }, ...via, { t, v: arrives, asked: pose.t }], ease ?? pose.ease);
			keys.push({ t, v: place(arrives), interp: 'linear', via: curve, ...(lands && { hit: true }) });
			options.late?.push(...late);
		} else if (arc && last && t - last.t >= 2) {
			const share = easing(how), [from, to, start] = [(last.post ?? last.v) as Vec3, arrives, last.t];
			const bow: Curve = (at) => {
				const x = (at - start) / (t - start);
				return from.map((f, k) => f + (to[k] - f) * share(x) + arc[k] * Math.sin(Math.PI * share(x))) as Vec3;
			};
			keys.push({ t, v: place(arrives), interp: 'linear', via: bow, ...(lands && { hit: true }) });
		} else {
			easing(how === 'hold' ? 'linear' : how);
			keys.push({ ...tidy({ t, v: place(arrives), interp: 'linear', easing: last && how !== 'hold' ? how : undefined }), ...(last && soft && { soft }), ...(lands && { hit: true }) });
		}
		if (over && settle >= 1) keys.push(tidy({ t: (t += settle), v: place(v), interp: 'linear', easing: 'easeInOutSine' }));
		const hold = Math.min(pose.hold ?? 0, latest - t);
		if (hold >= 1) {
			// A pose that is held keeps creeping, or it looks switched off: on the way it came, after an overshoot on the way back.
			const drift = pose.drift ?? (hold >= 3 && moved ? (over ? -0.03 : 0.04) : 0);
			keys.push(tidy({ t: t + hold, v: place(mix(before, v, 1 + drift)), interp: 'linear', easing: drift ? 'easeOutSine' : undefined }));
		}
		before = v;
	});
	if (!loop) return keys;
	const first = marks[0];
	const closed = keys[0].t === 0 && keys[keys.length - 1].t < length
		? [...keys, { ...tidy({ t: length, v: [...keys[0].v], interp: 'linear', easing: first.ease ?? first.pose.ease ?? HABITS[roleOf(first.pose)].ease }), ...(!(first.ease ?? first.pose.ease) && { soft: true }) }]
		: closeLoop(keys, length);
	return closed;
}

/**
 * People like to write down the last pose of a loop as well. When it says what tick 0 says it can go; bones that only it mentions are moved to tick 0.
 */
export function closeCircle(poses: PoseInput[], length: number, find: (name: string) => Ref): { poses: PoseInput[]; dropped: boolean } {
	const last = poses.find((pose) => pose.t === length);
	if (!last) return { poses, dropped: false };
	const others = poses.filter((pose) => pose !== last), first = others.find((pose) => pose.t === 0);
	if (!first) return { poses: [{ ...last, t: 0 }, ...others], dropped: true };
	const say = (v: Vec3) => v.join(', ');
	const wrong: string[] = [];
	const bones = { ...first.bones }, feet = { ...first.feet };
	const named = <T>(list: Record<string, T> | undefined, name: string) => Object.entries(list ?? {}).find(([key]) => find(key) === find(name))?.[1];
	for (const [name, pose] of Object.entries(last.bones ?? {})) {
		const start = named(first.bones, name);
		for (const [short, channel] of Object.entries(CHANNELS)) {
			const v = pose[short as keyof typeof CHANNELS], known = start?.[short as keyof typeof CHANNELS] ?? (start || first.rest ? NEUTRAL[channel] : undefined);
			if (v && known && !same(v, known)) wrong.push(`${name} ${short} ${say(v)} against ${say(known)}`);
		}
		if (!start) bones[name] = pose;
	}
	for (const [name, v] of Object.entries(last.feet ?? {})) {
		const start = named(first.feet, name) ?? (first.rest ? NEUTRAL.position : undefined);
		if (start && !same(v, start)) wrong.push(`foot of ${name} ${say(v)} against ${say(start)}`);
		if (!start) feet[name] = v;
	}
	if (last.rest) {
		for (const [name, pose] of Object.entries(first.bones ?? {})) {
			for (const [short, channel] of Object.entries(CHANNELS)) {
				const known = pose[short as keyof typeof CHANNELS];
				if (known && !named(last.bones, name) && !same(known, NEUTRAL[channel])) wrong.push(`${name} ${short} at rest against ${say(known)}`);
			}
		}
	}
	if (wrong.length) {
		throw new ToolError(
			'BAD_INPUT', `In a loop, tick ${length} is tick 0 again, but the two poses differ: ${wrong.slice(0, 4).join('; ')}${wrong.length > 4 ? ` and ${wrong.length - 4} more` : ''}.`,
			`Leave the pose at ${length} out: the clip returns to the pose at 0 by itself. To show it as a pose of its own, put it earlier. If the clip should not repeat, set loop to "once" or "hold".`,
		);
	}
	return { poses: [{ ...first, bones, feet, rest: first.rest || last.rest }, ...others.filter((pose) => pose !== first)], dropped: true };
}

/** The legs of a walk, each with its knee: as asked for this leg, as asked for all, or as nature has it. */
function legsOf(rig: Rig, { walk, knees }: Pick<ClipInput, 'walk' | 'knees'>, find: (name: string) => Ref) {
	const legs = walk?.legs?.map((leg) => ({ ...leg, bone: find(leg.bone) })) ?? findLegs(rig).map((bone) => ({ bone }));
	const own = new Map(Object.entries(knees ?? {}).map(([name, way]) => [find(name), way])), usual = kneesOf(rig, legs.map(({ bone }) => bone));
	const kneeOf = (bone: Ref): Knee => own.get(bone) ?? walk?.knee ?? usual.get(bone) ?? 'forward';
	return { legs: legs.map((leg) => ({ ...leg, knee: kneeOf(leg.bone) })), kneeOf };
}

/** Ticks one cycle of this walk takes at its speed. */
export function cycleOf(input: Pick<ClipInput, 'knees'> & { walk: WalkInput }, snapshot: Snapshot): number | undefined {
	const rig = new Rig(snapshot);
	return steps(walkers(rig, legsOf(rig, input, (name) => resolveRef(snapshot.bones, name, 'bone').ref).legs), input.walk).ticks;
}

/** A clip out of poses, waves, steps, planted feet and loose parts. Pure: reads a snapshot, returns keys. */
export function compose(input: ClipInput, snapshot: Snapshot, playback: Playback): Composed {
	const rig = new Rig(snapshot);
	const { length, playMode, loop } = { length: input.length, playMode: input.loop, loop: input.loop === 'loop' };
	const stage = new Stage(rig, length, loop);
	const find = (name: string): Ref => resolveRef(snapshot.bones, name, 'bone').ref;
	const snapped: Snap[] = [], notes: string[] = [], warnings: string[] = [];
	const out: Composed = { tracks: [], snapped, notes, warnings };
	const authored = new Map<string, { bone: Ref; channel: Channel; keys: Key[] }>();

	// Poses.
	const circle = loop ? closeCircle(input.poses, length, find) : { poses: input.poses, dropped: false };
	if (circle.dropped) notes.push(`The pose at tick ${length} is the one at tick 0, so it was left out.`);
	const poses = [...circle.poses].sort((a, b) => a.t - b.t);
	if ((input.start || input.end) && loop) throw new ToolError('BAD_INPUT', 'A loop has no start and no end.', 'start and end are for clips that play once: a transition, or a move that comes out of the idle and goes back to it.');
	if ((input.start || input.end) && playback.id === 'vanilla') throw new ToolError('TARGET_LIMIT', 'Vanilla adds clips up instead of blending them: an idle goes on under an attack.', 'Leave start and end out and let the clip begin and end at rest. The walk fades in by itself with animateWalk.');
	const lives = { start: input.start && liveOf(snapshot, input.start, input.name ?? ''), end: input.end && liveOf(snapshot, input.end, input.name ?? '') };
	// Into another clip: what the poses did is over by then.
	if (lives.end && poses.length && poses[poses.length - 1].t < length) poses.push({ t: length, role: 'recover', rest: true, overshoot: 0 });
	for (const [i, pose] of poses.entries()) {
		if (pose.t > length) throw new ToolError('BAD_INPUT', `A pose sits at tick ${pose.t}, but the clip ends at ${length}.`);
		if (poses[i + 1]?.t === pose.t) throw new ToolError('BAD_INPUT', `Two poses sit at tick ${pose.t}.`, 'Put both into one pose.');
	}
	const marks = new Map<string, { bone: Ref; channel: Channel; marks: Mark[] }>();
	const markOf = (bone: Ref, channel: Channel) => {
		const key = `${bone} ${channel}`;
		if (!marks.has(key)) marks.set(key, { bone, channel, marks: [] });
		return marks.get(key)!.marks;
	};
	for (const pose of poses) {
		for (const [name, { ease, arc, overshoot, ...values }] of Object.entries(pose.bones ?? {})) {
			const bone = find(name);
			for (const [short, channel] of Object.entries(CHANNELS)) {
				const v = values[short as keyof typeof CHANNELS];
				if (v) markOf(bone, channel).push({ pose, v, ease, arc: channel === 'rotation' ? arc : undefined, overshoot });
			}
		}
	}
	// A clip that comes from another one starts in its pose, and where it leads into one, rest is what that one does.
	for (const pose of poses.filter((p) => p.rest)) {
		const live = pose.t === 0 ? lives.start : poses[poses.length - 1] === pose ? lives.end : undefined;
		for (const [key, { channel, marks: list }] of marks) if (!list.some((mark) => mark.pose === pose)) list.push({ pose, v: live?.tracks.get(key)?.at(0) ?? [...NEUTRAL[channel]] });
	}
	if (lives.start) for (const [key, { marks: list }] of marks) {
		const at = lives.start.tracks.get(key)?.at(0);
		if (at && !list.some(({ pose }) => pose.t === 0)) list.push({ pose: { t: 0 }, v: at });
	}
	const moving = new Set([...marks.values()].map(({ bone }) => bone));
	const depth = (bone: Ref) => rig.ancestors(bone).filter((ref) => moving.has(ref)).length;
	const own = new Map(Object.entries(input.lag).map(([name, ticks]) => [find(name), ticks]));
	for (const { marks: list } of marks.values()) {
		list.sort((a, b) => a.pose.t - b.pose.t);
		waitOut(list, poses, loop);
	}
	const hit = poses.find((pose) => pose.hit);
	const swinging = new Set(input.drag.flatMap((chain) => chain.bones.map(find)));
	const striker = hit && (typeof hit.hit === 'string' ? find(hit.hit) : strikerOf(hit, [...marks.values()].filter(({ bone }) => !swinging.has(bone)), rig, input.name ?? ''));
	// A weapon may have no pose of its own: then the arm that holds it is what arrives.
	const bearer = striker && [striker, ...rig.ancestors(striker)].find((ref) => moving.has(ref));
	if (striker && !bearer) throw new ToolError('BAD_INPUT', `${striker} is to land the blow, but neither it nor a bone above it has a pose.`, 'Name the bone that hits in hit, and pose it or the arm that carries it.');
	/** Every blow, with the bones between the body and what hits. */
	const struck = poses.filter((pose) => pose.hit).map((pose) => {
		const by = pose === hit ? striker : typeof pose.hit === 'string' ? find(pose.hit) : strikerOf(pose, [...marks.values()].filter(({ bone }) => !swinging.has(bone)), rig, input.name ?? '');
		const line = by ? [by, ...rig.ancestors(by)] : [];
		return { pose, by, line, first: line.find((ref) => moving.has(ref)) };
	});
	// The bone that carries the blow has to be there on that tick, so the body starts earlier instead of the tip later. In a combo each pose belongs to the blow it leads to.
	const lagOf = (bone: Ref, pose = hit) => {
		const blow = struck.find((one) => pose && one.pose.t >= pose.t) ?? struck[struck.length - 1];
		return own.get(bone) ?? Math.round((depth(bone) - (blow?.first && !loop ? depth(blow.first) : 0)) * input.overlap);
	};
	const late = new Map<number, { bone: Ref; got: number }>();
	const blows = struck.map((blow) => ({ ...blow, t: Math.min(length, blow.pose.t + (blow.first ? lagOf(blow.first, blow.pose) : 0)) }));
	// Machines have no overlap, and nothing softens them either.
	const width = input.smooth ?? (input.overlap ? 1.5 : 0);
	for (const [key, { bone, channel, marks: list }] of marks) {
		const moved: Late[] = [], radius = channel === 'position' ? 1 : rig.radius(bone) / (channel === 'rotation' ? 57.3 : 1);
		const lands = blows.filter(({ pose, line, t }) => pose.shock !== 0 && (line.includes(bone) || line.some((ref) => rig.ancestors(bone).includes(ref) && ref === line[0])) && Math.min(length, pose.t + lagOf(bone, pose)) === t).map(({ t }) => t);
		const keys = keysFromPoses(list, { channel, length, loop, lag: (pose) => lagOf(bone, pose), exact: own.has(bone), late: moved, lands });
		for (const { asked, got } of moved) if (Math.abs(got - asked) > Math.abs((late.get(asked)?.got ?? asked) - asked)) late.set(asked, { bone, got });
		const whole = flow(keys, loop), plain = curveOf(keys, input.loop), jumps = keys.some((k) => k.post);
		const back = loop ? lagOf(bone) : 0;
		const shifted = (curve: Curve): Curve => (back ? (t) => curve((((t - back) % length) + length) % length) : curve);
		// Keys that already say it well stay as they are: a person can read them.
		const clear = playback.easings.length > 1 && !keys.some((k) => k.via) && Array.from({ length: length * 2 }, (_, i) => i / 2).every((t) => apart(whole(t), plain(t)) * radius < 0.1);
		const calm = jolt(whole, keys, length, loop) * radius < JOLT || !width;
		let curve = shifted(jumps || calm ? whole : soften(whole, length, loop, width, lands));
		let kept = clear && (calm || jumps);
		const cap = channel === 'rotation' ? 7 : channel === 'position' ? 0.8 : 0;
		for (const { pose, line, t } of blows) {
			const strength = (pose.shock ?? 1) * (width ? 1 : 0);
			if (!strength || !cap || !line.includes(bone)) continue;
			const direct = lands.includes(t), felt = shock(curve, direct ? t : Math.min(t, pose.t + lagOf(bone, pose)), length, strength * (direct ? 1 : 0.4), cap, t);
			if (!felt) continue;
			const base = curve;
			curve = (at) => add(base(at), felt(at));
			kept = false;
		}
		if (kept) authored.set(key, { bone, channel, keys: back ? shiftLoop(keys, back, length, channel, playback) : keys });
		stage.add(bone, channel, curve, kept);
	}
	out.hits = blows.flatMap(({ t, by }) => (by ? [{ t, bone: by }] : []));
	out.hit = out.hits[0];
	for (const [asked, { bone, got }] of late) snapped.push({ ref: bone, field: 'tick of the strike pose', asked, got });
	if (late.size) notes.push('Strike poses in a row are one movement that gets faster until the blow. A pose that would need the speed earlier is passed later. For two separate moves give the first one a hold.');

	// Its neighbours.
	let edges: Join | undefined;
	if (input.start || input.end) {
		const [from, to] = [poses.find(({ t }) => t > 0)?.t, poses.findLast(({ t }) => t < length)];
		const window = (ticks: number) => Math.min(length, Math.max(3, ticks));
		edges = {
			start: lives.start ?? undefined, end: lives.end ?? undefined, posed: new Set(marks.keys()),
			first: { from: 0, to: window(from ?? length) }, last: { from: length - window(to ? length - to.t - (to.hold ?? 0) : length), to: length },
		};
		if (!poses.length && !(edges.start && edges.end)) throw new ToolError('BAD_INPUT', 'A transition needs both start and end.', 'Give the other clip too, or poses for the way in between.');
		const skipped = [...(edges.start?.skipped ?? []), ...(edges.end?.skipped ?? [])];
		if (skipped.length) notes.push(`Formulas were not followed: ${skipped.join(', ')}. Write those waves without molang to blend them.`);
	}

	// Waves.
	const molang = new Map<string, { bone: Ref; channel: Channel; parts: [string[], string[], string[]] }>();
	const waves = input.waves.flatMap(({ bone, bones, step, grow = 1.25, ...wave }) => (bones ?? [bone!]).map((name, i) => ({ ...wave, bone: name, amount: wave.amount * grow ** i, delay: wave.delay + i * (step ?? (wave.period ?? length) / 9) })));
	for (const wave of waves) {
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

	const { legs, kneeOf } = legsOf(rig, input, find);
	// Parts with a movement of their own keep it. A pose that never changes is only a stance.
	const taken = new Set([...waves.filter(({ channel }) => channel === 'rot').map(({ bone }) => find(bone)), ...[...marks.values()].filter(({ marks: list }) => list.some(({ v }) => !same(v, list[0].v))).map(({ bone }) => bone), ...input.steady.map(({ bone }) => find(bone)), ...swinging]);
	if (edges) join(stage, edges, input.overlap, new Set(legs.flatMap(({ bone }) => { const leg = legOf(rig, bone); return leg ? [leg.bone, leg.lower ?? leg.bone, leg.ankle ?? leg.bone] : []; })));
	const stands: Ref[] = [];
	if (input.idle) {
		if (!loop) throw new ToolError('BAD_INPUT', 'idle is made for a clip that repeats.', 'Set loop to "loop".');
		if (input.walk) throw new ToolError('BAD_INPUT', 'A clip either stands (idle) or walks (walk).', 'Take one of them out.');
		const own = legs.filter(({ bone }) => ![bone, ...rig.inside(bone)].some((ref) => moving.has(ref)));
		const body = legs.length > 1 ? carrierOf(rig, legs) : rig.snapshot.bones.find(({ ref, parent }) => !parent && rig.cubes(ref).length)?.ref;
		const reach = Math.min(...legs.flatMap(({ bone }) => legOf(rig, bone)?.reach ?? []), 16);
		// Poses are a stance or an act on top of the breath. Only a wave of its own takes a bone out.
		const busy = new Set([...waves.filter(({ channel }) => channel === 'rot').map(({ bone }) => find(bone)), ...swinging]);
		const { moved, left } = idle(stage, { amount: input.idle.amount ?? 1, body, trunk: trunkOf(rig, body), taken: busy, reach, weight: (input.idle.weight ?? true) && legs.length > 1 });
		stands.push(...own.map(({ bone }) => bone));
		notes.push(`idle moves ${moved.join(', ') || 'nothing'}.${left.length ? ` Not ${left.join(', ')}: they have waves or drag of their own.` : ''}${stands.length ? ' All feet are planted.' : ''}`);
	}

	// Steps and planted feet.
	if (input.walk) {
		const { body, arms, knee, spine, ...rest } = input.walk;
		out.walk = walk(stage, { ...rest, legs, taken, spine: spine?.map(find), body: body ? find(body) : undefined, arms: (arms ?? []).map((arm) => ({ ...arm, bone: find(arm.bone) })) });
		const still = spine ? [] : trunkOf(rig, out.walk.body).torso.filter((bone) => !out.walk!.trunk.includes(bone));
		if (still.length) notes.push(`${still.join(', ')} ${still.length > 1 ? 'have' : 'has'} a movement of ${still.length > 1 ? 'their' : 'its'} own and so none from the steps.`);
		if (out.walk.trunk.length && !spine) notes.push(`${out.walk.trunk.join(', ')} move${out.walk.trunk.length > 1 ? '' : 's'} with the steps. walk.spine names other bones, [] stops it.`);
		if (out.walk.dropped) notes.push(`${out.walk.body} rides ${out.walk.dropped} px lower, so that the feet reach the ground at the ends of the stride. A shorter stride lets it stand taller, a pose does not.`);
		for (const { bone, by } of out.walk.pulled) notes.push(`${bone} is pulled ${by} px out of its hip at the end of the stride. Shorten walk.stride or lower the body.`);
		const { stride, natural } = out.walk;
		if (rest.speed && rest.stride && Math.abs(rest.stride - stride) > 0.05) snapped.push({ ref: out.walk.body, field: 'walk.stride', asked: rest.stride, got: stride });
		if (rest.speed && (stride > natural * 1.4 || stride < natural * 0.5)) {
			const ticks = cycleOf({ ...input, walk: { ...input.walk, stride: undefined } }, snapshot)!;
			warnings.push(`${rest.speed} blocks per tick with ${length} ticks per cycle makes a stride of ${stride} px, and legs like these take about ${natural}. ${ticks === length ? 'They are too short for this speed: take a slower one, gait "bound", or accept that the feet slide.' : `Length ${ticks} fits better.`}`);
		}
		const jointed = out.walk.legs.filter(({ lower }) => lower), back = jointed.filter((leg) => leg.knee < 0);
		if (back.length && !knee) notes.push(`Knees point back on ${back.map(({ bone }) => bone).join(', ')}, forward on the others. knees changes single legs.`);
	}
	const walking = new Set(out.walk?.legs.map((leg) => leg.bone));
	const planted: Leg[] = [], replant: (() => void)[] = out.walk ? [out.walk.replant] : [];
	const placed = new Set([...[...input.plant, ...poses.flatMap((pose) => Object.keys(pose.feet ?? {}))].map(find), ...stands]);
	const goes = [...placed].map((bone) => {
		if (walking.has(bone)) throw new ToolError('BAD_INPUT', `${bone} already walks.`, 'Leave it out of plant and feet.');
		if (moving.has(bone)) throw new ToolError('BAD_INPUT', `${bone} has angles in a pose and is also planted.`, 'Either say where the foot goes (feet, plant) or how the leg turns (bones), for the whole clip.');
		const leg = legOf(rig, bone, kneeOf(bone));
		if (!leg) throw new ToolError('BAD_INPUT', `${bone} contains no visible cube, so it has no foot.`);
		planted.push(leg);
		const met = edges && meets(rig, leg, edges, length);
		const list: Mark[] = poses.flatMap((pose, i) => {
			const at = Object.entries(pose.feet ?? {}).find(([name]) => find(name) === bone)?.[1];
			return at ? [{ pose: { ...pose, overshoot: 0 }, v: at }] : pose.rest ? [{ pose: { ...pose, overshoot: 0 }, v: (pose.t && i === poses.length - 1 && met?.goal) || [0, 0, 0] }] : [];
		});
		if (met?.from && list[0]?.pose.t !== 0) list.unshift({ pose: { t: 0 }, v: met.from });
		waitOut(list, poses, loop);
		const carrier = rig.ancestors(bone).find((ref) => marks.has(`${ref} position`) || marks.has(`${ref} rotation`));
		const keys = list.some((mark) => mark.v.some((v) => Math.abs(v) > 0.01)) ? keysFromPoses(list, { channel: 'position', length, loop, lag: (pose) => own.get(bone) ?? (carrier ? lagOf(carrier, pose) : 0), steps: true }) : [];
		const ways = keys.slice(1).map((to, i) => ({ from: keys[i], to, far: Math.hypot((to.v[0] as number) - (keys[i].v[0] as number), (to.v[2] as number) - (keys[i].v[2] as number)) }));
		return { bone, leg, met, keys, ways };
	});
	/** Nobody moves all feet at once without a jump. Share of the time in which this one steps, from and to, when the side of `lead` goes first. */
	const turnOf = (leg: Leg, { from, to }: (typeof goes)[number]['ways'][number], lead: Leg): [number, number] => {
		const span = to.t - from.t, all = goes.map((one) => one.ways.find((other) => other.far > 0.4 && Math.min(other.to.t, to.t) - Math.max(other.from.t, from.t) > span / 2));
		if (goes.length < 2 || goes.length < legs.length || span < 8 || all.some((way) => !way || (way.to.v[1] as number) > 0.5 || (way.from.v[1] as number) > 0.5) || poses.some((pose) => roleOf(pose) === 'strike' && pose.t > from.t && pose.t <= to.t)) return [0, 1];
		return goesFirst(leg, lead) ? [0, 0.55] : [0.45, 1];
	};
	const pathOf = ({ leg, met, keys, ways }: (typeof goes)[number], lead: Leg): Curve => {
		const slide: Curve = keys.length ? curveOf(keys, input.loop) : () => [0, 0, 0], turns = ways.map((way) => turnOf(leg, way, lead));
		return (t) => {
			const i = keys.findIndex((key) => key.t >= t - 1e-6) - 1, way = ways[i];
			let v = slide(t);
			if (way && way.far > 0.4) {
				// A foot that travels is lifted. Nobody drags it across the floor on purpose without saying so. It is up before it goes and stands before it carries.
				const [first, last] = turns[i], x = Math.min(1, Math.max(0, ((t - way.from.t) / (way.to.t - way.from.t) - first) / (last - first)));
				v = mix(way.from.v as Vec3, way.to.v as Vec3, smooth((x - 0.06) / 0.84));
				v[1] += Math.min(2, 0.4 * way.far) * rise(x);
			}
			return met ? add(v, met.at(t)) : v;
		};
	};
	// Either side may go first: the one that leaves a foot on the floor most of the time.
	const leads = goes.length ? [goes[0].leg, goes.find(({ leg }) => !goesFirst(leg, goes[0].leg))?.leg ?? goes[0].leg] : [];
	const [paths] = leads.map((lead) => {
		const list = goes.map((one) => pathOf(one, lead));
		return { list, floats: Array.from({ length }, (_, t) => Math.max(0, Math.min(...list.map((path) => path(t + 0.5)[1])))).reduce((sum, y) => sum + y, 0) };
	}).sort((a, b) => a.floats - b.floats);
	for (const [i, { bone, leg, met, keys }] of goes.entries()) {
		const path = paths.list[i], sent: Curve = keys.length ? curveOf(keys, input.loop) : () => [0, 0, 0], own = tiltOf(stage, leg);
		const tilt: Curve = met ? (t) => add(own(t), met.tilt(t)) : own, pulls = plant(stage, leg, path, tilt);
		replant.push(() => void plant(stage, leg, path, tilt));
		const most = Math.max(...pulls);
		if (most > 0.6) warnings.push(tooFar(stage, leg, path, sent, pulls, rig.ancestors(bone).find((ref) => marks.has(`${ref} position`))));
	}

	if (edges) {
		const free = legs.filter(({ bone }) => !placed.has(bone) && !rig.inside(bone).some((ref) => moving.has(ref))).flatMap(({ bone }) => legOf(rig, bone, kneeOf(bone)) ?? []);
		replant.push(stepOver(stage, free, edges));
		planted.push(...free);
	}

	// Calm and loose parts come last: they answer to everything above.
	for (const { bone, amount, late } of input.steady) steady(stage, find(bone), amount, late);
	const chains = input.drag.map((plan) => ({ ...plan, bones: plan.bones.map(find), avoid: plan.avoid?.map(find) })).sort((a, b) => rig.ancestors(a.bones[0]).length - rig.ancestors(b.bones[0]).length);
	for (const chain of chains) {
		chain.bones.forEach((bone, i) => {
			if (i && !rig.ancestors(bone).includes(chain.bones[i - 1])) throw new ToolError('BAD_INPUT', `${bone} does not hang on ${chain.bones[i - 1]}.`, 'List a chain from its root to its tip, and separate chains as separate entries.');
		});
		drag(stage, chain, playMode === 'once');
	}

	// Keys.
	const legBones = new Set([...walking, ...placed]);
	const solved = new Set([...(out.walk?.legs ?? []), ...planted].flatMap(({ bone, lower, ankle }) => [bone, lower, ankle]));
	const loose = new Set(chains.flatMap((chain) => chain.bones));
	// First what carries the legs, then the legs again under what its keys really play. Otherwise every rounding above them moves the feet.
	const above = new Set([...solved].flatMap((bone) => (bone ? rig.ancestors(bone).filter((ref) => !solved.has(ref)) : [])));
	const order = [...stage.used].map((key) => ({ key, foot: solved.has(key.slice(0, key.lastIndexOf(' '))) })).sort((a, b) => Number(a.foot) - Number(b.foot));
	let settled = !replant.length;
	for (const { key, foot } of order) {
		if (foot && !settled) {
			replant.forEach((again) => again());
			settled = true;
		}
		const split = key.lastIndexOf(' ');
		const [bone, channel] = [key.slice(0, split), key.slice(split + 1) as Channel];
		const written = authored.get(key), formula = molang.get(key);
		let keys: Key[];
		if (!stage.mixed.has(key) && written) keys = written.keys;
		else if (formula && formula.parts[0][0] !== '?' && !written && !solved.has(bone) && !input.drag.some((d) => d.bones.map(find).includes(bone)) && !input.steady.some((s) => find(s.bone) === bone) && out.walk?.body !== bone) {
			const neutral = NEUTRAL[channel];
			keys = [{ t: 0, v: formula.parts.map((parts, i) => (parts.length ? [...(neutral[i] ? [String(neutral[i])] : []), ...parts].join(' + ') : neutral[i])) as Key['v'], interp: 'linear' }];
		} else {
			// Nobody sees a twentieth of a pixel, and every key that is not there is one less in the user's way.
			const tolerance = channel === 'rotation' ? Math.min(1, Math.max(0.3, (0.08 / rig.radius(bone)) * 57.3)) * (loose.has(bone) ? 2 : foot ? 0.75 : 1) : TOLERANCE[channel] * (legBones.has(bone) ? 0.8 : 1);
			keys = fitTrack(stage.curve(bone, channel), length, channel, loop, tolerance);
			if (keys.length === 1 && same(keys[0].v as Vec3, NEUTRAL[channel])) continue;
		}
		if (above.has(bone) && numericTrack(keys)) stage.settle(bone, channel, curveOf(keys, input.loop));
		out.tracks.push({ bone, channel, keys: keys.map(tidy) });
	}
	if (!out.tracks.length) throw new ToolError('BAD_INPUT', 'Nothing moves in this clip.', 'Give poses, waves or a walk.');
	return out;
}

const WEAPON = /sword|blade|katana|odachi|sabre|saber|dagger|knife|axe|hammer|mace|club|spear|lance|trident|halberd|staff|scythe|whip|flail|weapon|kilic|balta/i;
/** Which bone lands the blow, judged by how far each one swings its own end from the wind-up to the hit. */
function strikerOf(hit: PoseInput, tracks: { bone: Ref; channel: Channel; marks: Mark[] }[], rig: Rig, clip: string): Ref | undefined {
	const powers = new Map<Ref, number>();
	for (const { bone, channel, marks } of tracks) {
		const i = marks.findIndex((mark) => mark.pose === hit);
		if (i < 0 || channel === 'scale') continue;
		const before = marks.slice(0, i).findLast((mark) => roleOf(mark.pose) !== 'strike')?.v ?? NEUTRAL[channel];
		powers.set(bone, (powers.get(bone) ?? 0) + (channel === 'rotation' ? (apart(before, marks[i].v) / 57.3) * rig.radius(bone) : apart(before, marks[i].v)));
	}
	const movers = [...powers].map(([ref, power]) => ({ bone: rig.bone(ref), power }));
	const found = strikingChain(movers, (ref) => rig.bone(ref).parent, clip)?.striker;
	// Who holds a weapon hits with it, however far the head turns after it.
	const arms = rig.snapshot.bones.filter(({ ref, name }) => WEAPON.test(name) && rig.cubes(ref).length).map(({ ref }) => {
		const shared = new Set(found ? rig.ancestors(found.bone.ref) : []);
		return { ref, power: Math.max(0, ...[ref, ...rig.ancestors(ref)].filter((one) => !shared.has(one)).map((one) => powers.get(one) ?? 0)) };
	}).sort((a, b) => b.power - a.power);
	return found && arms[0]?.power >= 0.5 * found.power ? arms[0].ref : found?.bone.ref;
}

/** Where a foot is out of reach, by how much, and three ways out in numbers that can be typed in. */
function tooFar(stage: Stage, leg: Leg, path: Curve, sent: Curve, pulls: number[], carrier?: Ref): string {
	const { rig } = stage;
	const { pivot, parent } = rig.bone(leg.bone);
	const { span: reach, ankle } = leg;
	const worst = pulls.indexOf(Math.max(...pulls)), t = worst / SUB;
	const bad = pulls.flatMap((pull, s) => (pull > 0.6 ? [Math.round(s / SUB)] : [])), [first, last] = [bad[0], bad[bad.length - 1]];
	const when = last > first ? `from tick ${first} to ${last}` : `at tick ${first}`;
	const hip = apply(rig.world(parent, stage.pose(worst)), pivot), asked = sent(t), foot = add(leg.tip, path(t));
	const [dx, down, dz] = [foot[0] - hip[0], hip[1] - foot[1], foot[2] - hip[2]];
	const level = Math.hypot(dx, dz);
	const ways: string[] = [];
	const lower = level < reach * 0.96 ? down - Math.sqrt(reach * reach - level * level) : Infinity;
	const mover = carrier ?? parent ?? 'the body';
	if (lower < reach / 2) ways.push(`lower ${mover} by ${round(lower + 0.1, 1)} px more ${when}`);
	if (down < reach * 0.96) {
		const near = Math.sqrt(reach * reach - down * down), share = Math.max(0, level - near) / (level || 1);
		const by = [dx * share, dz * share].map((v) => round(v, 1));
		if (level > near) ways.push(`move ${mover} by pos [${by[0]}, 0, ${by[1]}] more ${when}`, `set the foot down at feet [${round(asked[0] - by[0], 1)}, ${round(asked[1], 1)}, ${round(asked[2] - by[1], 1)}]`);
	}
	if (!ways.length) {
		// Neither is enough alone: a step the leg can take, and the height it takes it from.
		const share = Math.min(1, (0.65 * reach) / level), back = [dx, dz].map((v) => v * (1 - share));
		ways.push(`set the foot down at feet [${round(asked[0] - back[0], 1)}, ${round(asked[1], 1)}, ${round(asked[2] - back[1], 1)}] and lower ${mover} by ${round(down - Math.sqrt(reach * reach - (level * share) ** 2) + 0.1, 1)} px ${when}`);
	}
	return `${leg.bone} reaches ${round(reach, 1)} px from its hip${ankle ? ' to its ankle' : ''}, but at tick ${Math.round(t)} ${ankle ? 'that' : 'its foot'} stands ${round(Math.hypot(level, down), 1)} px away, so the leg comes ${round(pulls[worst], 1)} px out of the body. ${ways.length > 1 ? 'Either' : 'Way out:'} ${ways.join(', or ')}.`;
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
		if (t < 2) return smooth(t / 2);
		if (t < 3) return 1;
		if (t < 6) return 1 - 1.18 * smooth((t - 3) / 3);
		return t < 9 ? -0.18 * (1 - smooth((t - 6) / 3)) : 0;
	},
};
