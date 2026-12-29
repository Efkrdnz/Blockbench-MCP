import { ToolError, type Animation, type Channel, type KeyValue, type Vec3 } from '@bbmcp/contract';
import { spline, type GameKey, type GameTrack, type Player } from './curves.ts';
import type { MinecraftVersion } from './mod.ts';
import { flipLine, lineIn } from './spline.ts';

export interface GeoAnimationJson {
	format_version: string;
	animations: Record<string, GeoClip>;
}
interface GeoClip {
	loop?: boolean | string;
	animation_length?: number;
	bones?: Record<string, Partial<Record<Channel, Record<string, KeyJson>>>>;
	sound_effects?: unknown;
	particle_effects?: unknown;
	timeline?: unknown;
}
type KeyJson = { vector: [KeyValue, KeyValue, KeyValue]; easing?: string; easingArgs?: number[] } | { post: [KeyValue, KeyValue, KeyValue]; lerp_mode: 'catmullrom' };

/** Files count x (and y for rotations) the other way round. */
const SIGNS: Record<Channel, Vec3> = { rotation: [-1, -1, 1], position: [-1, 1, 1], scale: [1, 1, 1] };
const signed = (value: KeyValue, sign: number): KeyValue => {
	if (sign === 1) return value;
	if (typeof value === 'number') return value === 0 ? 0 : -value;
	return flipLine(value) ?? `-(${value})`;
};
const round = (value: KeyValue): KeyValue => (typeof value === 'number' ? Math.round(value * 1e4) / 1e4 || 0 : value);
/** Always with a point: JavaScript would sort a key called "2" before "0.5", and GeckoLib reads keys in file order. */
export function seconds(ticks: number): string {
	const text = String(Math.round(ticks * 500) / 1e4);
	return text.includes('.') ? text : `${text}.0`;
}

/** Sound, particle and script keys come from Blockbench's own export, where they have all their details. */
export type Effects = Pick<GeoClip, 'sound_effects' | 'particle_effects' | 'timeline'>;

export function writeGeoAnimations(clips: { animation: Animation; tracks: GameTrack[]; effects?: Effects }[]): GeoAnimationJson {
	const animations: GeoAnimationJson['animations'] = {};
	for (const { animation, tracks, effects } of clips) {
		const clip: GeoClip = {};
		if (animation.loop !== 'once') clip.loop = animation.loop === 'loop' ? true : 'hold_on_last_frame';
		clip.animation_length = Number(seconds(animation.length));
		const bones: NonNullable<GeoClip['bones']> = {};
		for (const { bone, channel, keys } of tracks) {
			const out: Record<string, KeyJson> = {};
			for (const key of keys) out[seconds(key.t)] = keyJson(key, channel);
			(bones[bone] ??= {})[channel] = out;
		}
		if (tracks.length) clip.bones = bones;
		animations[animation.name] = { ...clip, ...effects };
	}
	return { format_version: '1.8.0', animations };
}
function keyJson(key: GameKey, channel: Channel): KeyJson {
	const vector = key.v.map((v, i) => round(signed(v, SIGNS[channel][i]))) as [KeyValue, KeyValue, KeyValue];
	if (key.into === 'catmullrom') return { post: vector, lerp_mode: 'catmullrom' };
	const out: KeyJson = { vector };
	if (key.easing) out.easing = key.easing;
	if (key.easingArgs) out.easingArgs = key.easingArgs;
	return out;
}

const refuse = (what: string) => new ToolError('TARGET_LIMIT', `GeckoLib would not load the exported animations: ${what}.`);

/** Plays the file as GeckoLib 4 does. The two game versions treat catmullrom differently. */
export function playGeoAnimations(file: GeoAnimationJson, version: MinecraftVersion): Player {
	/** Value at a tick: a number, or one of our own lines. */
	type At = (tick: number) => Vec3;
	interface Frame {
		length: number;
		from: At;
		to: At;
		easing: string;
		args?: number[];
	}
	const stacks = new Map<string, Frame[]>();
	for (const [name, clip] of Object.entries(file.animations)) {
		for (const [bone, channels] of Object.entries(clip.bones ?? {})) {
			for (const [channel, keys] of Object.entries(channels) as [Channel, Record<string, KeyJson>][]) {
				let last: { t: number; v: At } | undefined;
				const frames: Frame[] = [];
				for (const [stamp, key] of Object.entries(keys)) {
					const t = Number(stamp) * 20;
					if (!Number.isFinite(t)) throw refuse(`${name} ${bone} has a key at "${stamp}"`);
					if (last && t <= last.t) throw refuse(`${name} ${bone} ${channel} has keys out of order at ${stamp}`);
					const curved = 'lerp_mode' in key;
					const lines = (curved ? key.post : key.vector).map(lineIn), v: At = (tick) => lines.map((line, i) => (line ? line.at(tick) * SIGNS[channel][i] : NaN)) as Vec3;
					frames.push({ length: t - (last?.t ?? 0), from: last?.v ?? v, to: v, easing: (curved ? key.lerp_mode : (key.easing ?? 'linear')).toLowerCase(), args: curved ? undefined : key.easingArgs });
					last = { t, v };
				}
				stacks.set(`${name}\n${bone}\n${channel}`, frames);
			}
		}
	}
	return (animation, bone, channel, tick) => {
		const frames = stacks.get(`${animation}\n${bone}\n${channel}`);
		if (!frames?.length) return null;
		let end = 0;
		let index = frames.findIndex((frame) => (end += frame.length) > tick);
		if (index < 0) return frames.at(-1)!.to(tick);
		const frame = frames[index];
		const part = (tick - (end - frame.length)) / frame.length;
		const [starts, ends] = [frame.from(tick), frame.to(tick)];
		return [0, 1, 2].map((axis) => {
			const [from, to] = [starts[axis], ends[axis]];
			if (frame.easing === 'catmullrom') {
				// 1.20.1 takes the start of the segment itself as its left neighbour.
				const left = version === '1.20.1' ? from : index < 2 ? from : frames[index - 2].to(tick)[axis];
				const right = index + 1 < frames.length ? frames[index + 1].to(tick)[axis] : to;
				return spline(part, left, from, to, right);
			}
			return from + (to - from) * ease(frame.easing, part, frame.args?.[0]);
		}) as Vec3;
	};
}

/** GeckoLib's easing functions. Unknown names play as linear, which is what the game does too. */
export function ease(name: string, t: number, arg?: number): number {
	if (name === 'step') {
		const steps = Math.max(2, Math.trunc(arg ?? 2));
		return Math.min(Math.floor(t * steps), steps - 1) / steps;
	}
	const match = /^ease(inout|in|out)(\w+)$/.exec(name);
	const curve = match && CURVES[match[2]];
	if (!match || !curve) return t;
	const f = (x: number) => curve(x, arg);
	switch (match[1]) {
		case 'in':
			return f(t);
		case 'out':
			return 1 - f(1 - t);
		default:
			return t < 0.5 ? f(t * 2) / 2 : 1 - f((1 - t) * 2) / 2;
	}
}
const power = (n: number) => (t: number) => t ** n;
const CURVES: Record<string, (t: number, arg?: number) => number> = {
	sine: (t) => 1 - Math.cos((t * Math.PI) / 2),
	quad: power(2),
	cubic: power(3),
	quart: power(4),
	quint: power(5),
	expo: (t) => 2 ** (10 * (t - 1)),
	circ: (t) => 1 - Math.sqrt(1 - t * t),
	back: (t, n = 1) => t * t * ((n * 1.70158 + 1) * t - n * 1.70158),
	elastic: (t, n = 1) => 1 - Math.cos((t * Math.PI) / 2) ** 3 * Math.cos(t * n * Math.PI),
	bounce: (t, n = 0.5) =>
		Math.min(
			(121 / 16) * t * t,
			(121 / 4) * n * (t - 6 / 11) ** 2 + 1 - n,
			121 * n * n * (t - 9 / 11) ** 2 + 1 - n * n,
			484 * n ** 3 * (t - 10.5 / 11) ** 2 + 1 - n ** 3,
		),
};
