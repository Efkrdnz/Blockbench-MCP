import { apart, chroma, groups, type Lab } from './picture.ts';

/**
 * Sampled pixels are a small photo, not a drawing. A finish turns what the picture says about light and dark into the
 * few clear shapes that somebody would draw who has only these pixels.
 */
export const FINISHES = {
	blade: 'bright cutting edge, a darker heart, light growing towards the tip, with the patches of the picture between them. Blades, glass, crystal',
	soft: 'large patches of light that follow the picture. Skin, cloth, wood',
	planes: 'plates and facets from the picture, each with a light upper edge and a dark lower one. Armour, guards, rock, machines',
	horn: 'dark root, light tip and one light ridge. Claws, horns, fangs, spikes',
	plates: 'overlapping armour plates across the part, one above the other, each with a lit rim. Armoured arms, tails, guards, segmented bodies',
	scales: 'overlapping scales down the part, pointed. Dragon grips, tails',
	wrap: 'slanted bands. Leather or cord around a grip',
	round: 'light along one side, dark at both rims. Poles, bones, plain grips',
	picture: 'the pixels as they are in the picture, only without specks',
} as const;
export type Finish = keyof typeof FINISHES;

/** One part at the resolution of its texture. */
export interface Surface {
	w: number;
	h: number;
	on: Uint8Array;
	/** 0 dark to 1 light, from the picture. */
	light: Float32Array;
	/** Texture pixels per model pixel. */
	fine: number;
	/** 0 at the root to 1 at the tip. For `horn` and `plates`. */
	along?: Float32Array;
	/** How long the way from root to tip is, in pixels. Only for parts that were cut into pieces along their curve. */
	reach?: number;
	/** Model pixels to the nearest free side. For `blade`. */
	inside?: Float32Array;
	/** -1 to 1 from one side to the other. */
	across?: Float32Array;
	/** 1 or -1: which side of `across` is lit. */
	lit?: number;
}

/** Shade of every pixel, 0 is the darkest. */
export function finish(kind: Exclude<Finish, 'picture'>, surface: Surface, steps: number): Uint8Array {
	const { w, h, on, fine } = surface, top = steps - 1;
	const step = (v: number) => Math.max(0, Math.min(top, Math.round(v * top)));
	if (kind === 'soft' || kind === 'planes') {
		const calm = clusters(surface, Uint8Array.from(painterly(surface, 1), step), fine > 1 ? 14 : kind === 'planes' ? 3 : 2);
		return kind === 'soft' ? calm : lines(surface, edges(surface, calm, top), top);
	}
	if (kind === 'blade') {
		const { inside = new Float32Array(w * h).fill(9), along } = surface, calm = painterly(surface, 2), deepest = Math.max(...inside.filter((_, k) => on[k]));
		// A small blade has no room for a heart.
		const [rim, slope] = deepest < 3 ? [1, 1.6] : [1, deepest < 6 ? 2 : 3];
		const shades = Uint8Array.from(on, (v, k) => {
			if (!v) return 0;
			// The edge is ours, the heart is that of the picture: dark on a demon blade, bright on polished steel.
			const d = inside[k], heart = calm[k] * 0.85 + (along ? along[k] ** 2 * 0.2 : 0);
			return step(d <= rim ? 0.75 + calm[k] * 0.25 : d <= slope ? 0.35 + heart * 0.5 : heart);
		});
		return clusters(surface, shades, fine > 1 ? 8 : 4);
	}
	const across = surface.across ?? acrossOf(surface), out = new Uint8Array(w * h), tall = isTall(surface);
	const lit = surface.lit ?? litSide(surface, across);
	if (kind === 'horn') {
		const { along = new Float32Array(w * h).fill(0.6), light } = surface, bins = Array.from({ length: 6 }, () => [0, 0]);
		on.forEach((v, k) => {
			if (!v) return;
			const bin = bins[Math.min(5, Math.floor(along[k] * 6))];
			[bin[0], bin[1]] = [bin[0] + light[k], bin[1] + 1];
		});
		on.forEach((v, k) => {
			if (!v) return;
			const t = along[k], [sum, n] = bins[Math.min(5, Math.floor(t * 6))], usual = t < 0.16 ? 0.08 : t < 0.34 ? 0.34 : t < 0.68 ? 0.64 : 0.84, u = across[k] * lit;
			out[k] = step(usual * 0.65 + (sum / n) * 0.35 + (u > 0.1 ? 0.26 : u < -0.4 ? -0.26 : 0));
		});
		return out;
	}
	// Along the part, counted from its upper or left end, and its usual width.
	const wide = usualWidth(surface, tall), long = (k: number) => (tall ? Math.floor(k / w) : k % w), off = (k: number) => across[k] * (wide / 2);
	const period = Math.max(3, Math.round(wide * (kind === 'scales' ? 0.62 : 0.55)));
	const start = Math.min(...[...on.keys()].filter((k) => on[k]).map(long));
	if (kind === 'plates') {
		const { along, reach, light } = surface, calm = painterly(surface, 2);
		const gap = Math.max(4 * fine, Math.min(7 * fine, Math.round(wide * 0.6)));
		on.forEach((v, k) => {
			if (!v) return;
			// Each plate hangs lower in its middle, and its lower rim catches the light before the shadow on the next one.
			const way = along && reach ? along[k] * reach : long(k) - start, at = (((Math.round(way + Math.min(Math.abs(off(k)), gap) * 0.5) % gap) + gap) % gap) / fine, room = gap / fine;
			const mark = at < 1 ? -0.42 : at < 2 ? -0.12 : at >= room - 1 ? 0.3 : 0, u = across[k] * lit;
			out[k] = step(calm[k] * 0.45 + light[k] * 0.05 + 0.2 + mark + (u > 0.1 ? 0.08 : u < -0.6 ? -0.12 : 0));
		});
		return clusters(surface, out, fine > 1 ? 4 : 2);
	}
	on.forEach((v, k) => {
		if (!v) return;
		const u = across[k] * lit, body = u < -0.55 ? 0.3 : u > 0.75 ? 0.45 : u > 0.05 ? 0.68 : 0.52;
		if (kind === 'round') return void (out[k] = step(body));
		const lean = kind === 'scales' ? Math.abs(off(k)) : off(k) * 0.6, at = (((long(k) - start + Math.round(lean)) % period) + period) % period;
		// The gap, the shadow the piece above throws, the piece, and its lit rim just before the next gap.
		const mark = at === period - 1 ? -0.5 : at === 0 && period > 4 ? -0.2 : at === period - 2 ? 0.2 : 0;
		out[k] = step(body + mark);
	});
	return out;
}

export const isTall = ({ w, h, on }: Pick<Surface, 'w' | 'h' | 'on'>): boolean => {
	let [x1, y1, x2, y2] = [w, h, 0, 0];
	on.forEach((v, k) => v && ([x1, y1, x2, y2] = [Math.min(x1, k % w), Math.min(y1, Math.floor(k / w)), Math.max(x2, k % w), Math.max(y2, Math.floor(k / w))]));
	return y2 - y1 >= x2 - x1;
};
/** Place of every pixel within its run across the part, -1 to 1. */
export function acrossOf(shape: Pick<Surface, 'w' | 'h' | 'on'>): Float32Array {
	const { w, h, on } = shape, out = new Float32Array(w * h), tall = isTall(shape), [long, wide] = tall ? [h, w] : [w, h], at = (i: number, j: number) => (tall ? i * w + j : j * w + i);
	for (let i = 0; i < long; i++) for (let j = 0, from = -1; j <= wide; j++) {
		const v = j < wide && on[at(i, j)];
		if (v && from < 0) from = j;
		if (v || from < 0) continue;
		for (let n = from; n < j; n++) out[at(i, n)] = ((n + 0.5 - from) / (j - from)) * 2 - 1;
		from = -1;
	}
	return out;
}
export function litSide({ on, light }: Pick<Surface, 'on' | 'light'>, across: Float32Array): number {
	const sum = [0, 0], n = [0, 0];
	on.forEach((v, k) => {
		if (!v || Math.abs(across[k]) < 0.15) return;
		const side = Number(across[k] > 0);
		sum[side] += light[k];
		n[side]++;
	});
	// Light comes from the upper left where the picture does not say.
	return sum[1] / (n[1] || 1) > sum[0] / (n[0] || 1) + 0.02 ? 1 : -1;
}
function usualWidth({ w, h, on }: Surface, tall: boolean): number {
	const runs: number[] = [];
	for (let i = 0; i < (tall ? h : w); i++) {
		let n = 0;
		for (let j = 0; j < (tall ? w : h); j++) n += on[tall ? i * w + j : j * w + i];
		if (n) runs.push(n);
	}
	return runs.sort((a, b) => a - b)[runs.length >> 1] ?? 1;
}

/** Kuwahara's filter: every pixel takes the mean of the calmest square beside it. Noise goes, edges stay, patches follow the forms. */
function painterly({ w, h, on, light, fine }: Surface, rounds: number): Float32Array {
	let now = Float32Array.from(light);
	const r = fine > 1 ? 2 : 1;
	for (let round = 0; round < rounds; round++) {
		const next = new Float32Array(w * h);
		on.forEach((v, k) => {
			if (!v) return;
			const x = k % w, y = (k - x) / w;
			let best = Infinity;
			for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
				let [n, sum, square] = [0, 0, 0];
				for (let i = 0; i <= r; i++) for (let j = 0; j <= r; j++) {
					const [px, py] = [x + i * sx, y + j * sy];
					if (px < 0 || py < 0 || px >= w || py >= h || !on[py * w + px]) continue;
					const value = now[py * w + px];
					[n, sum, square] = [n + 1, sum + value, square + value * value];
				}
				// A corner with few pixels is calm for no reason.
				const spread = square / n - (sum / n) ** 2 + 0.02 / n;
				if (spread < best) [best, next[k]] = [spread, sum / n];
			}
		});
		now = next;
	}
	return now;
}

/** Patches below `least` pixels go to the neighbour that is closest in shade. */
export function clusters({ w, h, on }: Pick<Surface, 'w' | 'h' | 'on'>, shades: Uint8Array, least: number): Uint8Array {
	const out = shades.slice(), next = (k: number) => [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w].filter((n) => n >= 0 && n < w * h && on[n]);
	for (let size = 1; size < least; size++) {
		const seen = new Uint8Array(w * h);
		for (let k = 0; k < w * h; k++) {
			if (!on[k] || seen[k]) continue;
			const cells = [k], rim = new Map<number, number>();
			seen[k] = 1;
			for (const at of cells) for (const n of next(at)) {
				if (out[n] !== out[k]) rim.set(out[n], (rim.get(out[n]) ?? 0) + 1);
				else if (!seen[n]) (seen[n] = 1), cells.push(n);
			}
			if (cells.length > size || !rim.size) continue;
			const [to] = [...rim].sort((a, b) => Math.abs(a[0] - out[k]) - Math.abs(b[0] - out[k]) || b[1] - a[1])[0];
			for (const c of cells) out[c] = to;
		}
	}
	return out;
}

/** Each patch gets thickness: light where it rises above a darker one, dark where it ends below. Only runs, no single dots. */
function edges({ w, h, on, fine }: Surface, shades: Uint8Array, top: number): Uint8Array {
	const out = shades.slice(), mark = new Int8Array(w * h);
	on.forEach((v, k) => {
		if (!v) return;
		const up = k - w >= 0 && on[k - w] ? shades[k - w] : -1, down = k + w < w * h && on[k + w] ? shades[k + w] : -1;
		if (up >= 0 && up < shades[k]) mark[k] = 1;
		else if (down < 0 || down > shades[k]) mark[k] = -1;
	});
	const least = fine > 1 ? 3 : 2;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; ) {
		const sign = mark[y * w + x];
		let end = x + 1;
		while (end < w && mark[y * w + end] === sign) end++;
		if (sign && end - x >= least) for (let i = x; i < end; i++) out[y * w + i] = Math.max(0, Math.min(top, out[y * w + i] + sign));
		x = end;
	}
	return out;
}

/** Seams and ridges: thin lines the picture has between or along its plates. They are what makes armour read as armour, and the first thing smoothing takes. */
function lines(surface: Surface, shades: Uint8Array, top: number): Uint8Array {
	const { w, h, on, light, fine } = surface, out = shades.slice(), far = fine > 1 ? 2 : 1;
	for (const sign of [-1, 1]) {
		const found = Uint8Array.from({ length: w * h }, (_, k) => {
			if (!on[k]) return 0;
			const x = k % w, y = (k - x) / w;
			return Number([[1, 0], [0, 1], [1, 1], [1, -1]].some(([dx, dy]) => [1, -1].every((side) => {
				const [px, py] = [x + dx * far * side, y + dy * far * side], n = py * w + px;
				return px >= 0 && py >= 0 && px < w && py < h && on[n] && (light[k] - light[n]) * sign > 0.2;
			})));
		});
		for (const list of groups(w, h, (k) => found[k] === 1)) if (list.length >= (fine > 1 ? 9 : 4)) for (const k of list) out[k] = sign < 0 ? Math.max(0, shades[k] - 2) : Math.min(top, shades[k] + 1);
	}
	return out;
}

/** Pixels that are plainly made of something else than the part around them: a bone tip or a glowing crack in black armour. */
export function accents({ w, h, on, fine }: Pick<Surface, 'w' | 'h' | 'on' | 'fine'>, colors: readonly (Lab | null)[], own: readonly Lab[], others: readonly (readonly Lab[])[]): Int16Array {
	const off = (color: Lab, ramp: readonly Lab[]) => Math.min(...ramp.map((shade) => apart(color, shade)));
	const hue = ([, a, b]: Lab) => Math.atan2(b, a), turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
	const dull = Math.max(...own.map(chroma)), strong = others.map((ramp) => ramp.reduce((best, shade) => (chroma(shade) > chroma(best) ? shade : best)));
	const out = Int16Array.from(colors, (color, k) => {
		if (!color || !on[k]) return -1;
		const mine = off(color, own);
		let best = -1, least = Math.min(mine * 0.55, mine - 0.035);
		others.forEach((ramp, i) => {
			// A glow over dark metal is never as pure as the blade it comes from, but it has its hue.
			const tinted = chroma(strong[i]) > 0.09 && chroma(color) > dull + 0.022 && chroma(color) > 0.055 && turn(hue(color), hue(strong[i])) < 0.5, d = off(color, ramp) * (tinted ? 0.2 : 1);
			if (d < least || (tinted && d < mine)) [best, least] = [i, d];
		});
		return best;
	});
	// Specks are noise, a thin line is not.
	for (const which of new Set(out)) if (which >= 0) for (const list of groups(w, h, (k) => out[k] === which)) if (list.length < (fine > 1 ? 9 : 2)) for (const k of list) out[k] = -1;
	return out;
}
