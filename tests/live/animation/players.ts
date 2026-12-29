import type { Vec3 } from '@bbmcp/contract';

/**
 * Two small players that read exported files the way the games do, written from the rules and not from Blockbench.
 * They are our stand-in for a real game: what they show has to be what Blockbench showed.
 */
export type Channel = 'rotation' | 'position' | 'scale';
export interface Player {
	length: number;
	loop: boolean;
	bones: string[];
	/** Offset from the rest pose in Blockbench's directions, or null when the channel has no keys. */
	at(bone: string, channel: Channel, tick: number): Vec3 | null;
}
const flip = (channel: Channel, [x, y, z]: Vec3): Vec3 => (channel === 'rotation' ? [-x, -y, z] : channel === 'position' ? [-x, y, z] : [x, y, z]);

const spline = (x: number, p0: number, p1: number, p2: number, p3: number) => 0.5 * (2 * p1 + (p2 - p0) * x + (2 * p0 - 5 * p1 + 4 * p2 - p3) * x * x + (3 * p1 - p0 - 3 * p2 + p3) * x ** 3);

const half = (f: (x: number) => number) => (x: number) => (x < 0.5 ? f(x * 2) / 2 : 1 - f((1 - x) * 2) / 2);
const out = (f: (x: number) => number) => (x: number) => 1 - f(1 - x);
const FAMILIES: Record<string, (x: number) => number> = {
	sine: (x) => 1 - Math.cos((x * Math.PI) / 2), quad: (x) => x * x, cubic: (x) => x ** 3, quart: (x) => x ** 4, quint: (x) => x ** 5,
	expo: (x) => 2 ** (10 * (x - 1)), circ: (x) => 1 - Math.sqrt(1 - x * x), back: (x) => x * x * (2.70158 * x - 1.70158),
};
function geckoEasing(name = 'linear', args?: number[]): (x: number) => number {
	// The number of Back scales its 1.70158.
	if (args?.length && /back$/i.test(name)) {
		const s = args[0] * 1.70158, back = (x: number) => x * x * ((s + 1) * x - s);
		return /inout/i.test(name) ? half(back) : /easein/i.test(name) ? back : out(back);
	}
	const lower = name.toLowerCase();
	const match = /^ease(inout|in|out)(\w+)$/.exec(lower);
	const base = match && FAMILIES[match[2]];
	// GeckoLib plays an easing it does not know as linear, silently.
	if (!match || !base) {
		if (lower !== 'linear') throw new Error(`This test does not know the easing ${name}`);
		return (x) => x;
	}
	return match[1] === 'in' ? base : match[1] === 'out' ? out(base) : half(base);
}

type GeckoKey = { t: number; v: (number | string)[]; easing?: string; args?: number[] };
/** The little Molang that the export writes. */
const molang = (value: number | string, seconds: number): number => (typeof value === 'number' ? value : Number(new Function('query', 'math', `return ${value}`)({ anim_time: seconds }, { sin: (deg: number) => Math.sin((deg * Math.PI) / 180) })));
/**
 * GeckoLib 4 (branches 1.20.1 and 1.21.1): seconds as keys, the easing of a key shapes the way INTO it, pre and post are two keys 0.001 s apart.
 * Catmull-Rom takes the key itself for its left neighbour on 1.20.1, the one before it on 1.21.1, and never looks across the loop point.
 */
export function geckoPlayer(file: any, name: string, version: '1.20.1' | '1.21.1' = '1.21.1'): Player {
	const clip = file.animations[name];
	const read = (channel: any): GeckoKey[] => {
		if (channel === undefined) return [];
		if (typeof channel !== 'object') return [{ t: 0, v: [channel, channel, channel] }];
		if (Array.isArray(channel) || channel.vector) return [{ t: 0, v: channel.vector ?? channel }];
		const keys: GeckoKey[] = [];
		const vector = (k: any): GeckoKey['v'] => (Array.isArray(k) ? k : (k.vector ?? k.pre ?? k.post));
		for (const [time, key] of Object.entries<any>(channel)) {
			const t = Number(time);
			if (Array.isArray(key) || key.vector) keys.push({ t, v: vector(key), easing: key.easing, args: key.easingArgs });
			else {
				if (key.pre) keys.push({ t: t === 0 ? 0 : t - 0.001, v: vector(key.pre) });
				if (key.post) keys.push({ t, v: vector(key.post), easing: key.lerp_mode });
			}
		}
		keys.sort((a, b) => a.t - b.t);
		// GeckoLib refuses the whole file: "multiple starting keyframes".
		if (keys.some(({ t }, i) => i > 0 && t === 0)) throw new Error(`${name} has a key at 0 behind another one`);
		return keys;
	};
	return {
		length: Math.round(clip.animation_length * 20 * 1000) / 1000,
		loop: clip.loop === true,
		bones: Object.keys(clip.bones),
		at(bone, channel, tick) {
			const keys = read(clip.bones[bone]?.[channel]);
			if (!keys.length) return null;
			const seconds = tick / 20;
			const next = keys.findIndex((key) => key.t > seconds + 1e-9);
			const value = (key: GeckoKey) => key.v.map((v) => molang(v, seconds)) as Vec3;
			if (next <= 0) return flip(channel, value(next ? keys[keys.length - 1] : keys[0]));
			const [a, b] = [keys[next - 1], keys[next]], x = (seconds - a.t) / (b.t - a.t);
			if (b.easing === 'catmullrom') {
				const [p0, p1, p2, p3] = [version === '1.20.1' ? a : (keys[next - 2] ?? a), a, b, keys[next + 1] ?? b].map(value);
				return flip(channel, p1.map((v, k) => spline(x, p0[k], v, p2[k], p3[k])) as Vec3);
			}
			const share = geckoEasing(b.easing, b.args)(x), [from, to] = [value(a), value(b)];
			return flip(channel, from.map((v, i) => v + (to[i] - v) * share) as Vec3);
		},
	};
}

/** Vanilla KeyframeAnimations: straight lines or Catmull-Rom, decided by the key that is being approached, no wrapping at the loop point. */
export function vanillaPlayer(java: string, name: string): Player {
	const body = new RegExp(`AnimationDefinition ${name} = AnimationDefinition\\.Builder\\.withLength\\(([\\d.]+)F?\\)(\\.looping\\(\\))?([\\s\\S]*?)\\.build\\(\\);`).exec(java);
	if (!body) throw new Error(`${name} is not a constant in:\n${java.slice(0, 400)}`);
	const tracks = new Map<string, { t: number; v: Vec3; spline: boolean }[]>();
	for (const [, bone, channel, keys] of body[3].matchAll(/\.addAnimation\("([^"]+)", new AnimationChannel\(AnimationChannel\.Targets\.(\w+),((?:\s*new Keyframe\([^\n]*\),?)+)\)\)/g)) {
		const list = [...keys.matchAll(/new Keyframe\((-?[\d.]+)F, KeyframeAnimations\.\w+\((-?[\d.]+)F, (-?[\d.]+)F, (-?[\d.]+)F\), AnimationChannel\.Interpolations\.(\w+)\)/g)];
		tracks.set(`${bone} ${channel.toLowerCase()}`, list.map(([, t, x, y, z, mode]) => ({ t: Number(t), v: [Number(x), Number(y), Number(z)], spline: mode === 'CATMULLROM' })));
	}
	return {
		length: Math.round(Number(body[1]) * 20 * 1000) / 1000,
		loop: !!body[2],
		bones: [...new Set([...tracks.keys()].map((key) => key.split(' ')[0]))],
		at(bone, channel, tick) {
			const keys = tracks.get(`${bone} ${channel}`);
			if (!keys?.length) return null;
			const seconds = tick / 20;
			const found = keys.findIndex((key) => seconds <= key.t);
			const i = Math.max(0, (found < 0 ? keys.length : found) - 1), j = Math.min(keys.length - 1, i + 1);
			const x = i === j ? 0 : Math.min(1, Math.max(0, (seconds - keys[i].t) / (keys[j].t - keys[i].t)));
			const [p0, p1, p2, p3] = [keys[Math.max(0, i - 1)], keys[i], keys[j], keys[Math.min(keys.length - 1, j + 1)]].map((key) => key.v);
			const value = p1.map((v, k) => keys[j].spline ? spline(x, p0[k], v, p2[k], p3[k]) : v + (p2[k] - v) * x) as Vec3;
			return flip(channel, value);
		},
	};
}
