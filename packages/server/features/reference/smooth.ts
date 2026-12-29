/**
 * Slanted boxes for a drawn outline.
 *
 * Boxes on the pixel grid make a staircase of every slanted edge. Here the outline becomes a few straight runs, and the shape is
 * covered with boxes that are turned like those runs, so that each run is one clean face. A box never leaves the outline, which is
 * why tips need no rule of their own: towards a tip only narrower and narrower boxes fit.
 */
export type Point = [number, number];
/** A box seen from the front: its middle, its size, and its angle clockwise in degrees. Everything in model pixels of the grid. */
export interface Slab {
	/** One side of a ring: the way out from its middle. */
	out?: Point;
	x: number;
	y: number;
	w: number;
	h: number;
	angle: number;
	/** What it adds, in pixels, where the rim counts more. Falls from one to the next. */
	gain: number;
}
/** A map with `s` cells to a pixel. Cell 0,0 starts at `x0`, `y0`. */
export interface Raster<T extends Uint8Array | Float32Array = Uint8Array> {
	w: number;
	h: number;
	s: number;
	x0: number;
	y0: number;
	v: T;
}

const rad = (degrees: number) => (degrees * Math.PI) / 180;
/** Angles of boxes: a quarter turn gives the same box. */
const quarter = (degrees: number) => ((((degrees + 45) % 90) + 90) % 90) - 45;

/* ---------- outline ---------- */

/** The borders of all filled areas as closed loops along the edges of the cells, in pixels. */
export function loopsOf({ w, h, s, x0, y0, v }: Raster): Point[][] {
	const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && v[y * w + x] > 0;
	// Every border edge once, with the filled side on its right.
	const next = new Map<number, number[]>(), key = (x: number, y: number) => y * (w + 1) + x;
	const add = (ax: number, ay: number, bx: number, by: number) => next.set(key(ax, ay), [...(next.get(key(ax, ay)) ?? []), key(bx, by)]);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		if (!on(x, y)) continue;
		if (!on(x, y - 1)) add(x, y, x + 1, y);
		if (!on(x + 1, y)) add(x + 1, y, x + 1, y + 1);
		if (!on(x, y + 1)) add(x + 1, y + 1, x, y + 1);
		if (!on(x - 1, y)) add(x, y + 1, x, y);
	}
	const out: Point[][] = [];
	for (const [start] of next) {
		while (next.get(start)?.length) {
			const loop: Point[] = [];
			let at = start, from = -1;
			do {
				const ways = next.get(at)!, x = at % (w + 1), y = Math.floor(at / (w + 1));
				// Where two areas touch at a corner, stay with the one the loop belongs to: turn right.
				const turn = (to: number) => { const [ax, ay] = from < 0 ? [0, 0] : [x - (from % (w + 1)), y - Math.floor(from / (w + 1))], [bx, by] = [(to % (w + 1)) - x, Math.floor(to / (w + 1)) - y]; return ax * by - ay * bx; };
				const to = ways.length > 1 ? [...ways].sort((a, b) => turn(b) - turn(a))[0] : ways[0];
				ways.splice(ways.indexOf(to), 1);
				loop.push([x0 + x / s, y0 + y / s]);
				[from, at] = [at, to];
			} while (at !== start);
			out.push(loop);
		}
	}
	return out;
}
export const areaOf = (loop: readonly Point[]) => loop.reduce((sum, [x, y], i) => { const [a, b] = loop[(i + 1) % loop.length]; return sum + (x * b - a * y) / 2; }, 0);

/** A loop as few straight runs: first the corners (Douglas and Peucker), then each run as the line that fits its points best. */
export function runsOf(loop: readonly Point[], tolerance: number, exact = false): Point[] {
	const n = loop.length;
	if (n < 4) return [...loop];
	const off = (p: Point, a: Point, b: Point) => {
		const [dx, dy] = [b[0] - a[0], b[1] - a[1]], long = Math.hypot(dx, dy);
		return long < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / long;
	};
	const far = (from: number) => loop.reduce((best, p, i) => (Math.hypot(p[0] - loop[from][0], p[1] - loop[from][1]) > Math.hypot(loop[best][0] - loop[from][0], loop[best][1] - loop[from][1]) ? i : best), from);
	const first = far(0), second = far(first), corners: number[] = [];
	const split = (a: number, b: number) => {
		let [worst, at] = [tolerance, -1];
		for (let i = a + 1; i < b; i++) {
			const d = off(loop[i % n], loop[a % n], loop[b % n]);
			if (d > worst) [worst, at] = [d, i];
		}
		if (at < 0) return void corners.push(a);
		split(a, at);
		split(at, b);
	};
	const [a, b] = [Math.min(first, second), Math.max(first, second)];
	split(a, b);
	split(b, a + n);
	if (corners.length < 3 || exact) return corners.map((i) => loop[i % n]);
	const lines = corners.map((from, i) => {
		const to = i + 1 < corners.length ? corners[i + 1] : corners[0] + n, count = to - from + 1, own = Array.from({ length: count }, (_, k) => loop[(from + k) % n]);
		// Its ends belong to the corner and would pull the line round it.
		const cut = count > 12 ? Math.floor(count * 0.12) : 0, list = own.slice(cut, count - cut), [mx, my] = [0, 1].map((k) => list.reduce((sum, p) => sum + p[k], 0) / list.length);
		let [xx, yy, xy] = [0, 0, 0];
		for (const [x, y] of list) [xx, yy, xy] = [xx + (x - mx) ** 2, yy + (y - my) ** 2, xy + (x - mx) * (y - my)];
		const angle = Math.atan2(2 * xy, xx - yy) / 2;
		return { at: [mx, my] as Point, dir: [Math.cos(angle), Math.sin(angle)] as Point };
	});
	return corners.map((i, k): Point => {
		const own = loop[i % n], one = lines[(k + lines.length - 1) % lines.length], two = lines[k], cross = one.dir[0] * two.dir[1] - one.dir[1] * two.dir[0];
		if (Math.abs(cross) < 0.12) return own;
		const t = ((two.at[0] - one.at[0]) * two.dir[1] - (two.at[1] - one.at[1]) * two.dir[0]) / cross, meet: Point = [one.at[0] + one.dir[0] * t, one.at[1] + one.dir[1] * t];
		return Math.hypot(meet[0] - own[0], meet[1] - own[1]) < tolerance * 3 ? meet : own;
	});
}

/** The same outline with every run at a multiple of `step` degrees: runs that point nearly the same way become one line in their middle, and neighbours meet where their lines cross. A box along such a run ends exactly at the corner. */
export function faceted(corners: readonly Point[], step: number, short = 1.2): Point[] {
	interface Side { dir: number; long: number; x: number; y: number; from: Point; to: Point }
	const n = corners.length, turn = 360 / step;
	let sides = corners.map((from, i): Side => {
		const to = corners[(i + 1) % n], long = Math.hypot(to[0] - from[0], to[1] - from[1]);
		return { dir: ((Math.round((Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI / step) % turn) + turn) % turn, long, x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2, from, to };
	}).filter(({ long }) => long > 1e-6);
	const join = (a: Side, b: Side): Side => { const long = a.long + b.long; return { dir: a.dir, long, x: (a.x * a.long + b.x * b.long) / long, y: (a.y * a.long + b.y * b.long) / long, from: a.from, to: b.to }; };
	for (let changed = true; changed && sides.length > 3; ) {
		changed = false;
		const same = sides.findIndex((side, i) => side.dir === sides[(i + 1) % sides.length].dir);
		if (same >= 0) {
			const next = (same + 1) % sides.length, one = join(sides[same], sides[next]);
			sides = sides.map((side, i) => (i === same ? one : side)).filter((_, i) => i !== next);
			changed = true;
			continue;
		}
		// A short side between two that turn the same way is only the corner between them.
		const small = sides.findIndex((side, i) => { const [a, b] = [sides[(i + sides.length - 1) % sides.length], sides[(i + 1) % sides.length]], round = (((b.dir - a.dir) % turn) + turn) % turn; return side.long < short && round !== 0 && round !== turn / 2 && Math.min(round, turn - round) * step < 100; });
		if (small >= 0) (sides = sides.filter((_, i) => i !== small)), (changed = true);
	}
	return sides.flatMap((b, i): Point[] => {
		const a = sides[(i + sides.length - 1) % sides.length], [p, q] = [a, b].map(({ dir }) => [Math.cos(rad(dir * step)), Math.sin(rad(dir * step))]), cross = p[0] * q[1] - p[1] * q[0];
		const corner: Point = [(a.to[0] + b.from[0]) / 2, (a.to[1] + b.from[1]) / 2];
		if (Math.abs(cross) > 0.05) {
			const t = ((b.x - a.x) * q[1] - (b.y - a.y) * q[0]) / cross, meet: Point = [a.x + p[0] * t, a.y + p[1] * t];
			if (Math.hypot(meet[0] - corner[0], meet[1] - corner[1]) < 1.6) return [meet];
		}
		// A point sharper than the lines allow, or a step: from one line straight over to the other.
		return ([[a, p], [b, q]] as const).map(([side, d]): Point => { const t = (corner[0] - side.x) * d[0] + (corner[1] - side.y) * d[1]; return [side.x + d[0] * t, side.y + d[1] * t]; });
	});
}

/** Boxes that only fill a hole, no larger than the hole: a long strip across the part for one slit would show its end somewhere else. */
export function plugs(list: readonly Slab[], like: Omit<Raster, 'v'>, open: (k: number) => boolean): Slab[] {
	const done = new Set<number>();
	return list.flatMap((slab) => {
		const cells = cellsIn(slab, like).filter((k) => open(k) && !done.has(k));
		if (cells.length < 0.15 * like.s * like.s) return [];
		cells.forEach((k) => done.add(k));
		const a = rad(slab.angle), [c, s] = [Math.cos(a), Math.sin(a)], local = cells.map((k): Point => { const [x, y] = [like.x0 + ((k % like.w) + 0.5) / like.s - slab.x, like.y0 + (Math.floor(k / like.w) + 0.5) / like.s - slab.y]; return [x * c + y * s, y * c - x * s]; });
		const [[u1, u2], [v1, v2]] = [slab.w, slab.h].map((size, i) => { const all = local.map((p) => p[i]), low = Math.max(-size / 2, all.reduce((m, v) => Math.min(m, v), Infinity) - 0.5), high = Math.min(size / 2, all.reduce((m, v) => Math.max(m, v), -Infinity) + 0.5); return high - low < 0.8 && size >= 0.8 ? [Math.max(-size / 2, Math.min(size / 2 - 0.8, (low + high) / 2 - 0.4)), Math.max(-size / 2, Math.min(size / 2 - 0.8, (low + high) / 2 - 0.4)) + 0.8] : [low, high]; });
		const [u, v] = [(u1 + u2) / 2, (v1 + v2) / 2];
		return [{ ...slab, x: slab.x + u * c - v * s, y: slab.y + u * s + v * c, w: u2 - u1, h: v2 - v1 }];
	});
}

/** Distance of every cell to the nearest cell where `edge` is set, in pixels. Two sweeps, exact enough for a few pixels. */
export function distance({ w, h, s }: Pick<Raster, 'w' | 'h' | 's'>, edge: (k: number) => boolean): Float32Array {
	const out = Float32Array.from({ length: w * h }, (_, k) => (edge(k) ? 0 : 1e6)), D = Math.SQRT2;
	const pull = (k: number, x: number, y: number, list: readonly (readonly [number, number, number])[]) => {
		for (const [dx, dy, d] of list) if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) out[k] = Math.min(out[k], out[k + dy * w + dx] + d);
	};
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pull(y * w + x, x, y, [[-1, 0, 1], [0, -1, 1], [-1, -1, D], [1, -1, D]]);
	for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) pull(y * w + x, x, y, [[1, 0, 1], [0, 1, 1], [1, 1, D], [-1, 1, D]]);
	return out.map((d) => d / s);
}
/** Fills loops, holes stay open. */
export function fill(loops: readonly (readonly Point[])[], like: Pick<Raster, 'w' | 'h' | 's' | 'x0' | 'y0'>): Raster {
	const { w, h, s, x0, y0 } = like, v = new Uint8Array(w * h);
	for (let row = 0; row < h; row++) {
		const y = y0 + (row + 0.5) / s, cuts: number[] = [];
		for (const loop of loops) loop.forEach(([ax, ay], i) => {
			const [bx, by] = loop[(i + 1) % loop.length];
			if (ay > y !== by > y) cuts.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
		});
		cuts.sort((a, b) => a - b);
		for (let i = 0; i + 1 < cuts.length; i += 2) for (let x = Math.max(0, Math.ceil((cuts[i] - x0) * s - 0.5)); x < w && x0 + (x + 0.5) / s < cuts[i + 1]; x++) v[row * w + x] = 1;
	}
	return { w, h, s, x0, y0, v };
}

/* ---------- boxes ---------- */

export interface Cover {
	/** Straight runs around the shape. Boxes stay inside. */
	loops: readonly (readonly Point[])[];
	/** Also allowed: where something thicker hides the box. */
	under?: Raster;
	/** What it is worth to fill a cell. */
	worth: Raster<Float32Array>;
	/** Stop when a box adds less than this, in pixels. */
	least: number;
	most: number;
	/** Only multiples of this angle, for formats that allow no others. */
	step?: number;
	/** How far a box may stand over the outline, for those formats. */
	slack?: number;
	/** Narrowest box. */
	thin?: number;
	/** 0 to 1: how much an upright box is worth more than a slanted one that fills as much. Its pixels lie like those of its neighbours. */
	upright?: number;
	/** The shape is the same on both sides of this line, so its boxes are too. */
	mirror?: number;
}
interface Turned {
	angle: number;
	c: number;
	s: number;
	w: number;
	h: number;
	/** Its corner in the turned frame, pixels. */
	u0: number;
	v0: number;
	/** Cell of `worth` under each of its cells, -1 outside. */
	from: Int32Array;
	/** Summed worth of what is open, and when it was summed. */
	sum: Float64Array;
	round: number;
}
type Candidate = { bound: number; round: number; t: number; x1: number; x2: number; y1: number; y2: number };

/** Covers a shape with few turned boxes, the most useful first. */
export function cover({ loops, under, worth, least, most, step, slack = 0, thin = 0.5, upright = 0, mirror }: Cover): Slab[] {
	const s = worth.s, open = worth.v.slice(), turns = directions(loops, step, upright > 0).map((angle) => turnedFrame(angle, worth)), like = turns.map(({ angle }) => 1 - upright * Math.min(1, Math.abs(angle) / 15));
	const wide = slack ? distance(worth, ((inside) => (k: number) => inside.v[k] > 0)(fill(loops, worth))) : undefined;
	const heap: Candidate[] = [];
	turns.forEach((turn, t) => {
		// In its own frame the runs with this angle are exactly straight.
		const back = loops.map((loop) => loop.map(([x, y]): Point => [x * turn.c + y * turn.s, y * turn.c - x * turn.s])), free = fill(back, { w: turn.w, h: turn.h, s, x0: turn.u0, y0: turn.v0 }).v;
		if (under || wide) for (let k = 0; k < free.length; k++) if (!free[k] && turn.from[k] >= 0 && (under?.v[turn.from[k]] || (wide && wide[turn.from[k]] <= slack))) free[k] = 1;
		for (const box of largest(free, turn.w, turn.h, Math.max(1, Math.round(thin * s)))) {
			const gain = (value(turn, box, open, 0) / (s * s)) * like[t];
			if (gain >= least) heap.push({ ...box, t, bound: gain, round: 0 });
		}
	});
	const order = (a: Candidate, b: Candidate) => b.bound - a.bound;
	heap.sort(order);
	const out: Slab[] = [];
	// What a box adds only falls while others are placed, so an old value is a bound, and few have to be looked at again.
	for (let round = 0; out.length < most && heap.length; round++) {
		let at = 0, best: Candidate | undefined;
		for (; at < heap.length && (!best || heap[at].bound > best.bound); at++) {
			const one = heap[at];
			if (one.round !== round) [one.bound, one.round] = [(value(turns[one.t], one, open, round) / (s * s)) * like[one.t], round];
			if (!best || one.bound > best.bound) best = one;
		}
		if (!best || best.bound < least) break;
		const chosen = best, turn = turns[chosen.t], slab = trimmed(turn, chosen, open, s, thin);
		const found = { ...snapped(slab, loops, 1.6 / s), gain: chosen.bound }, pair = mirror === undefined ? [found] : twins(found, mirror);
		for (const one of pair) out.push(one), clear(one, open, worth);
		heap.splice(heap.indexOf(chosen), 1);
		const head = heap.slice(0, at).filter(({ bound }) => bound >= least).sort(order), tail = heap.slice(at);
		heap.length = 0;
		// Two sorted lists into one.
		for (let i = 0, j = 0; i < head.length || j < tail.length; ) heap.push(j >= tail.length || (i < head.length && head[i].bound >= tail[j].bound) ? head[i++] : tail[j++]);
	}
	return out;
}

/** A box and its mirror image, or one box in the middle. */
function twins(slab: Slab, line: number): Slab[] {
	const off = slab.x - line, straight = Math.abs(quarter(slab.angle)) < 0.6, half = Math.abs(quarter(slab.angle * 2)) < 1.2 && !straight;
	const wide = Math.round(slab.angle / 90) % 2 ? slab.h : slab.w;
	if (straight && Math.abs(off) < wide * 0.25) {
		const reach = 2 * Math.max(0.25, wide / 2 - Math.abs(off));
		return [{ ...slab, x: line, angle: 0, w: reach, h: wide === slab.h && wide !== slab.w ? slab.w : slab.h }];
	}
	if (half && Math.abs(off) < 0.3 && Math.abs(slab.w - slab.h) < 0.5) return [{ ...slab, x: line }];
	return [slab, { ...slab, x: 2 * line - slab.x, angle: -slab.angle }];
}
/** Angles of the runs, long ones first. Short ones that nearly have the angle of a long one share it. */
function directions(loops: readonly (readonly Point[])[], step?: number, upright?: boolean): number[] {
	const runs = loops.flatMap((loop) => loop.map(([x, y], i) => { const [a, b] = loop[(i + 1) % loop.length]; return { long: Math.hypot(a - x, b - y), angle: quarter((Math.atan2(b - y, a - x) * 180) / Math.PI) }; })).sort((a, b) => b.long - a.long);
	const out: number[] = upright ? [0] : [];
	if (step) {
		for (const { angle } of runs) {
			const near = quarter(Math.round(angle / step) * step);
			if (!out.includes(near)) out.push(near);
		}
		return out.length ? out : [0];
	}
	for (const { long, angle } of runs) {
		if (long < 0.8 || out.length >= 28) break;
		if (!out.some((known) => Math.abs(quarter(known - angle)) * (Math.PI / 180) * long < 0.12)) out.push(Math.round(angle * 10) / 10);
	}
	return out.length ? out : [0];
}
function turnedFrame(angle: number, { w, h, s, x0, y0 }: Raster<Float32Array>): Turned {
	const c = Math.cos(rad(angle)), n = Math.sin(rad(angle)), corners = [[x0, y0], [x0 + w / s, y0], [x0, y0 + h / s], [x0 + w / s, y0 + h / s]].map(([x, y]) => [x * c + y * n, y * c - x * n]);
	const [u0, v0] = [0, 1].map((i) => Math.min(...corners.map((p) => p[i]))), [tw, th] = [0, 1].map((i) => Math.ceil((Math.max(...corners.map((p) => p[i])) - [u0, v0][i]) * s) + 1);
	const from = new Int32Array(tw * th);
	for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) {
		const [u, v] = [u0 + (i + 0.5) / s, v0 + (j + 0.5) / s], x = Math.floor((u * c - v * n - x0) * s), y = Math.floor((v * c + u * n - y0) * s);
		from[j * tw + i] = x >= 0 && y >= 0 && x < w && y < h ? y * w + x : -1;
	}
	return { angle, c, s: n, w: tw, h: th, u0, v0, from, sum: new Float64Array((tw + 1) * (th + 1)), round: -1 };
}
/** All boxes that cannot grow to any side. */
function largest(free: Uint8Array, w: number, h: number, thin: number): Pick<Candidate, 'x1' | 'x2' | 'y1' | 'y2'>[] {
	const out: Pick<Candidate, 'x1' | 'x2' | 'y1' | 'y2'>[] = [], up = new Int32Array(w + 1), filled = new Int32Array(w + 1);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			up[x] = free[y * w + x] ? up[x] + 1 : 0;
			filled[x + 1] = filled[x] + (y + 1 < h ? free[(y + 1) * w + x] : 0);
		}
		up[w] = 0;
		const stack: { x: number; tall: number }[] = [];
		for (let x = 0; x <= w; x++) {
			let from = x;
			while (stack.length && stack[stack.length - 1].tall > up[x]) {
				const { x: left, tall } = stack.pop()!;
				from = left;
				if (tall >= thin && x - left >= thin && filled[x] - filled[left] < x - left) out.push({ x1: left, x2: x, y1: y + 1 - tall, y2: y + 1 });
			}
			if (up[x] && (!stack.length || stack[stack.length - 1].tall < up[x])) stack.push({ x: from, tall: up[x] });
		}
	}
	return out;
}
function value(turn: Turned, { x1, x2, y1, y2 }: Pick<Candidate, 'x1' | 'x2' | 'y1' | 'y2'>, open: Float32Array, round: number): number {
	const { w, h, sum, from } = turn, W = w + 1;
	if (turn.round !== round) {
		turn.round = round;
		for (let y = 0; y < h; y++) for (let x = 0, line = 0; x < w; x++) {
			const at = from[y * w + x];
			line += at < 0 ? 0 : open[at];
			sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + line;
		}
	}
	return sum[y2 * W + x2] - sum[y1 * W + x2] - sum[y2 * W + x1] + sum[y1 * W + x1];
}
/** Without the ends where it adds nothing, apart from a little that closes the seam. */
function trimmed(turn: Turned, box: Candidate, open: Float32Array, s: number, thin: number): Slab {
	let { x1, x2, y1, y2 } = box;
	const seam = Math.round(s * 0.75), least = Math.max(1, Math.round(thin * s)), empty = (a: number, b: number, c: number, d: number) => value(turn, { x1: a, x2: b, y1: c, y2: d }, open, turn.round) < 0.02 * (b - a) * (d - c);
	const tall = y2 - y1 >= x2 - x1;
	if (tall) {
		while (y2 - y1 > least + seam && empty(x1, x2, y1, y1 + seam + 1)) y1++;
		while (y2 - y1 > least + seam && empty(x1, x2, y2 - seam - 1, y2)) y2--;
	} else {
		while (x2 - x1 > least + seam && empty(x1, x1 + seam + 1, y1, y2)) x1++;
		while (x2 - x1 > least + seam && empty(x2 - seam - 1, x2, y1, y2)) x2--;
	}
	const [u, v] = [turn.u0 + (x1 + x2) / 2 / s, turn.v0 + (y1 + y2) / 2 / s];
	return { x: u * turn.c - v * turn.s, y: v * turn.c + u * turn.s, w: (x2 - x1) / s, h: (y2 - y1) / s, angle: turn.angle, gain: 0 };
}
/** Sides that lie on a run lie on it exactly. Two boxes along one edge would otherwise differ by a hair. */
function snapped(slab: Slab, loops: readonly (readonly Point[])[], near: number): Slab {
	const c = Math.cos(rad(slab.angle)), s = Math.sin(rad(slab.angle)), turn = ([x, y]: Point): Point => [x * c + y * s, y * c - x * s], [u, v] = turn([slab.x, slab.y]);
	const sides = [u - slab.w / 2, u + slab.w / 2, v - slab.h / 2, v + slab.h / 2], best = [near, near, near, near], out = [...sides];
	for (const loop of loops) loop.forEach((p, i) => {
		const a = turn(p), b = turn(loop[(i + 1) % loop.length]), long = Math.hypot(b[0] - a[0], b[1] - a[1]);
		for (const axis of [0, 1]) {
			// The run stands along the other axis.
			if (Math.abs(b[axis] - a[axis]) > Math.max(0.1, long * 0.02)) continue;
			const place = (a[axis] + b[axis]) / 2, other = 1 - axis, [lo, hi] = [Math.min(a[other], b[other]), Math.max(a[other], b[other])];
			if (hi < sides[other * 2] || lo > sides[other * 2 + 1]) continue;
			for (const n of [axis * 2, axis * 2 + 1]) if (Math.abs(sides[n] - place) < best[n]) [best[n], out[n]] = [Math.abs(sides[n] - place), place];
		}
	});
	const [x1, x2, y1, y2] = out, [mu, mv] = [(x1 + x2) / 2, (y1 + y2) / 2];
	return x2 - x1 < 0.2 || y2 - y1 < 0.2 ? slab : { ...slab, x: mu * c - mv * s, y: mv * c + mu * s, w: x2 - x1, h: y2 - y1 };
}
/** Whether a point lies in a box, with a little room. */
export function within({ x, y, w, h, angle }: Pick<Slab, 'x' | 'y' | 'w' | 'h' | 'angle'>, px: number, py: number, room = 0): boolean {
	const c = Math.cos(rad(angle)), s = Math.sin(rad(angle)), [dx, dy] = [px - x, py - y];
	return Math.abs(dx * c + dy * s) <= w / 2 + room && Math.abs(dy * c - dx * s) <= h / 2 + room;
}
/** Cells whose middle lies in a box. */
export function cellsIn(slab: Pick<Slab, 'x' | 'y' | 'w' | 'h' | 'angle'>, { w, h, s, x0, y0 }: Pick<Raster, 'w' | 'h' | 's' | 'x0' | 'y0'>, room = 0): number[] {
	const reach = Math.hypot(slab.w, slab.h) / 2 + room, out: number[] = [];
	for (let y = Math.max(0, Math.floor((slab.y - reach - y0) * s)); y < Math.min(h, (slab.y + reach - y0) * s); y++) for (let x = Math.max(0, Math.floor((slab.x - reach - x0) * s)); x < Math.min(w, (slab.x + reach - x0) * s); x++) if (within(slab, x0 + (x + 0.5) / s, y0 + (y + 0.5) / s, room)) out.push(y * w + x);
	return out;
}
function clear(slab: Slab, open: Float32Array, like: Raster<Float32Array>): void {
	// To cover what is covered costs a little. Otherwise long boxes would run right across the shape for two small corners.
	for (const k of cellsIn(slab, like, 0.4 / like.s)) open[k] = like.v[k] > 0.5 ? -0.2 : Math.min(open[k], 0);
}
