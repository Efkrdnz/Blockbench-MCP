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

const half = (f: (x: number) => number) => (x: number) => (x < 0.5 ? f(x * 2) / 2 : 1 - f((1 - x) * 2) / 2);
const out = (f: (x: number) => number) => (x: number) => 1 - f(1 - x);
const FAMILIES: Record<string, (x: number) => number> = {
	sine: (x) => 1 - Math.cos((x * Math.PI) / 2), quad: (x) => x * x, cubic: (x) => x ** 3, quart: (x) => x ** 4, quint: (x) => x ** 5,
	expo: (x) => 2 ** (10 * (x - 1)), circ: (x) => 1 - Math.sqrt(1 - x * x), back: (x) => x * x * (2.70158 * x - 1.70158),
};
function geckoEasing(name = 'linear'): (x: number) => number {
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

/** GeckoLib 4 (branches 1.20.1 and 1.21.1): seconds as keys, the easing of a key shapes the way INTO it, pre and post are two keys 0.001 s apart. */
export function geckoPlayer(file: any, name: string): Player {
	const clip = file.animations[name];
	const read = (channel: any): { t: number; v: Vec3; easing?: string }[] => {
		if (channel === undefined) return [];
		if (typeof channel !== 'object') return [{ t: 0, v: [channel, channel, channel] }];
		if (Array.isArray(channel) || channel.vector) return [{ t: 0, v: channel.vector ?? channel }];
		const keys: { t: number; v: Vec3; easing?: string }[] = [];
		const vector = (k: any): Vec3 => (Array.isArray(k) ? k : (k.vector ?? k.pre ?? k.post)) as Vec3;
		for (const [time, key] of Object.entries<any>(channel)) {
			const t = Number(time);
			if (Array.isArray(key) || key.vector) keys.push({ t, v: vector(key), easing: key.easing });
			else {
				if (key.pre) keys.push({ t: t === 0 ? 0 : t - 0.001, v: vector(key.pre) });
				if (key.post) keys.push({ t, v: vector(key.post), easing: key.lerp_mode });
			}
		}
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
			if (next === 0) return flip(channel, keys[0].v);
			if (next < 0) return flip(channel, keys[keys.length - 1].v);
			const [a, b] = [keys[next - 1], keys[next]];
			const x = geckoEasing(b.easing)((seconds - a.t) / (b.t - a.t));
			return flip(channel, a.v.map((v, i) => v + (b.v[i] - v) * x) as Vec3);
		},
	};
}

/** Vanilla KeyframeAnimations: straight lines or Catmull-Rom, decided by the key that is being approached, no wrapping at the loop point. */
export function vanillaPlayer(java: string, name: string): Player {
	const body = new RegExp(`AnimationDefinition ${name} = AnimationDefinition\\.Builder\\.withLength\\(([\\d.]+)F?\\)(\\.looping\\(\\))?([\\s\\S]*?)\\.build\\(\\);`).exec(java);
	if (!body) throw new Error(`${name} is not a constant in:\n${java.slice(0, 400)}`);
	const tracks = new Map<string, { t: number; v: Vec3; spline: boolean }[]>();
	for (const [, bone, channel, keys] of body[3].matchAll(/\.addAnimation\("([^"]+)", new AnimationChannel\(AnimationChannel\.Targets\.(\w+),([\s\S]*?)\n\t*\)\)/g)) {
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
			const value = p1.map((v, k) => keys[j].spline ? 0.5 * (2 * v + (p2[k] - p0[k]) * x + (2 * p0[k] - 5 * v + 4 * p2[k] - p3[k]) * x * x + (3 * v - p0[k] - 3 * p2[k] + p3[k]) * x ** 3) : v + (p2[k] - v) * x) as Vec3;
			return flip(channel, value);
		},
	};
}
