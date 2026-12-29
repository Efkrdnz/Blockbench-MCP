import { rotation as rotate, type Vec3 } from '@bbmcp/contract';
import { depthOf, type Volume } from './volume.ts';

/** A turned set of axes. Boxes are given in editor coordinates, as if nothing were turned. */
export interface Frame {
	pivot: Vec3;
	rotation: Vec3;
}
export interface Box {
	from: Vec3;
	size: Vec3;
	/** Stands for itself and its mirror image. */
	pair?: boolean;
}
export interface Fitted extends Box {
	/** Model pixels cubed that nothing before it covered. */
	gain: number;
	/** How far it sticks out of what was there before, on the whole, px. */
	reach: number;
}
export interface FitOptions {
	most: number;
	/** Smallest weight a further box may have, see `weigh`. */
	least: number;
	/** Nothing flatter than this becomes a further box, px. */
	flat?: number;
	/** Middle plane when the part is the same left and right, else null. */
	middle: number | null;
	/** Boxes with the same axes that are there already: no two faces may share a plane. */
	beside?: Box[];
	/** Empty space a box may take in, against the shape it covers. Low makes full, blocky parts. */
	air?: number;
}

const OTHER = 0.12, THIN = 1.6;

export const straight: Frame = { pivot: [0, 0, 0], rotation: [0, 0, 0] };
export const isStraight = (frame: Frame) => frame.rotation.every((v) => !v);

/** Part of the volume, looked at along the axes of a frame. */
export class Field {
	readonly frame: Frame;
	readonly res: number;
	/** Lowest corner, px, in frame coordinates. */
	readonly lo: Vec3;
	readonly n: Vec3;
	/** 1 part, 2 thin part, 3 some other part, 0 air. */
	readonly kind: Uint8Array;
	readonly #sums: Float64Array;
	/** How many boxes cover a cell. */
	readonly cover: Uint8Array;
	/** Price of empty space in a box. */
	air: number;
	/** Count what lies far from the covered part for more. */
	reaching = false;
	readonly own: number;
	/** Whole pixels around the part itself, in cells. */
	readonly span: [Vec3, Vec3];

	constructor(volume: Volume, member: Uint8Array, list: ArrayLike<number>, frame: Frame, air = 0.8) {
		this.frame = frame;
		this.air = air;
		const { res, lo, n } = volume, m = rotate(frame.rotation), { pivot } = frame;
		this.res = res;
		const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
		const row = n[0], slab = n[0] * n[1];
		for (let k = 0; k < list.length; k++) {
			const i = list[k];
			const p = [(i % row) + 0.5, (Math.floor(i / row) % n[1]) + 0.5, Math.floor(i / slab) + 0.5].map((v, a) => v / res + lo[a] - pivot[a]);
			for (let a = 0; a < 3; a++) {
				const v = m[a] * p[0] + m[a + 4] * p[1] + m[a + 8] * p[2] + pivot[a];
				if (v < min[a]) min[a] = v;
				if (v > max[a]) max[a] = v;
			}
		}
		const span = [min.map((v) => Math.round(v - 0.25 / res)), max.map((v) => Math.round(v + 0.25 / res))];
		this.lo = min.map((v) => Math.floor(v) - 2) as Vec3;
		this.n = max.map((v, a) => (Math.ceil(v) + 2 - this.lo[a]) * res) as Vec3;
		const [nx, ny, nz] = this.n;
		this.span = span.map((corner) => corner.map((v, a) => (v - this.lo[a]) * res)) as [Vec3, Vec3];
		this.kind = new Uint8Array(nx * ny * nz);
		this.cover = new Uint8Array(nx * ny * nz);
		this.#sums = new Float64Array((nx + 1) * (ny + 1) * (nz + 1));
		let own = 0;
		for (let z = 0, at = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, at++) {
			const a = (x + 0.5) / res + this.lo[0] - pivot[0], b = (y + 0.5) / res + this.lo[1] - pivot[1], c = (z + 0.5) / res + this.lo[2] - pivot[2];
			const gx = Math.floor((m[0] * a + m[1] * b + m[2] * c + pivot[0] - lo[0]) * res), gy = Math.floor((m[4] * a + m[5] * b + m[6] * c + pivot[1] - lo[1]) * res), gz = Math.floor((m[8] * a + m[9] * b + m[10] * c + pivot[2] - lo[2]) * res);
			if (gx < 0 || gy < 0 || gz < 0 || gx >= n[0] || gy >= n[1] || gz >= n[2]) continue;
			const i = gz * slab + gy * row + gx, solid = volume.solid[i];
			if (!solid) continue;
			this.kind[at] = member[i] ? solid : 3;
			if (member[i]) own++;
		}
		this.own = own / res ** 3;
		this.refresh();
	}

	/** Totals over all boxes from the low corner, so that any box costs eight lookups. */
	refresh(): void {
		const [nx, ny, nz] = this.n, sums = this.#sums, w = nx + 1, s = w * (ny + 1);
		const worth = [-this.air, 1, THIN, -OTHER].map((v) => v / this.res ** 3), far = this.reaching ? this.#far() : null;
		for (let z = 0, at = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
			let line = 0;
			for (let x = 0; x < nx; x++, at++) {
				if (!this.cover[at]) line += far && far[at] ? worth[this.kind[at]] * Math.min(3, 1 + (far[at] - 1) * 0.45 / this.res) : worth[this.kind[at]];
				const i = (z + 1) * s + (y + 1) * w + x + 1;
				sums[i] = line + sums[i - w] + sums[i - s] - sums[i - w - s];
			}
		}
	}
	/** Layers between an open cell and what is covered. The tip of an ear says more than its root. */
	#far(): Uint8Array | null {
		const { kind, cover } = this, [nx, ny] = this.n, steps = [1, -1, nx, -nx, nx * ny, -nx * ny];
		let front: number[] = [];
		for (let i = 0; i < kind.length; i++) if (cover[i]) for (const s of steps) if (!cover[i + s] && (kind[i + s] === 1 || kind[i + s] === 2)) front.push(i + s);
		if (!front.length) return null;
		const out = new Uint8Array(kind.length);
		for (let layer = 1; front.length && layer < 255; layer++) {
			const next: number[] = [];
			for (const i of front) {
				if (out[i] || cover[i]) continue;
				out[i] = layer;
				for (const s of steps) if (!out[i + s] && (kind[i + s] === 1 || kind[i + s] === 2)) next.push(i + s);
			}
			front = next;
		}
		return out;
	}
	/** Worth of a box in cells. */
	sum(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
		const [nx, ny, nz] = this.n, w = nx + 1, s = w * (ny + 1), v = this.#sums;
		// What reaches out of the field is air.
		const cx0 = clamp(x0, nx), cy0 = clamp(y0, ny), cz0 = clamp(z0, nz), cx1 = clamp(x1, nx), cy1 = clamp(y1, ny), cz1 = clamp(z1, nz);
		const inside = (cx1 - cx0) * (cy1 - cy0) * (cz1 - cz0), all = (x1 - x0) * (y1 - y0) * (z1 - z0);
		const a = cz1 * s, b = cz0 * s, c = cy1 * w, d = cy0 * w;
		return v[a + c + cx1] - v[a + c + cx0] - v[a + d + cx1] + v[a + d + cx0] - v[b + c + cx1] + v[b + c + cx0] + v[b + d + cx1] - v[b + d + cx0] - ((all - inside) * this.air) / this.res ** 3;
	}
	toCells(box: Box): Vec3[] {
		const from = box.from.map((v, a) => Math.round((v - this.lo[a]) * this.res)) as Vec3;
		return [from, from.map((v, a) => v + Math.round(box.size[a] * this.res)) as Vec3];
	}
	/** Marks (or frees) what a box covers. */
	stamp(box: Box, by: 1 | -1, middle: number | null): void {
		for (const one of both(box, middle)) {
			const [a, b] = this.toCells(one), [nx, ny, nz] = this.n;
			for (let z = Math.max(0, a[2]); z < Math.min(nz, b[2]); z++) for (let y = Math.max(0, a[1]); y < Math.min(ny, b[1]); y++) for (let x = Math.max(0, a[0]); x < Math.min(nx, b[0]); x++) this.cover[(z * ny + y) * nx + x] += by;
		}
	}
	/** Own cells no box covers, in px cubed, and how much air all boxes take in. */
	rest(): { missed: number; air: number } {
		let missed = 0, air = 0;
		for (let i = 0; i < this.kind.length; i++) {
			if (this.cover[i]) air += this.kind[i] ? 0 : 1;
			else if (this.kind[i] === 1 || this.kind[i] === 2) missed++;
		}
		return { missed: missed / this.res ** 3, air: air / this.res ** 3 };
	}
}
const clamp = (v: number, n: number) => (v < 0 ? 0 : v > n ? n : v);

export function both(box: Box, middle: number | null): Box[] {
	return box.pair && middle !== null ? [box, { from: [2 * middle - box.from[0] - box.size[0], box.from[1], box.from[2]], size: box.size }] : [box];
}

/** Area where faces of two boxes lie in one plane and look the same way: they would flicker. */
export function clash(a: Box, b: Box): number {
	let area = 0;
	for (let k = 0; k < 3; k++) {
		const [p, q] = [(k + 1) % 3, (k + 2) % 3];
		const w = Math.min(a.from[p] + a.size[p], b.from[p] + b.size[p]) - Math.max(a.from[p], b.from[p]);
		const h = Math.min(a.from[q] + a.size[q], b.from[q] + b.size[q]) - Math.max(a.from[q], b.from[q]);
		if (w <= 0.01 || h <= 0.01) continue;
		if (Math.abs(a.from[k] - b.from[k]) < 0.05) area += w * h;
		if (Math.abs(a.from[k] + a.size[k] - b.from[k] - b.size[k]) < 0.05) area += w * h;
	}
	return area;
}

type Cells = [x: number, y: number, z: number, w: number, h: number, d: number];
interface Mode {
	middle: number | null;
	/** 'middle': centred on the middle plane. 'pair': left of it, with a twin. */
	kind: 'free' | 'middle' | 'pair';
}

/** Moves the sides of a box until nothing gets better. Sides stay whole pixels, corners on whole or half ones. */
function climb(field: Field, start: Cells, mode: Mode, others: Box[]): { box: Box; score: number } | null {
	const { res, lo } = field, half = res / 2;
	const plane = mode.middle === null ? 0 : Math.round((mode.middle - lo[0]) * res);
	const at = (c: Cells): Box => ({ from: [c[0] / res + lo[0], c[1] / res + lo[1], c[2] / res + lo[2]], size: [c[3] / res, c[4] / res, c[5] / res], ...(mode.kind === 'pair' ? { pair: true } : {}) });
	const settle = (c: Cells): Cells => {
		const out = c.slice() as Cells;
		for (let k = 0; k < 3; k++) {
			out[k + 3] = Math.max(res, Math.round(out[k + 3] / res) * res);
			out[k] = Math.round(out[k] / half) * half;
		}
		if (mode.kind === 'middle') out[0] = plane - out[3] / 2;
		if (mode.kind === 'pair' && out[0] + out[3] > plane) out[0] = plane - out[3];
		return out;
	};
	const score = (c: Cells): number => {
		let s = field.sum(c[0], c[1], c[2], c[0] + c[3], c[1] + c[4], c[2] + c[5]);
		if (mode.kind === 'pair') s += field.sum(2 * plane - c[0] - c[3], c[1], c[2], 2 * plane - c[0], c[1] + c[4], c[2] + c[5]);
		if (others.length) {
			const box = at(c);
			for (const other of others) s -= clash(box, other) * 0.7;
		}
		// Whole numbers are easier to read and to paint.
		for (const k of [1, 2]) if (c[k] % res) s -= 0.15;
		return s;
	};
	let best = settle(start), value = score(best);
	const px = res;
	for (let round = 0; round < 200; round++) {
		let next: Cells | null = null, top = value + 1e-6;
		const attempt = (c: Cells) => {
			if (c[3] < px || c[4] < px || c[5] < px) return;
			const tidy = settle(c), s = score(tidy);
			if (s > top) (top = s), (next = tidy);
		};
		for (let k = 0; k < 3; k++) for (const by of [px, 2 * px, 4 * px, -px, -2 * px]) {
			const far = best.slice() as Cells, near = best.slice() as Cells, wide = best.slice() as Cells;
			far[k + 3] += by;
			near[k] -= by;
			near[k + 3] += by;
			wide[k] -= by / 2;
			wide[k + 3] += by;
			attempt(far);
			attempt(near);
			attempt(wide);
		}
		// Right through the part and out on the other side: a rim, a belt, a foot plate.
		for (let k = 0; k < 3; k++) {
			const through = best.slice() as Cells, even = best.slice() as Cells, [a, b] = [field.span[0][k], field.span[1][k]];
			through[k] = a;
			through[k + 3] = b - a;
			attempt(through);
			const start = Math.min(best[k], a + b - best[k] - best[k + 3]);
			even[k] = start;
			even[k + 3] = a + b - 2 * start;
			attempt(even);
		}
		for (let k = 0; k < 3; k++) for (const by of [half, -half, px, -px]) {
			const moved = best.slice() as Cells;
			moved[k] += by;
			attempt(moved);
		}
		if (!next) break;
		best = next;
		value = top;
	}
	return { box: at(best), score: value };
}

/** Places to start from: the middles of the thickest spots that are still uncovered, and what surrounds each loose rest. */
function seeds(field: Field, most: number): Cells[] {
	const { n, kind, cover } = field, [nx, ny] = n, open = new Uint8Array(kind.length);
	let any = false;
	const lo = [Infinity, Infinity, Infinity], hi = [-1, -1, -1];
	for (let i = 0; i < kind.length; i++) {
		if (cover[i] || (kind[i] !== 1 && kind[i] !== 2)) continue;
		open[i] = 1;
		any = true;
		const p = [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))];
		for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k]));
	}
	if (!any) return [];
	const out: Cells[] = [[lo[0], lo[1], lo[2], hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1]];
	const depth = depthOf({ n, lo: field.lo, res: field.res }, open), order: number[] = [];
	for (let i = 0; i < depth.length; i++) if (depth[i]) order.push(i);
	order.sort((a, b) => depth[b] - depth[a]);
	const taken: [number, number, number, number][] = [];
	for (const i of order) {
		const x = i % nx, y = Math.floor(i / nx) % ny, z = Math.floor(i / (nx * ny)), r = depth[i];
		if (taken.some(([a, b, c, d]) => Math.max(Math.abs(x - a), Math.abs(y - b), Math.abs(z - c)) < d)) continue;
		taken.push([x, y, z, Math.max(2 * r, field.res)]);
		out.push([x - r + 1, y - r + 1, z - r + 1, 2 * r - 1, 2 * r - 1, 2 * r - 1]);
		if (out.length >= most) break;
	}
	return out;
}

/** What a new box adds: uncovered shape inside it, and how far that lies from everything covered so far. */
function measure(field: Field, box: Box, middle: number | null): { gain: number; reach: number } {
	const [nx, ny] = field.n, near = new Set<number>(), fresh: number[] = [];
	for (const one of both(box, middle)) {
		const [a, b] = field.toCells(one);
		for (let z = Math.max(0, a[2]); z < Math.min(field.n[2], b[2]); z++) for (let y = Math.max(0, a[1]); y < Math.min(ny, b[1]); y++) for (let x = Math.max(0, a[0]); x < Math.min(nx, b[0]); x++) {
			const i = (z * ny + y) * nx + x;
			if (!field.cover[i] && (field.kind[i] === 1 || field.kind[i] === 2)) fresh.push(i);
		}
		if (!box.pair) break;
	}
	const gain = fresh.length / field.res ** 3;
	if (!fresh.length) return { gain: 0, reach: 0 };
	// Peel the new cells from the covered side and count the layers.
	const left = new Set(fresh), steps = [1, -1, nx, -nx, nx * ny, -nx * ny];
	let front = fresh.filter((i) => steps.some((s) => field.cover[i + s] || field.kind[i + s] === 3)), layers = 0, depth = 0, seen = 0;
	if (!front.length) return { gain, reach: Math.max(...box.size) };
	while (front.length) {
		layers++;
		seen += front.length;
		depth += front.length * (layers - 0.5);
		const next: number[] = [];
		for (const i of front) left.delete(i);
		for (const i of front) for (const s of steps) if (left.has(i + s) && !near.has(i + s)) near.add(i + s), next.push(i + s);
		front = next;
	}
	// The thickness of an even layer would have the same mean.
	return { gain, reach: (2 * depth) / seen / field.res };
}
/** A small thing that sticks out far says more about a shape than a large flat bulge. */
export const weigh = ({ gain, reach }: Pick<Fitted, 'gain' | 'reach'>) => gain * Math.min(reach, 8) ** 1.5;

/** Pixels of air to the nearest of the others. */
const gapTo = (box: Box, others: Box[]) => Math.min(...others.map((other) => Math.max(...box.from.map((v, k) => Math.max(other.from[k] - v - box.size[k], v - other.from[k] - other.size[k], 0)))));

/** The best next box for what is still uncovered. */
export function nextBox(field: Field, options: FitOptions, done: Box[]): (Fitted & { score: number }) | null {
	const { middle } = options;
	const others = [...done.flatMap((box) => both(box, middle)), ...(options.beside ?? [])];
	const modes: Mode[] = middle === null ? [{ middle, kind: 'free' }] : [{ middle, kind: 'middle' }, { middle, kind: 'pair' }];
	const first = !done.length;
	let best: (Fitted & { score: number }) | null = null, top = -Infinity;
	for (const seed of seeds(field, first ? 6 : 12)) for (const mode of modes) {
		const found = climb(field, seed, mode, others);
		if (!found || found.score <= 0) continue;
		// Only what comes after the first is asked how much it adds. The first is asked thousands of times.
		const added = first ? { gain: found.score, reach: Math.max(...found.box.size) } : measure(field, found.box, middle);
		// The first one is the mass of the part. After that whatever sticks out most.
		const loose = first ? 0 : gapTo(found.box, others.slice(0, others.length - (options.beside?.length ?? 0)));
		if (loose > 2) continue;
		const value = first ? found.score : (loose > 0.5 ? 0.4 : 1) * weigh(added) * Math.min(1, found.score / Math.max(added.gain, 1e-6) + 0.25);
		// Flatter than a pixel is paint.
		if (!first && added.reach < (options.flat ?? 0.95)) continue;
		if (value > top) (top = value), (best = { ...found.box, ...added, score: found.score });
	}
	return best;
}

/** The mass of a part has to be right. An ear or a claw may be a little too large, or it would not be there at all. */
function price(field: Field, options: FitOptions, index: number): void {
	field.air = index ? 0.65 : (options.air ?? 0.8);
	field.reaching = index > 0;
	field.refresh();
}

/** Each box once more, now that the others are there. */
export function settle(field: Field, boxes: Box[], options: FitOptions, rounds = 3): Box[] {
	const { middle } = options, out = boxes.slice();
	for (let round = 0; round < rounds; round++) {
		let moved = false;
		for (let i = 0; i < out.length; i++) {
			const old = out[i];
			field.stamp(old, -1, middle);
			price(field, options, i);
			const others = [...out.filter((_, k) => k !== i).flatMap((box) => both(box, middle)), ...(options.beside ?? [])];
			const [from, to] = field.toCells(old);
			const kind = middle === null ? 'free' : old.pair ? 'pair' : 'middle';
			const found = climb(field, [...from, to[0] - from[0], to[1] - from[1], to[2] - from[2]] as Cells, { middle, kind }, others);
			if (found) {
				moved ||= found.box.from.some((v, k) => v !== old.from[k]) || found.box.size.some((v, k) => v !== old.size[k]);
				out[i] = found.box;
			}
			field.stamp(out[i], 1, middle);
		}
		field.refresh();
		if (!moved) break;
	}
	return out;
}

/** A pair that meets in the middle is one box. */
export function closePairs<T extends Box>(boxes: T[], middle: number | null): T[] {
	return boxes.map((box) => (box.pair && middle !== null && Math.abs(box.from[0] + box.size[0] - middle) < 0.01 ? { ...box, pair: false, size: [box.size[0] * 2, box.size[1], box.size[2]] as Vec3 } : box));
}

/** Few boxes for one part, the most important first. */
export function fitBoxes(field: Field, options: FitOptions): Fitted[] {
	const out: Fitted[] = [];
	while (out.length < options.most) {
		price(field, options, out.length);
		const next = nextBox(field, options, out);
		if (!next || (out.length && weigh(next) < options.least)) break;
		out.push(next);
		field.stamp(next, 1, options.middle);
		field.refresh();
	}
	return out;
}
