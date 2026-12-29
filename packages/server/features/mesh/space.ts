import { rotation as rotate, type Matrix, type Vec3 } from '@bbmcp/contract';
import type { Box, Frame } from './fit.ts';
import { pointOf } from './frame.ts';
import type { Volume } from './volume.ts';

export interface Placed {
	frame: Frame;
	box: Box;
}
/** Quick tests against a turned box. */
export class Solid {
	readonly placed: Placed;
	readonly #m: Matrix;
	constructor(placed: Placed) {
		this.placed = placed;
		this.#m = rotate(placed.frame.rotation);
	}
	/** Model point in the coordinates of the box. */
	local(p: ArrayLike<number>): Vec3 {
		const { pivot } = this.placed.frame, m = this.#m, a = p[0] - pivot[0], b = p[1] - pivot[1], c = p[2] - pivot[2];
		return [m[0] * a + m[4] * b + m[8] * c + pivot[0], m[1] * a + m[5] * b + m[9] * c + pivot[1], m[2] * a + m[6] * b + m[10] * c + pivot[2]];
	}
	world(p: ArrayLike<number>): Vec3 {
		const { pivot } = this.placed.frame, m = this.#m, a = p[0] - pivot[0], b = p[1] - pivot[1], c = p[2] - pivot[2];
		return [m[0] * a + m[1] * b + m[2] * c + pivot[0], m[4] * a + m[5] * b + m[6] * c + pivot[1], m[8] * a + m[9] * b + m[10] * c + pivot[2]];
	}
	holds(p: ArrayLike<number>, grow = 0): boolean {
		const { from, size } = this.placed.box, q = this.local(p);
		return q.every((v, k) => v >= from[k] - grow && v <= from[k] + size[k] + grow);
	}
	/** Points spread through the box, `gap` px apart. */
	*points(gap = 0.5): Iterable<Vec3> {
		const { from, size } = this.placed.box, n = size.map((v) => Math.max(1, Math.round(v / gap)));
		for (let z = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++) yield this.world([from[0] + ((x + 0.5) / n[0]) * size[0], from[1] + ((y + 0.5) / n[1]) * size[1], from[2] + ((z + 0.5) / n[2]) * size[2]]);
	}
}

export function solidAt(volume: Volume, p: ArrayLike<number>): number {
	const { n, lo, res } = volume, x = Math.floor((p[0] - lo[0]) * res), y = Math.floor((p[1] - lo[1]) * res), z = Math.floor((p[2] - lo[2]) * res);
	return x < 0 || y < 0 || z < 0 || x >= n[0] || y >= n[1] || z >= n[2] ? 0 : volume.solid[(z * n[1] + y) * n[0] + x];
}
/** What a set of boxes misses of a part and how much air it takes in, px cubed. */
export function errorOf(volume: Volume, cells: ArrayLike<number>, cubes: readonly Placed[]): { missed: number; air: number } {
	const solids = cubes.map((cube) => new Solid(cube));
	let missed = 0, air = 0;
	for (let k = 0; k < cells.length; k++) {
		const p = pointOf(volume, cells[k]);
		if (!solids.some((solid) => solid.holds(p))) missed++;
	}
	solids.forEach((solid, i) => {
		for (const p of solid.points(0.5)) if (!solidAt(volume, p) && !solids.some((other, k) => k < i && other.holds(p))) air++;
	});
	return { missed: missed / volume.res ** 3, air: air / 8 };
}

/** Do two sets of boxes share space, by at least `least` points of a half pixel grid? */
export function meet(a: readonly Placed[], b: readonly Placed[], least = 2): boolean {
	const others = b.map((cube) => new Solid(cube));
	let count = 0;
	for (const cube of a) for (const p of new Solid(cube).points(0.5)) if (others.some((other) => other.holds(p, 0.01)) && ++count >= least) return true;
	return false;
}

/**
 * Makes two parts touch: the one box and side, of either, for which the fewest pixels are enough. False when more than
 * `most` in a row would be needed.
 */
export function reach(part: Placed[], holder: Placed[], most: number): boolean {
	if (!part.length || !holder.length || meet(part, holder)) return true;
	let best: { row: Placed[]; i: number; next: Placed; cost: number } | null = null;
	for (const [row, other] of [[part, holder], [holder, part]]) row.forEach((cube, i) => {
		for (let k = 0; k < 3; k++) for (const sign of [1, -1]) for (let by = 1; by <= most; by++) {
			const cost = by * cube.box.size[(k + 1) % 3] * cube.box.size[(k + 2) % 3] * (1 + by * 0.1);
			if (best && cost >= best.cost) break;
			const next = stretch(cube, k, sign, by);
			if (!meet([next], other)) continue;
			best = { row, i, next, cost };
			break;
		}
	});
	const found = best as { row: Placed[]; i: number; next: Placed } | null;
	if (!found) return false;
	found.row[found.i] = found.next;
	return true;
}
function stretch<T extends Placed>(cube: T, k: number, sign: number, by: number): T {
	const from = [...cube.box.from] as Vec3, size = [...cube.box.size] as Vec3;
	size[k] += by;
	if (sign < 0) from[k] -= by;
	return { ...cube, box: { ...cube.box, from, size } };
}
