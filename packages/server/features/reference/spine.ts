import type { Spot } from './cutout.ts';

/** The middle line of something long and bent, with its width along the way. Picture pixels. */
export interface Spine {
	points: Spot[];
	widths: number[];
	length: number;
	/** Share of the pixels that hang together with the root. */
	reached: number;
}

/**
 * Walks through a claw from its root to its tip. Every step takes all pixels that are equally far from the root: their middle
 * is a point of the line, their number the width there.
 */
export function spine(pixels: readonly number[], w: number, roots: readonly number[]): Spine | null {
	const own = new Set(pixels), start = roots.filter((i) => own.has(i));
	if (own.size < 20 || !start.length) return null;
	const far = new Map<number, number>(start.map((i) => [i, 0]));
	// Straight steps count 1, slanted ones 1.41, so that the rings are round.
	const rings: number[][] = [[...start]];
	const reach = (i: number, d: number) => {
		if (!own.has(i) || (far.get(i) ?? Infinity) <= d + 1e-6) return;
		far.set(i, d);
		(rings[Math.floor(d * 2)] ??= []).push(i);
	};
	for (let ring = 0; ring < rings.length; ring++) for (const i of rings[ring] ?? []) {
		const d = far.get(i)!;
		if (Math.floor(d * 2) !== ring) continue;
		for (const [step, cost] of [[1, 1], [-1, 1], [w, 1], [-w, 1], [w + 1, Math.SQRT2], [w - 1, Math.SQRT2], [-w + 1, Math.SQRT2], [-w - 1, Math.SQRT2]] as const) {
			if (Math.abs(((i + step) % w) - (i % w)) <= 1) reach(i + step, d + cost);
		}
	}
	const length = Math.max(...far.values()), band = Math.max(1.5, length / 40), sets: number[][] = [];
	for (const [i, d] of far) (sets[Math.floor(d / band)] ??= []).push(i);
	const points: Spot[] = [], widths: number[] = [];
	for (const set of sets) {
		if (!set?.length) continue;
		points.push([set.reduce((s, i) => s + (i % w), 0) / set.length + 0.5, set.reduce((s, i) => s + Math.floor(i / w), 0) / set.length + 0.5]);
		widths.push(set.length / band);
	}
	return points.length > 3 ? { points, widths, length, reached: far.size / own.size } : null;
}

/** Without a neighbour to grow from: the wider one of the two ends. */
export function widerEnd(pixels: readonly number[], w: number): number[] {
	const [x, y] = [pixels.reduce((s, i) => s + (i % w), 0) / pixels.length, pixels.reduce((s, i) => s + Math.floor(i / w), 0) / pixels.length];
	const away = (i: number, px: number, py: number) => ((i % w) - px) ** 2 + (Math.floor(i / w) - py) ** 2;
	const first = pixels.reduce((best, i) => (away(i, x, y) > away(best, x, y) ? i : best)), line = spine(pixels, w, [first]);
	if (!line) return [first];
	const { widths, points } = line, n = Math.max(1, Math.floor(widths.length / 3)), sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
	if (sum(widths.slice(0, n)) >= sum(widths.slice(-n))) return [first];
	const [ex, ey] = points[points.length - 1];
	return [pixels.reduce((best, i) => (away(i, ex, ey) < away(best, ex, ey) ? i : best))];
}

export interface Segment {
	/** Middle of its root end. */
	at: Spot;
	/** Clockwise from up, a multiple of 22.5. */
	direction: number;
	length: number;
	width: number;
}
/** A few straight pieces of whole pixels that follow the line and get thinner. Points and widths are in model pixels. */
export function segments({ points, widths }: Pick<Spine, 'points' | 'widths'>, most: number): Segment[] {
	const along = [0];
	for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
	const total = along[along.length - 1], count = Math.max(1, Math.min(most, Math.round(total / 2.6)));
	const at = (d: number): Spot => {
		const i = Math.max(1, along.findIndex((v) => v >= d - 1e-6)), t = (d - along[i - 1]) / Math.max(1e-6, along[i] - along[i - 1]);
		return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t];
	};
	const out: Segment[] = [];
	let here = at(0), wide = Infinity;
	for (let n = 0; n < count; n++) {
		// Later pieces are a little shorter: a claw bends most near its tip.
		const end = at(total * (1 - (1 - (n + 1) / count) ** 1.12)), [dx, dy] = [end[0] - here[0], end[1] - here[1]], reach = Math.hypot(dx, dy);
		if (reach < 0.8) continue;
		const own = widths.filter((_, i) => along[i] >= (total * n) / count - 0.5 && along[i] <= (total * (n + 1)) / count + 0.5);
		const mean = Math.min(own.reduce((a, b) => a + b, 0) / Math.max(1, own.length), [...own].sort((a, b) => a - b)[own.length >> 1] ?? 1);
		wide = Math.max(1, Math.min(n ? wide - (wide > 2 ? 1 : 0) : Infinity, Math.round(mean + (n === count - 1 ? -0.4 : 0.15))));
		const direction = Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI) / 22.5) * 22.5, a = (direction * Math.PI) / 180;
		// The root reaches back into the piece before, which closes the wedge at the bend.
		const back = n ? Math.min(1, wide / 2) : 0.5, length = Math.max(2, Math.round(reach + back + (n === count - 1 ? 0.4 : 0)));
		const start: Spot = [half(here[0] - Math.sin(a) * back), half(here[1] + Math.cos(a) * back)];
		out.push({ at: start, direction, length, width: wide });
		here = [start[0] + Math.sin(a) * length, start[1] - Math.cos(a) * length];
	}
	return out;
}
const half = (v: number) => Math.round(v * 4) / 4;
