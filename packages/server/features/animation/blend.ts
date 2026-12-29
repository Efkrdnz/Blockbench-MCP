import { apply, multiply, resolveRef, subtract, ToolError, type Channel, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { plant, soleAt, type Leg } from './feet.ts';
import { byTime, curveOf, isNumeric, type Curve } from './keys.ts';
import { anglesOf, invert, still, turnOnly, type Pose, type Rig } from './space.ts';
import type { Stage } from './stage.ts';
import { rise } from './walk.ts';

/** Another clip that this one comes from or leads into, and the tick of it that is met. */
export interface EdgeInput {
	clip: string;
	t?: number;
}
/** A clip that goes on moving while it is blended. */
export interface Live {
	ref: Ref;
	loop: boolean;
	length: number;
	tracks: Map<string, { bone: Ref; channel: Channel; at: Curve }>;
	/** Tracks with formulas, which only the game can work out. */
	skipped: string[];
	pose(t: number): Pose;
}
export function liveOf(snapshot: Snapshot, { clip: name, t: tick = 0 }: EdgeInput, self: string): Live {
	const clip = resolveRef(snapshot.animations, name, 'clip');
	if (clip.name === self) throw new ToolError('BAD_INPUT', 'A clip cannot start from or end in itself.');
	if (tick > clip.length) throw new ToolError('BAD_INPUT', `${clip.ref} is only ${clip.length} ticks long.`);
	const loop = clip.loop === 'loop', { length } = clip;
	const tracks: Live['tracks'] = new Map(), skipped: string[] = [];
	for (const { bone, channel, keys } of clip.tracks) {
		if (!keys.length) continue;
		if (!keys.every((key) => isNumeric(key.v) && (!key.post || isNumeric(key.post)))) {
			skipped.push(`${bone} ${channel}`);
			continue;
		}
		const curve = curveOf(byTime(keys), clip.loop);
		tracks.set(`${bone} ${channel}`, { bone, channel, at: (t) => curve(loop ? (((t + tick) % length) + length) % length : Math.min(length, Math.max(0, t + tick))) });
	}
	return {
		ref: clip.ref, loop, length, tracks, skipped,
		pose: (t) => {
			const cache = new Map<Ref, ReturnType<typeof still>>();
			return (bone) => {
				let own = cache.get(bone);
				if (!own) {
					own = still();
					for (const channel of ['rotation', 'position', 'scale'] as const) {
						const track = tracks.get(`${bone} ${channel}`);
						if (track) own[channel] = track.at(t);
					}
					cache.set(bone, own);
				}
				return own;
			};
		},
	};
}

const ease = (x: number) => {
	const c = Math.min(1, Math.max(0, x));
	return c * c * c * (c * (6 * c - 15) + 10);
};
/** The part of a clip in which it still belongs to the one before, and the part in which it already belongs to the next. */
export interface Window {
	from: number;
	to: number;
}
export interface Join {
	start?: Live;
	end?: Live;
	first: Window;
	last: Window;
	/** `bone channel` of what the poses move. They start and end in the poses of the neighbours already. */
	posed: ReadonlySet<string>;
}
/**
 * Joins a clip to its neighbours. Both go on moving while they are blended, so at either end the pose and its pace are those of the other clip, and
 * nothing waits for anything. What no pose mentions keeps doing what the neighbours do. Outer bones follow the body. Legs are left out, they step.
 */
export function join(stage: Stage, { start, end, first, last, posed }: Join, overlap: number, legs: ReadonlySet<Ref>): void {
	const { rig, length } = stage;
	const keys = new Map([...(start?.tracks ?? []), ...(end?.tracks ?? [])].map(([key, { bone, channel }]) => [key, { bone, channel }]));
	const deepest = Math.max(1, ...[...keys.values()].map(({ bone }) => rig.ancestors(bone).length));
	const late = (bone: Ref, { from, to }: Window): Window => {
		const share = rig.ancestors(bone).length / deepest, by = Math.min((to - from) * 0.35, overlap * 2);
		return { from: from + by * share, to: to - by * (1 - share) };
	};
	for (const [key, { bone, channel }] of keys) {
		if (legs.has(bone)) continue;
		const [a, b] = [start?.tracks.get(key), end?.tracks.get(key)], rest = channel === 'scale' ? 1 : 0;
		const [out, into] = [late(bone, first), late(bone, last)], across = late(bone, { from: 0, to: length }), alone = posed.has(key);
		const [from, goal] = [a?.at(0), b?.at(0)];
		stage.add(bone, channel, (t) => {
			const [p, q] = [a?.at(t), b?.at(t - length)];
			const [w, v] = [start ? 1 - share(t, out) : 0, end ? share(t, into) : 0];
			return [0, 1, 2].map((k) => {
				/** What the neighbour does beyond the pose in which it is met. */
				const goes = w * ((p?.[k] ?? rest) - (from?.[k] ?? rest)) + v * ((q?.[k] ?? rest) - (goal?.[k] ?? rest));
				if (alone) return rest + goes;
				if (start && end) return (p?.[k] ?? rest) + ((q?.[k] ?? rest) - (p?.[k] ?? rest)) * share(t, across);
				return ((start ? from : goal)?.[k] ?? rest) + goes;
			}) as Vec3;
		});
	}
}
const share = (t: number, { from, to }: Window) => ease((t - from) / Math.max(1e-6, to - from));

/** Where a foot is in a clip: its offset from its place at rest, and how it is turned. */
function footIn(rig: Rig, leg: Leg, live: Live | undefined, t: number): { at: Vec3; tilt: Vec3 } {
	if (!live) return { at: [0, 0, 0], tilt: [0, 0, 0] };
	const pose = live.pose(t), tilt: Vec3 = leg.ankle ? anglesOf(multiply(turnOnly(rig.world(leg.ankle, pose)), invert(turnOnly(rig.world(leg.ankle)))), rig.order) : [0, 0, 0];
	const [corners, home] = [soleAt(rig, leg, pose), soleAt(rig, leg)];
	// The same point that plant() sends somewhere: the middle of a stiff sole, the edge that a foot with an ankle rolls over. Its height is that of the lowest corner.
	const edge = home.map(([, , z]) => z), most = tilt[0] < 0 ? Math.min(...edge) : Math.max(...edge), rim = home.flatMap(([, , z], i) => (Math.abs(z - most) < 0.01 ? [subtract(corners[i], home[i])] : []));
	const at = leg.ankle ? rim.reduce((sum, v) => sum.map((x, k) => x + v[k] / rim.length) as Vec3, [0, 0, 0] as Vec3) : subtract(apply(rig.world(leg.foot[0].parent, pose), leg.sole), leg.ground);
	return { at: [at[0], Math.min(...corners.map((p) => p[1])) - leg.floor, at[2]], tilt };
}
/** Where a foot that the clip sends somewhere starts and ends because of the neighbours, and what they do beyond that while they fade. */
export function meets(rig: Rig, leg: Leg, { start, end, first, last }: Join, length: number): { from?: Vec3; goal?: Vec3; at: Curve; tilt: Curve } {
	const [from, goal] = [start && footIn(rig, leg, start, 0), end && footIn(rig, leg, end, 0)];
	const both = (t: number, part: 'at' | 'tilt', less: boolean) => {
		const [w, v] = [start ? 1 - share(t, first) : 0, end ? share(t, last) : 0];
		const [p, q] = [w ? footIn(rig, leg, start, t)[part] : null, v ? footIn(rig, leg, end, t - length)[part] : null];
		return [0, 1, 2].map((k) => (p ? w * (p[k] - (less ? from![part][k] : 0)) : 0) + (q ? v * (q[k] - (less ? goal![part][k] : 0)) : 0)) as Vec3;
	};
	return { from: from?.at, goal: goal?.at, at: (t) => both(t, 'at', true), tilt: leg.ankle ? (t) => both(t, 'tilt', false) : () => [0, 0, 0] };
}
/** The foot on `lead`'s side goes with it, on four legs the one across. */
export const goesFirst = (leg: Leg, lead: Leg) => (leg.ground[0] > 0 === lead.ground[0] > 0) === (Math.abs(leg.ground[2] - lead.ground[2]) < 3);

/** Feet step over from one stance to the other, one side after the other, instead of sliding. Returns a way to do it again. */
export function stepOver(stage: Stage, legs: Leg[], { start, end, first, last }: Join): () => void {
	const { rig, length } = stage;
	const whole = !!start && !!end && last.from <= 0 && first.to >= length;
	const ways = legs.map((leg) => {
		const [a, b] = [footIn(rig, leg, start, 0).at, footIn(rig, leg, end, 0).at];
		return { leg, far: Math.hypot(a[0] - b[0], a[2] - b[2]) };
	}).sort((a, b) => b.far - a.far);
	const plan = (lead: Leg | undefined) => ways.map(({ leg, far }) => {
		const early = !!lead && goesFirst(leg, lead);
		const window: Window = !whole ? (end && !start ? last : first) : early ? { from: 0, to: length * 0.55 } : { from: length * 0.45, to: length };
		const x = (t: number) => Math.min(1, Math.max(0, (t - window.from) / (window.to - window.from)));
		const w = (t: number) => (start && end && !whole ? share(t, last) : ease((x(t) - 0.04) / 0.9));
		const mix = (t: number, part: 'at' | 'tilt') => {
			const [p, q] = [footIn(rig, leg, start, t)[part], footIn(rig, leg, end, t - length)[part]];
			return p.map((v, k) => v + (q[k] - v) * w(t)) as Vec3;
		};
		const path = (t: number): Vec3 => {
			const v = mix(t, 'at');
			return [v[0], Math.max(0, v[1]) + (far > 0.4 ? Math.min(2.5, 0.4 * far) * rise(x(t)) : 0), v[2]];
		};
		return { path, again: () => plant(stage, leg, path, (t) => mix(t, 'tilt')) };
	});
	/** How long and how high nothing carries the body. */
	const floats = (steps: ReturnType<typeof plan>) => Array.from({ length }, (_, t) => Math.min(...steps.map(({ path }) => path(t + 0.5)[1]))).reduce((sum, y) => sum + Math.max(0, y), 0);
	// Either side may go first. A foot of a walk is in the air on its own time, so take the order that keeps one on the floor.
	const [a, b] = [plan(ways[0]?.leg), plan(ways.find(({ leg }) => !goesFirst(leg, ways[0].leg))?.leg)];
	const steps = whole && ways.length > 1 && floats(b) < floats(a) - 0.05 ? b : a;
	const replant = () => steps.forEach(({ again }) => again());
	replant();
	return replant;
}
