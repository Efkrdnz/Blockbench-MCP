import { toPicture } from './grid.ts';
import type { Reading } from './state.ts';
import { loopsOf, runsOf, areaOf, type Point, type Raster } from './smooth.ts';

/** A stretch of outline that goes up in steps. */
export interface Stair {
	x: number;
	y: number;
	steps: number;
}
/** Steps of this size are what boxes on a pixel grid leave behind. Smaller ones nobody sees, larger ones are a shape. On a steep edge the treads are long and only the risers short. */
const STEP = { least: 0.35, most: 3.6, tread: 13 }, FEWEST = 3;

/** Where an outline goes in stairs: right angles, left and right in turns, in any direction. */
export function stairs(mask: Raster): Stair[] {
	const out: Stair[] = [], tolerance = Math.max(0.15, 1.15 / mask.s);
	for (const loop of loopsOf(mask)) {
		if (Math.abs(areaOf(loop)) < 3) continue;
		const p = corners(loop, tolerance), n = p.length;
		if (n < 7) continue;
		const long = p.map((a, i) => Math.hypot(p[(i + 1) % n][0] - a[0], p[(i + 1) % n][1] - a[1]));
		const turn = p.map((b, i) => { const a = p[(i + n - 1) % n], c = p[(i + 1) % n]; return (Math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]), (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) * 180) / Math.PI; });
		const square = (i: number) => Math.abs(turn[i]) > 58 && Math.abs(turn[i]) < 122, goes = (i: number) => { const next = (i + 1) % n; return square(i) && square(next) && Math.sign(turn[i]) !== Math.sign(turn[next]) && long[i] >= STEP.least && (long[i] <= STEP.most || (long[i] <= STEP.tread && Math.max(long[(i + n - 1) % n], long[next]) <= STEP.most * 0.7)); };
		const start = p.findIndex((_, i) => !goes(i));
		if (start < 0) continue;
		for (let i = 1, run: number[] = []; i <= n; i++) {
			const k = (start + i) % n;
			if (goes(k)) run.push(k);
			else {
				if ((run.length + 1) / 2 >= FEWEST) { const middle = p[run[run.length >> 1]]; out.push({ x: middle[0], y: middle[1], steps: Math.floor((run.length + 1) / 2) }); }
				run = [];
			}
		}
	}
	return out.sort((a, b) => b.steps - a.steps);
}
/** The corners alone, without the lines that `runsOf` would lay through a stair. */
function corners(loop: readonly Point[], tolerance: number): Point[] {
	return runsOf(loop, tolerance, true);
}

/** How many clear corners the outline of a picture has: a plank has four, a dragon sword fifty. */
export function richness({ cut, frame }: Reading): number {
	const s = 4, scale = 68 / Math.max(frame.w, frame.h), like = { w: Math.ceil(frame.w * scale + 4) * s, h: Math.ceil(frame.h * scale + 4) * s, s, x0: -2, y0: -2 }, v = new Uint8Array(like.w * like.h);
	for (let k = 0; k < v.length; k++) {
		const [px, py] = toPicture(frame, [(((k % like.w) + 0.5) / s - 2) / scale, ((Math.floor(k / like.w) + 0.5) / s - 2) / scale]).map(Math.floor);
		if (px >= 0 && py >= 0 && px < cut.source.w && py < cut.source.h) v[k] = cut.solid[py * cut.source.w + px];
	}
	return loopsOf({ ...like, v }).filter((loop) => Math.abs(areaOf(loop)) > 4).reduce((sum, loop) => {
		const p = runsOf(loop, 0.8, true), n = p.length;
		return sum + p.filter((b, i) => { const a = p[(i + n - 1) % n], c = p[(i + 1) % n], turn = Math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]), (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])); return Math.abs(turn) > 0.7; }).length;
	}, 0);
}

/** Pieces of a silhouette that hang on nothing, the main one left out. */
export function pieces({ w, h, s, x0, y0, v }: Raster): { x: number; y: number; size: number }[] {
	const seen = new Uint8Array(w * h), out: { x: number; y: number; size: number }[] = [];
	for (let start = 0; start < v.length; start++) {
		if (!v[start] || seen[start]) continue;
		const list = [start];
		seen[start] = 1;
		for (const k of list) { const x = k % w, y = (k - x) / w; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) { const n = k + dy * w + dx; if (v[n] && !seen[n]) (seen[n] = 1), list.push(n); } }
		const middle = list[list.length >> 1];
		out.push({ x: x0 + ((middle % w) + 0.5) / s, y: y0 + (Math.floor(middle / w) + 0.5) / s, size: list.length / s / s });
	}
	return out.sort((a, b) => b.size - a.size).slice(1).filter(({ size }) => size >= 0.15);
}
