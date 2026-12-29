import { areaOf, cellsIn, cover, distance, fill, loopsOf, plugs, type Point, type Raster, type Slab } from './smooth.ts';

export interface Arm {
	own: Raster;
	/** Where it hangs on the rest. */
	root: Point;
	/** How far a straight run may leave the drawn edge. */
	tolerance: number;
	/** Whether another part lies at this place: no edge there needs a face. */
	joined: (p: Point) => boolean;
	/** What a box has to add, pixels. */
	least: number;
	/** Angles come in such steps, if set. */
	step?: number;
}
const THIN = 0.8;

/**
 * A curved arm that ends in a point: the blade of a pickaxe, a scythe, a sickle, a broad claw. Each of its two edges becomes a few
 * straight runs, and on every run lies one box that ends exactly at the corners, as deep as the arm is there. Boxes along one edge
 * therefore make a clean line of facets, the outer one and the inner one, and both run on into the tip.
 */
export function arm({ own, root, tolerance, joined, least, step }: Arm): Slab[] {
	const [loop] = loopsOf(own).sort((a, b) => Math.abs(areaOf(b)) - Math.abs(areaOf(a)));
	if (!loop || Math.abs(areaOf(loop)) < 4) return [];
	const line = areaOf(loop) < 0 ? [...loop].reverse() : loop, far = along(own, root), reach = (p: Point) => far[nearest(own, p, far)], ways = line.map(reach);
	const tip = ways.indexOf(Math.max(...ways)), start = ways.indexOf(Math.min(...ways)), n = line.length;
	const walk = (from: number, to: number) => Array.from({ length: ((to - from + n) % n) + 1 }, (_, i) => line[(from + i) % n]);
	const sides = [walk(tip, start), walk(start, tip)].map((points) => facets(points, tolerance, step));
	const shape = [...sides[0].slice(0, -1), ...sides[1].slice(0, -1)], inside = fill([shape], own), within = (x: number, y: number) => { const i = Math.floor((x - own.x0) * own.s), j = Math.floor((y - own.y0) * own.s); return i >= 0 && j >= 0 && i < own.w && j < own.h && inside.v[j * own.w + i] > 0; };
	const wish: Slab[] = [];
	// Where it meets another part it runs a little into that one, or a notch stays between two slanted ends.
	const further = (p: Point, back: Point): Point => {
		const d = Math.hypot(p[0] - back[0], p[1] - back[1]) || 1, on = (by: number): Point => [p[0] + ((p[0] - back[0]) / d) * by, p[1] + ((p[1] - back[1]) / d) * by], first = [0.3, 0.6, 0.9].find((by) => { const [x, y] = on(by), [nx, ny] = [((p[1] - back[1]) / d) * 0.6, ((back[0] - p[0]) / d) * 0.6]; return joined([x, y]) || joined([x + nx, y + ny]) || joined([x - nx, y - ny]); });
		return first === undefined ? p : on(first + 0.5);
	};
	for (const side of sides) side.slice(1).forEach((end, i) => {
		const from = further(side[i], end), to = further(end, side[i]), long = Math.hypot(to[0] - from[0], to[1] - from[1]);
		// The filled side is on the right of a loop with positive area.
		const [dx, dy] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long], [nx, ny] = [-dy, dx], count = Math.max(2, Math.round(long * 3)), open = (t: number, d: number) => !joined([from[0] + dx * long * t - nx * d, from[1] + dy * long * t - ny * d]);
		if (long < 0.6 || ![0.2, 0.5, 0.8].some((t) => open(t, 0.4) && open(t, 0.8))) return;
		const deep = Array.from({ length: count }, (_, k) => { const s = ((k + 0.5) / count) * long; let d = 0.15, over = 0; for (; d < 30; d += 0.12) { const p: Point = [from[0] + dx * s + nx * d, from[1] + dy * s + ny * d]; if (within(...p)) continue; if (over > 3 || !joined(p)) break; over += 0.12; } return d; });
		// All of the run, as deep as its narrowest place, and the deeper part of it once more.
		const put = (a: number, b: number, h: number) => { const m = (a + b) / 2; wish.push({ x: from[0] + dx * m + (nx * h) / 2, y: from[1] + dy * m + (ny * h) / 2, w: b - a, h, angle: (Math.atan2(dy, dx) * 180) / Math.PI, gain: (b - a) * h }); };
		const flat = Math.max(THIN, Math.min(...deep));
		put(0, long, flat);
		let best = [0, 0, 0, flat * long * 1.12];
		for (let a = 0; a < count; a++) for (let b = a, h = Infinity; b < count; b++) {
			h = Math.min(h, deep[b]);
			const w = ((b - a + 1) / count) * long;
			if (h > flat + 0.6 && w * h + (long - w) * flat * 0.4 > best[3]) best = [(a / count) * long, ((b + 1) / count) * long, h, w * h + (long - w) * flat * 0.4];
		}
		if (best[2]) put(best[0], best[1], best[2]);
	});
	// Only what adds something, the deep ones first.
	const covered = new Uint8Array(own.v.length), out: Slab[] = [], cell = 1 / own.s ** 2, edge = distance(own, (k) => !inside.v[k]);
	const shut = (k: number) => joined([own.x0 + ((k % own.w) + 0.5) / own.s, own.y0 + (Math.floor(k / own.w) + 0.5) / own.s]);
	const adds = (slab: Slab) => cellsIn(slab, own).reduce((sum, k) => sum + (covered[k] ? 0 : inside.v[k] ? (edge[k] < 0.6 && !shut(k) ? 2.5 : 1) : shut(k) ? 0 : -0.5), 0) * cell;
	for (let left = wish; left.length; ) {
		const values = left.map(adds), at = values.indexOf(Math.max(...values));
		if (values[at] < least) break;
		out.push({ ...left[at], gain: values[at] });
		for (const k of cellsIn(left[at], own)) covered[k] = 1;
		left = left.filter((_, i) => i !== at);
	}
	// What is still open in the middle, with boxes that stay away from the edge.
	const open = Float32Array.from(inside.v, (v, k) => (v && !covered[k] ? (edge[k] > 0.4 ? 3 : 0.5) : 0));
	return [...out, ...plugs(cover({ loops: [shape], worth: { ...own, v: open }, least: 0.5, most: 6, ...(step ? { step } : {}) }), own, (k) => open[k] > 1)];
}

/** An open line as few runs, each at a multiple of `step` if that is set. */
export function facets(points: readonly Point[], tolerance: number, step?: number): Point[] {
	// Along the borders of cells it goes in tiny steps: their middle is the drawn line.
	const smooth = points.map((p, i): Point => { const r = Math.min(3, i, points.length - 1 - i); let [x, y] = [0, 0]; for (let j = i - r; j <= i + r; j++) [x, y] = [x + points[j][0], y + points[j][1]]; return r ? [x / (2 * r + 1), y / (2 * r + 1)] : p; });
	if (smooth.length < 3) return [...smooth];
	const n = smooth.length, turn = step ? 360 / step : 0;
	interface Run { a: number; b: number; x: number; y: number; dx: number; dy: number; off: number }
	const sums = [[0, 0, 0, 0, 0]];
	for (const [x, y] of smooth) { const l = sums[sums.length - 1]; sums.push([l[0] + x, l[1] + y, l[2] + x * x, l[3] + y * y, l[4] + x * y]); }
	const run = (a: number, b: number): Run => {
		const c = b - a + 1, [sx, sy, xx, yy, xy] = sums[b + 1].map((v, i) => v - sums[a][i]), [mx, my] = [sx / c, sy / c], [vx, vy, vxy] = [xx / c - mx * mx, yy / c - my * my, xy / c - mx * my];
		let angle = Math.atan2(2 * vxy, vx - vy) / 2;
		const [ex, ey] = [smooth[b][0] - smooth[a][0], smooth[b][1] - smooth[a][1]];
		if (Math.cos(angle) * ex + Math.sin(angle) * ey < 0) angle += Math.PI;
		if (turn) angle = (Math.round((angle / (2 * Math.PI)) * turn) / turn) * 2 * Math.PI;
		const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
		return { a, b, x: mx, y: my, dx, dy, off: vx * dy * dy + vy * dx * dx - 2 * vxy * dx * dy };
	};
	// The cheapest way to cut the line into runs: how far they are off, and a price for each.
	const every = Math.max(1, Math.round(n / 90)), stops = [...Array(Math.ceil((n - 1) / every)).keys()].map((i) => i * every).concat(n - 1), price = tolerance * tolerance * 9;
	const cost = stops.map(() => Infinity), from = stops.map(() => -1);
	cost[0] = 0;
	for (let j = 1; j < stops.length; j++) for (let i = 0; i < j; i++) {
		const { off } = run(stops[i], stops[j]), c = cost[i] + off * (stops[j] - stops[i]) * 0.25 + price * 0.25;
		if (c < cost[j]) [cost[j], from[j]] = [c, i];
	}
	const list: Run[] = [];
	for (let j = stops.length - 1; j > 0; j = from[j]) list.unshift(run(stops[from[j]], stops[j]));
	const onto = ({ x, y, dx, dy }: Run, p: Point): Point => { const t = (p[0] - x) * dx + (p[1] - y) * dy; return [x + dx * t, y + dy * t]; };
	const out: Point[] = [onto(list[0], smooth[0])];
	list.slice(1).forEach((b, i) => {
		const a = list[i], cross = a.dx * b.dy - a.dy * b.dx, corner = smooth[b.a];
		if (Math.abs(cross) > 0.05) {
			const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / cross, meet: Point = [a.x + a.dx * t, a.y + a.dy * t];
			if (Math.hypot(meet[0] - corner[0], meet[1] - corner[1]) < 2) return void out.push(meet);
		}
		out.push(onto(a, corner), onto(b, corner));
	});
	out.push(onto(list[list.length - 1], smooth[n - 1]));
	return out;
}

/** Way through the part from the cell nearest to its root, in pixels. -1 outside. */
export function along({ w, h, s, x0, y0, v }: Raster, root: Point): Float32Array {
	const far = new Float32Array(w * h).fill(-1), off = (k: number) => Math.hypot(x0 + (k % w) / s - root[0], y0 + Math.floor(k / w) / s - root[1]), cells = [...v.keys()].filter((k) => v[k]);
	if (!cells.length) return far;
	let front = [cells.reduce((a, b) => (off(b) < off(a) ? b : a))];
	far[front[0]] = 0;
	while (front.length) {
		const next: number[] = [];
		for (const k of front) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const x = (k % w) + dx, y = Math.floor(k / w) + dy, n = y * w + x, d = far[k] + Math.hypot(dx, dy) / s;
			if (x < 0 || y < 0 || x >= w || y >= h || !v[n] || (far[n] >= 0 && far[n] <= d + 1e-4)) continue;
			far[n] = d;
			next.push(n);
		}
		front = next;
	}
	return far;
}
/** The filled cell at a corner of the outline. */
function nearest({ w, h, s, x0, y0, v }: Raster, [px, py]: Point, far: Float32Array): number {
	const [i, j] = [Math.round((px - x0) * s), Math.round((py - y0) * s)];
	let best = -1;
	for (const [dx, dy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) { const [x, y] = [i + dx, j + dy], k = y * w + x; if (x >= 0 && y >= 0 && x < w && y < h && v[k] && (best < 0 || far[k] > far[best])) best = k; }
	return Math.max(0, best);
}
