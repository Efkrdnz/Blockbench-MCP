import { depthInside } from './picture.ts';

/** How a part gets its thickness from its outline. */
export const FORMS = ['sharp', 'round', 'square', 'plate', 'flat'] as const;
export type Form = (typeof FORMS)[number];
export type Side = 'left' | 'right' | 'top' | 'bottom';

export interface Shape {
	w: number;
	h: number;
	/** Pixels of the part. */
	on: Uint8Array;
	/** Pixels that some other part of the same thing fills. No edge runs along them. */
	joined: Uint8Array;
}
export interface Body {
	form: Form;
	/** Thickness in the middle, model pixels. */
	depth: number;
	/** sharp: thickness of the edge itself. */
	edge: number;
	/** sharp: pixels from the edge to full thickness. */
	bevel: number;
	/** sharp: which sides are sharp. Default all. */
	sides?: readonly Side[];
	/** The user asked for this very depth: narrow places are thinner only as far as they are narrower than usual. */
	exact?: boolean;
	/** Only its own pixels say how wide it is. What grows from a club does not make it thicker. */
	own?: boolean;
	/** Usual width of the part. */
	wide?: number;
	/** How many different thicknesses at most. */
	steps: number;
}

/** From this height on a wide body lies on its side, like a hammer head. */
const LYING = 6;
/** Half pixels are enough for relief: a layer that stands half a pixel proud on both sides, without making the whole thing thick. */
const half = (v: number) => Math.round(v * 2) / 2;

/** Thickness of every pixel of a part, 0 where it is a drawing without any. */
export function thickness(shape: Shape, body: Body): Float32Array {
	const { w, h, on, joined } = shape, out = new Float32Array(w * h), { form, depth } = body;
	if (form === 'flat' || depth < 1) return out;
	if (form === 'plate') return out.map((_, i) => (on[i] ? depth : 0));
	const both = Uint8Array.from(on, (v, i) => v | joined[i]);
	if (form === 'square') {
		// A post: at every place as deep as it is wide there, up to its rim.
		const xs = [...on.keys()].filter((i) => on[i]).map((i) => i % w), ys = [...on.keys()].filter((i) => on[i]).map((i) => Math.floor(i / w)), reach = (list: number[]) => list.reduce((a, b) => Math.max(a, b), 0) - list.reduce((a, b) => Math.min(a, b), Infinity);
		// A ring or a cap is wider than tall and still belongs to an upright post; only what is a good deal tall itself lies on its side.
		const tall = reach(ys) >= reach(xs) || reach(ys) < LYING, [long, wide] = tall ? [h, w] : [w, h], at = (a: number, b: number) => (tall ? a * w + b : b * w + a);
		for (let a = 0; a < long; a++) {
			let count = 0;
			for (let b = 0; b < wide; b++) count += on[at(a, b)];
			for (let b = 0; b < wide; b++) if (on[at(a, b)]) out[at(a, b)] = Math.max(1, Math.min(depth, count));
		}
		return fewer(out, on, body.steps);
	}
	if (form === 'sharp') {
		const away = distanceTo(shape, both, body.sides), slim = taper(shape, depth);
		for (let i = 0; i < w * h; i++) if (on[i]) out[i] = Math.min(slim(i), body.edge + Math.max(0, half(((away[i] - 1) / body.bevel) * (depth - body.edge))));
	} else {
		// Like a stick or a horn: as thick as it is wide at that place, thinner towards both sides.
		const rows = body.own ? [...on.keys()].filter((i) => on[i]).map((i) => Math.floor(i / w)) : [], disc = rows.length > 0 && rows.reduce((a, b) => Math.max(a, b), 0) - rows.reduce((a, b) => Math.min(a, b), Infinity) < LYING;
		for (let i = 0; i < w * h; i++) {
			if (!on[i]) continue;
			const { wide, off } = disc ? row(w, on, i) : across(w, h, body.own ? on : both, i), full = Math.max(1, half(body.exact ? depth * Math.min(1, (wide / Math.max(1, body.wide ?? 1)) * 1.2) : Math.min(depth, wide)));
			out[i] = Math.max(1, half(full * Math.sqrt(1 - off * off * 0.8)));
		}
	}
	return fewer(out, on, body.steps);
}

/** A long blade gets thinner towards its free end, as a forged one does. Otherwise it looks like a plank from its edge. */
function taper({ w, h, on, joined }: Shape, depth: number): (i: number) => number {
	const xs: number[] = [], ys: number[] = [];
	on.forEach((v, i) => v && (xs.push(i % w), ys.push(Math.floor(i / w))));
	const [x1, x2, y1, y2] = [xs, ys].flatMap((list) => [list.reduce((a, b) => Math.min(a, b), Infinity), list.reduce((a, b) => Math.max(a, b), -Infinity)]);
	const tall = y2 - y1 >= x2 - x1, [from, to] = tall ? [y1, y2] : [x1, x2], long = to - from + 1, along = (i: number) => (tall ? Math.floor(i / w) : i % w);
	// It hangs on the side where the rest of the thing is.
	let weight = 0;
	joined.forEach((v, i) => v && (weight += Math.sign(along(i) - (from + to) / 2)));
	if (depth < 2 || !weight || long < 2 * (tall ? x2 - x1 + 1 : y2 - y1 + 1)) return () => depth;
	return (i) => {
		const t = (weight > 0 ? along(i) - from : to - along(i)) / long;
		return Math.max(1, t < 0.17 ? half(depth / 2) : t < 0.4 ? half(depth * 0.75) : depth);
	};
}

/** Pixels to the nearest sharp side. 1 is the edge itself. */
function distanceTo({ w, h, on }: Shape, both: Uint8Array, sides?: readonly Side[]): Float32Array {
	if (!sides) return depthInside(w, h, both);
	const out = new Float32Array(w * h).fill(Infinity), way: Record<Side, [number, number]> = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
	for (const side of sides) {
		const [dx, dy] = way[side];
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			if (!on[y * w + x]) continue;
			let n = 1;
			while (x + dx * n >= 0 && y + dy * n >= 0 && x + dx * n < w && y + dy * n < h && both[(y + dy * n) * w + x + dx * n]) n++;
			out[y * w + x] = Math.min(out[y * w + x], n);
		}
	}
	return out;
}

/** How wide a shape is at a pixel, measured the shortest way through it, and how far off its middle the pixel lies: 0 in the middle, nearly 1 at the rim. */
function across(w: number, h: number, on: Uint8Array, i: number): { wide: number; off: number } {
	const x = i % w, y = (i - x) / w;
	let best = { wide: Infinity, off: 0 };
	for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
		const reach = (sign: number) => {
			let n = 0;
			for (let px = x + dx * sign, py = y + dy * sign; px >= 0 && py >= 0 && px < w && py < h && on[py * w + px]; px += dx * sign, py += dy * sign) n++;
			return n;
		};
		const [a, b] = [reach(-1), reach(1)], count = a + b + 1, wide = dx && dy ? count * Math.SQRT2 - 0.4 : count;
		if (wide < best.wide) best = { wide, off: Math.abs(a - b) / count };
	}
	return best;
}

/** The same along its row alone. */
function row(w: number, on: Uint8Array, i: number): { wide: number; off: number } {
	const first = i - (i % w), last = first + w - 1;
	let [a, b] = [0, 0];
	while (i - a - 1 >= first && on[i - a - 1]) a++;
	while (i + b + 1 <= last && on[i + b + 1]) b++;
	return { wide: a + b + 1, off: Math.abs(a - b) / (a + b + 1) };
}

/** Keeps the thinnest and the thickest and what lies evenly between them. */
function fewer(depths: Float32Array, on: Uint8Array, steps: number): Float32Array {
	const all = [...new Set(depths.filter((_, i) => on[i]))].sort((a, b) => a - b);
	if (all.length <= steps) return depths;
	const kept = steps < 2 ? [all[all.length - 1]] : Array.from({ length: steps }, (_, k) => all[Math.round((k * (all.length - 1)) / (steps - 1))]);
	return depths.map((d, i) => (on[i] ? kept.reduce((best, k) => (Math.abs(k - d) < Math.abs(best - d) ? k : best)) : 0));
}

export interface Block {
	x: number;
	y: number;
	w: number;
	h: number;
	depth: number;
}
/**
 * Cuts a part into few boxes. Thick places first; what is too small there becomes part of the next thinner step, and what is
 * too small even for the thinnest is left to one flat drawing in the middle. So the outline seen from the front is always
 * exact, however few boxes there are.
 */
export function boxes(w: number, h: number, on: Uint8Array, depths: Float32Array, least: number): { blocks: Block[]; rest: Uint8Array } {
	const blocks: Block[] = [], open = Uint8Array.from(on), levels = [...new Set(depths.filter((d, i) => on[i] && d > 0))].sort((a, b) => b - a);
	for (const level of levels) {
		// Thin parts may be a pixel wide, but a box worth having has some size.
		const free = Uint8Array.from(open, (v, i) => Number(v && depths[i] >= level));
		for (;;) {
			const best = largest(w, h, free);
			if (!best || best.w * best.h < least) break;
			for (let y = best.y; y < best.y + best.h; y++) for (let x = best.x; x < best.x + best.w; x++) free[y * w + x] = open[y * w + x] = 0;
			blocks.push({ ...best, depth: level });
		}
	}
	return { blocks, rest: Uint8Array.from(open, (v, i) => Number(v || (on[i] && depths[i] === 0))) };
}
function largest(w: number, h: number, free: Uint8Array): Omit<Block, 'depth'> | null {
	let best: Omit<Block, 'depth'> | null = null;
	const high = new Int32Array(w);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) high[x] = free[y * w + x] ? high[x] + 1 : 0;
		for (let x = 0; x < w; x++) for (let end = x, low = Infinity; end < w && high[end]; end++) {
			low = Math.min(low, high[end]);
			if (!best || low * (end - x + 1) > best.w * best.h) best = { x, y: y - low + 1, w: end - x + 1, h: low };
		}
	}
	return best;
}
