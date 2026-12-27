import { colour, distance, hueTurn, type Colour } from './colour.ts';
import type { FaceFacts, Used } from './facts.ts';

/** Two pixels closer than this are one shade to the eye. */
export const SAME = 0.02;
/** A pixel this far from all its neighbours is a speck. */
export const SPECK = 0.07;

/** Colour of a visible cell, or null. */
export function at(face: FaceFacts, x: number, y: number): Colour | null {
	const { grid } = face;
	if (!grid || x < 0 || y < 0 || x >= grid.w || y >= grid.h) return null;
	const i = y * grid.w + x;
	return grid.seen[i] && grid.rgb[i] >= 0 ? colour(grid.rgb[i]) : null;
}
export function cells(face: FaceFacts): { x: number; y: number; c: Colour }[] {
	const out: { x: number; y: number; c: Colour }[] = [];
	const { w, h } = face.grid!;
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const c = at(face, x, y);
		if (c) out.push({ x, y, c });
	}
	return out;
}
/** Faces that show the same pixels count once. */
export function distinctFaces(faces: readonly FaceFacts[]): FaceFacts[] {
	const seen = new Set<string>();
	return faces.filter((face) => {
		const { grid } = face;
		const corners = [grid!.at[0], grid!.at[grid!.at.length - 1]].sort((a, b) => a - b).join();
		const key = `${face.texture!.ref} ${Math.min(grid!.w, grid!.h)} ${Math.max(grid!.w, grid!.h)} ${corners}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

export interface Pairs {
	count: number;
	/** Neighbours of the same shade. */
	same: number;
	/** Squared lightness steps between neighbours. */
	steps: number;
	/** Squared lightness spread around the face average, summed over cells. */
	spread: number;
	cells: number;
}
export function pairs(face: FaceFacts): Pairs {
	const list = cells(face);
	const mean = list.reduce((sum, { c }) => sum + c.L, 0) / (list.length || 1);
	const out: Pairs = { count: 0, same: 0, steps: 0, spread: 0, cells: list.length };
	for (const { x, y, c } of list) {
		out.spread += (c.L - mean) ** 2;
		for (const other of [at(face, x + 1, y), at(face, x, y + 1)]) {
			if (!other) continue;
			out.count++;
			if (distance(c, other) < SAME) out.same++;
			out.steps += (c.L - other.L) ** 2;
		}
	}
	return out;
}
/**
 * Do neighbouring pixels belong together? 1: large areas, 0: every pixel is independent of the next, which is what a
 * random number generator paints. Pooled over faces so that small faces count little.
 */
export function coherence(faces: readonly FaceFacts[]): { order: number; same: number; contrast: number; cells: number } {
	let steps = 0, count = 0, spread = 0, n = 0, same = 0;
	for (const face of faces) {
		if (Math.min(face.grid!.w, face.grid!.h) < 3) continue;
		const p = pairs(face);
		steps += p.steps;
		count += p.count;
		same += p.same;
		spread += p.spread;
		n += Math.max(0, p.cells - 1);
	}
	const variance = n ? spread / n : 0;
	return { order: variance > 1e-6 && count ? 1 - steps / count / (2 * variance) : 1, same: count ? same / count : 1, contrast: Math.sqrt(variance), cells: n };
}

/** Single pixels that differ clearly from every one of their eight neighbours. */
export function specks(face: FaceFacts): { x: number; y: number }[] {
	const { w, h } = face.grid!;
	const out: { x: number; y: number }[] = [];
	if (w < 4 || h < 4) return out;
	for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
		const c = at(face, x, y);
		if (!c) continue;
		let alone = true;
		for (let dy = -1; dy <= 1 && alone; dy++) for (let dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			const other = at(face, x + dx, y + dy);
			if (!other || distance(c, other) < SPECK) {
				alone = false;
				break;
			}
		}
		if (alone) out.push({ x, y });
	}
	return out;
}

/** Runs of at least `least` pixels that get lighter (or darker) in tiny steps, as an airbrush or a gradient fill does. */
export function gradientCells(face: FaceFacts, least = 6): number {
	const { w, h } = face.grid!;
	const hit = new Set<number>();
	const scan = (length: number, lines: number, get: (i: number, line: number) => [number, number]) => {
		for (let line = 0; line < lines; line++) {
			let run: number[] = [], direction = 0;
			const close = () => {
				if (run.length >= least) run.forEach((i) => hit.add(i));
			};
			for (let i = 0; i < length; i++) {
				const [x, y] = get(i, line);
				const c = at(face, x, y);
				const [px, py] = i ? get(i - 1, line) : [-1, -1];
				const before = i ? at(face, px, py) : null;
				const step = c && before ? Math.max(Math.abs(c.r - before.r), Math.abs(c.g - before.g), Math.abs(c.b - before.b)) : 0;
				const sign = c && before ? Math.sign(c.r + c.g + c.b - before.r - before.g - before.b) : 0;
				if (step > 0 && step <= 14 && sign && (direction === 0 || sign === direction)) {
					direction = sign;
					run.push(y * w + x);
				} else {
					close();
					run = c ? [y * w + x] : [];
					direction = 0;
				}
			}
			close();
		}
	};
	scan(w, h, (i, line) => [i, line]);
	scan(h, w, (i, line) => [line, i]);
	return hit.size;
}
/**
 * Rows (or columns) of one shade each, getting steadily darker: a gradient made of stripes.
 * Returns the longest such series of different shades.
 */
export function stripes(face: FaceFacts): { count: number; across: boolean } {
	const { w, h } = face.grid!;
	let best = { count: 0, across: true };
	const scan = (lines: number, length: number, across: boolean) => {
		if (length < 4) return;
		let count = 0, direction = 0, last: Colour | null = null;
		for (let line = 0; line < lines; line++) {
			let first: Colour | null = null, flat = true;
			for (let i = 0; i < length && flat; i++) {
				const c = across ? at(face, i, line) : at(face, line, i);
				if (!c || (first && distance(first, c) > SAME)) flat = false;
				first ??= c;
			}
			if (!flat || !first) {
				[count, direction, last] = [0, 0, null];
				continue;
			}
			const step: number = last ? first.L - last.L : 0;
			if (!last) count = 1;
			else if (Math.abs(step) > 0.004) {
				if (direction && Math.sign(step) !== direction) count = 1;
				count++;
				direction = Math.sign(step);
			}
			last = first;
			if (count > best.count) best = { count, across };
		}
	};
	scan(h, w, true);
	scan(w, h, false);
	return best;
}

/**
 * Pillow shading: the lightness follows the distance to the edge instead of a light direction.
 * `edge` and `light` are the shares of the variation each explains, 0..1.
 */
export function pillow(face: FaceFacts): { edge: number; light: number; lift: number } | null {
	const { w, h } = face.grid!;
	const list = cells(face);
	if (w < 5 || h < 5 || list.length < w * h * 0.8) return null;
	const L = list.map(({ c }) => c.L);
	const rim = list.map(({ x, y }) => Math.min(x, y, w - 1 - x, h - 1 - y));
	const xs = list.map(({ x }) => x - (w - 1) / 2), ys = list.map(({ y }) => y - (h - 1) / 2);
	const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
	const mL = mean(L);
	const total = L.reduce((s, v) => s + (v - mL) ** 2, 0);
	if (total / L.length < 0.0004) return null;
	const explained = (v: number[]) => {
		const m = mean(v);
		let xy = 0, xx = 0;
		v.forEach((value, i) => {
			xy += (value - m) * (L[i] - mL);
			xx += (value - m) ** 2;
		});
		return { share: xx ? (xy * xy) / xx / total : 0, sign: Math.sign(xy) };
	};
	const edge = explained(rim);
	const outer = L.filter((_v, i) => rim[i] === 0), inner = L.filter((_v, i) => rim[i] >= Math.max(1, Math.floor(Math.min(w, h) / 4)));
	return { edge: edge.sign > 0 ? edge.share : 0, light: explained(xs).share + explained(ys).share, lift: mean(inner) - mean(outer) };
}

/** Share of the pixels whose four neighbours all have the same shade. */
export function calm(face: FaceFacts): number {
	const list = cells(face);
	let quiet = 0;
	for (const { x, y, c } of list) if ([at(face, x + 1, y), at(face, x - 1, y), at(face, x, y + 1), at(face, x, y - 1)].every((o) => !o || distance(c, o) < 0.03)) quiet++;
	return list.length ? quiet / list.length : 1;
}

export interface Ramp {
	/** Dark to light, with pixel counts. */
	shades: { c: Colour; n: number }[];
	pixels: number;
	/** Hue difference between the dark and the light third, in degrees. */
	turn: number;
	/** Lightness range. */
	range: number;
}
/** Groups the colours in use into ramps: families of one hue. Greys have no hue and are left out. */
export function ramps(used: Used): Ramp[] {
	const shades = [...used.colours].map(([rgb, n]) => ({ c: colour(rgb), n })).filter(({ c }) => c.chroma > 0.03);
	shades.sort((a, b) => b.n - a.n);
	const families: { shades: { c: Colour; n: number }[]; hue: number; n: number }[] = [];
	for (const shade of shades) {
		const home = families.filter((f) => Math.abs(hueTurn(f.hue, shade.c.hue)) < 28).sort((a, b) => Math.abs(hueTurn(a.hue, shade.c.hue)) - Math.abs(hueTurn(b.hue, shade.c.hue)))[0];
		if (home) {
			home.hue = (home.hue + hueTurn(home.hue, shade.c.hue) * (shade.n / (home.n + shade.n)) + 360) % 360;
			home.n += shade.n;
			home.shades.push(shade);
		} else families.push({ shades: [shade], hue: shade.c.hue, n: shade.n });
	}
	const out: Ramp[] = [];
	for (const family of families) {
		const list = family.shades.sort((a, b) => a.c.L - b.c.L);
		if (list.length < 3) continue;
		const lo = list[0].c.L, hi = list[list.length - 1].c.L;
		const third = (from: number, to: number) => {
			let a = 0, b = 0;
			for (const { c, n } of list) if (c.L >= from && c.L <= to) {
				a += (c.A / c.chroma) * n;
				b += (c.B / c.chroma) * n;
			}
			return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
		};
		out.push({ shades: list, pixels: family.n, range: hi - lo, turn: hueTurn(third(lo, lo + (hi - lo) / 3), third(hi - (hi - lo) / 3, hi)) });
	}
	return out.sort((a, b) => b.pixels - a.pixels);
}
/** Colours that have an almost equal partner (every channel within 6 steps). */
export function nearTwins(used: Used): number {
	const list = [...used.colours.keys()].map(colour);
	return list.filter((c, i) => list.some((d, j) => j > i && Math.abs(c.r - d.r) <= 6 && Math.abs(c.g - d.g) <= 6 && Math.abs(c.b - d.b) <= 6)).length;
}
