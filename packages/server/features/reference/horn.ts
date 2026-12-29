import { fitting, type Box } from './fit.ts';
import type { Point, Raster, Slab } from './smooth.ts';

export interface Horn {
	/** Cells of the part. */
	own: Raster;
	/** Pixels to the edge, for cells inside: a gap in the middle is worse than one at the rim. */
	inner: ArrayLike<number>;
	/** Pixels to the nearest own cell, for cells outside. */
	beside: ArrayLike<number>;
	/** Cells of thicker neighbours: a box may reach under them. */
	under?: ArrayLike<number>;
	/** Cells of any other part. */
	others: (k: number) => boolean;
	/** Where the part hangs on the rest. */
	root: Point;
	/** What one more box has to be worth, pixels. */
	least: number;
	most: number;
	/** Angles come in such steps, if set. */
	step?: number;
}
const THIN = 0.7;

/**
 * A claw, fang or horn: a chain of boxes from the root to the tip. Boxes that have to stay inside a narrow bent
 * outline come out as splinters, so here each may stick out a little where it lacks a little elsewhere, and all of
 * them are moved, turned and resized until together they lie on the outline as well as so many boxes can.
 */
export function horn({ own, inner, beside, under, others, root, least, most, step }: Horn): Slab[] {
	const { w, h, s, x0, y0, v } = own;
	const worth = (k: number) => (v[k] ? 0.8 + 0.8 * inner[k] : under?.[k] && beside[k] < 2 ? 0.02 : others(k) ? -0.7 : -0.45 - 1.5 * beside[k]);
	const at = (k: number): Point => [x0 + ((k % w) + 0.5) / s, y0 + (Math.floor(k / w) + 0.5) / s], cells = [...v.keys()].filter((k) => v[k]);
	if (!cells.length) return [];
	const far = steps(own, root, cells), length = cells.reduce((max, k) => Math.max(max, far[k]), 0);
	const fit = fitting(own, worth);
	let best: Box[] = [], top = -Infinity;
	for (let n = 1; n <= Math.min(most, 7); n++) {
		const boxes = chain(cells, far, length, n, at, step);
		if (boxes.length < n) break;
		// Neighbours in the chain share a point in the middle of the part, and the last box has the tip.
		const joints = Array.from({ length: n + 1 }, (_, i): Point => { const here = (length * i) / n, room = i === n ? 0.3 : 0.4, list = cells.filter((k) => Math.abs(far[k] - here) < room).map(at); return list.length ? [0, 1].map((d) => list.reduce((sum, p) => sum + p[d], 0) / list.length) as Point : at(cells[0]); });
		const worthy = fit.settle(boxes, { joints, thin: THIN, ...(step ? { step } : {}) }) - least * n;
		if (worthy > top) (top = worthy), (best = boxes);
		else if (n > 3) break;
	}
	return best.map((box) => ({ ...box, gain: box.w * box.h }));
}

/** Way through the part from the cell nearest to its root, in pixels. */
function steps({ w, h, s, x0, y0, v }: Raster, root: Point, cells: number[]): Float32Array {
	const far = new Float32Array(w * h).fill(-1), off = (k: number) => Math.hypot(x0 + (k % w) / s - root[0], y0 + Math.floor(k / w) / s - root[1]);
	let front = [cells.reduce((a, b) => (off(b) < off(a) ? b : a))];
	far[front[0]] = 0;
	while (front.length) {
		const next: number[] = [];
		for (const k of front) for (const [dx, dy] of NEAR) {
			const x = (k % w) + dx, y = Math.floor(k / w) + dy, n = y * w + x, d = far[k] + Math.hypot(dx, dy) / s;
			if (x < 0 || y < 0 || x >= w || y >= h || !v[n] || (far[n] >= 0 && far[n] <= d + 1e-4)) continue;
			far[n] = d;
			next.push(n);
		}
		front = next;
	}
	return far;
}
const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** So many boxes one after the other, each as wide as the part is there. */
function chain(cells: number[], far: Float32Array, length: number, n: number, at: (k: number) => Point, step?: number): Box[] {
	const boxes: Box[] = [];
	for (let i = 0; i < n; i++) {
		const list = cells.filter((k) => far[k] >= (length * i) / n && far[k] <= (length * (i + 1)) / n).map(at);
		if (list.length < 4) continue;
		const [mx, my] = [0, 1].map((d) => list.reduce((sum, p) => sum + p[d], 0) / list.length);
		let [xx, yy, xy] = [0, 0, 0];
		for (const [x, y] of list) (xx += (x - mx) ** 2), (yy += (y - my) ** 2), (xy += (x - mx) * (y - my));
		const a = Math.atan2(2 * xy, xx - yy) / 2, angle = step ? Math.round((a * 180) / Math.PI / step) * step : (a * 180) / Math.PI, r = (angle * Math.PI) / 180;
		const spread = (c: number, d: number) => Math.sqrt((12 * list.reduce((sum, [x, y]) => sum + ((x - mx) * c + (y - my) * d) ** 2, 0)) / list.length);
		boxes.push({ x: mx, y: my, angle, w: Math.max(THIN, spread(Math.cos(r), Math.sin(r))), h: Math.max(THIN, spread(-Math.sin(r), Math.cos(r)) * 0.95) });
	}
	return boxes;
}
