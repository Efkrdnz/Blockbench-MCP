import type { Cube, Vec3 } from '@bbmcp/contract';
import { pick, toothAt, type Form, type Plot } from './form.ts';
import type { Side } from './side.ts';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const plus = (a: Vec3, d: Vec3, k: number): Vec3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(v: Vec3): Vec3 {
	const length = Math.hypot(...v) || 1;
	return [v[0] / length, v[1] / length, v[2] / length];
}
const TOWARDS: Record<Side, Vec3> = { front: [0, 0, -1], back: [0, 0, 1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0] };

/** Where a pixel lies on a long part such as a tusk or a blade, however many cubes it is made of. */
export interface Place {
	/** Pixels from the root, along the part. */
	root: number;
	/** 0 at the root, 1 at the tip. */
	t: number;
	/** Pixels to the cutting or upper border and to the back, on this face. */
	edge: number;
	back: number;
	/** The face is itself the edge, the back, or one of the broad sides. */
	on: 'edge' | 'back' | 'flank';
}

/** A tooth, horn, blade or branch: several cubes in a row that are drawn as one thing. */
export class Limb {
	readonly #form: Form;
	readonly #only: ReadonlySet<string>;
	/** From the root to the tip. */
	readonly #axis: Vec3;
	readonly #low: number;
	readonly #length: number;
	readonly #edge: Vec3;

	constructor(form: Form, cubes: readonly Cube[], edge?: Side) {
		this.#form = form;
		this.#only = new Set(cubes.map((cube) => cube.uuid));
		const corners = [...new Set(cubes)].map((cube) => form.corners(cube));
		const points = corners.flat();
		let axis: Vec3 = [0, 1, 0], best = -1;
		for (const a of points) for (const b of points) {
			const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], length = Math.hypot(...d);
			if (length > best) [best, axis] = [length, d];
		}
		// The diagonal of a thick part leans. Its longest side does not.
		if (corners.length === 1) axis = best < 9 ? [0, 1, 0] : longest(corners[0]);
		axis = unit(axis);
		const along = points.map((p) => dot(p, axis));
		const [low, high] = [Math.min(...along), Math.max(...along)];
		// The root is where it grows out of something else. Free on both ends: the lower one.
		const others = (end: number) => {
			let count = 0;
			for (const cube of form.others(this.#only)) for (const p of form.corners(cube)) count += Number(Math.abs(dot(p, axis) - end) < (high - low) * 0.35 && points.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 5));
			return count;
		};
		const [a, b] = [others(low), others(high)];
		const turned = b > a || (a === b && axis[1] < 0);
		this.#axis = turned ? [-axis[0], -axis[1], -axis[2]] : axis;
		this.#low = turned ? -high : low;
		this.#length = high - low;
		this.#edge = TOWARDS[edge ?? (Math.abs(axis[1]) > 0.8 ? 'front' : 'top')];
	}
	/** For one face: its own direction along the part, bent with it. */
	on(plot: Plot): (x: number, y: number) => Place {
		const step = 1 / plot.density;
		const along = Math.abs(dot(plot.right, this.#axis)) > Math.abs(dot(plot.up, this.#axis)) ? plot.right : plot.up;
		let across = unit(cross(along, plot.out));
		if (dot(across, this.#edge) < 0) across = [-across[0], -across[1], -across[2]];
		const facing = dot(plot.out, this.#edge);
		const on = Math.abs(facing) > 0.65 ? (facing > 0 ? 'edge' : 'back') : 'flank';
		const reach = (point: Vec3, direction: Vec3) => {
			for (let k = 1; k <= 24; k++) if (!this.#form.inside(plus(point, direction, k * step), this.#only)) return k - 1;
			return 24;
		};
		const back: Vec3 = [-across[0], -across[1], -across[2]];
		return (x, y) => {
			const at = plot.world(x, y), within = plus(at, plot.out, -0.3 * step);
			const root = Math.max(0, dot(at, this.#axis) - this.#low);
			return { root: root * plot.density, t: root / (this.#length || 1), edge: reach(within, across), back: reach(within, back), on };
		};
	}
}
function longest(corners: readonly Vec3[]): Vec3 {
	// Corner order x-y-z bits: neighbours of corner 0 are 4, 2 and 1.
	return [4, 2, 1].map((i): Vec3 => [corners[i][0] - corners[0][0], corners[i][1] - corners[0][1], corners[i][2] - corners[0][2]]).reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) + 0.01 ? b : a));
}

/** Broken lines that follow the part: long runs, short gaps. */
const RUNS = '1111111001111111111011111000011111111';
const runs = (at: number) => pick(RUNS, Math.floor(at)) === '1';

/** Tooth, tusk, claw, horn: stained root with a ragged border, light edge, shaded back, growth lines that follow the bend. */
export function hornMarks({ root, t, edge, back, on }: Place, seed: number, calm = false): number {
	// A stub such as a pommel has no room for a root: only the seam is stained.
	const short = t > 0 && root / t < 8;
	if (short) return root < 1 ? -1 : 0;
	const width = edge + back + 1;
	const lane = on === 'flank' ? back : edge + 5;
	// The stain creeps up between the growth lines.
	const length = t > 0 ? root / t : 0, size = Math.min(1.4, Math.max(0.6, length / 20));
	const stain = root / size - toothAt(lane * 3 + seed) * 1.5;
	const dark = stain < 1.2 ? -2 : stain < 3 ? -1 : 0;
	let step = 0;
	if (on === 'edge') step = 1;
	else if (on === 'back') step = -1 + Number(width > 2 && edge > 0 && back > 0 && runs(root + seed));
	else if (width > 1) {
		if (edge === 0) step = 1;
		else if (back === 0) step = -1;
		else if (!calm && width > 3 && back === Math.round(width * 0.4) && runs(root + seed + 4)) step = -1;
		else if (!calm && width > 5 && back === Math.round(width * 0.7) && !runs(root + seed)) step = -1;
	}
	if (t > 0.86 && step >= 0) step += 1;
	return dark + (dark < -1 ? Math.min(0, step) : step);
}

/** Forged blade: bright ground edge, a dark line where the grind ends, a fuller, one nick. */
export function bladeMarks({ root, t, edge, back, on }: Place, seed: number): number {
	const width = edge + back + 1;
	if (on === 'edge') return Math.round(root) === 7 + (seed % 5) ? 0 : 2;
	if (on === 'back') return runs(root + seed) ? 0 : -1;
	if (width === 1) return t > 0.5 ? 1 : 0;
	if (edge === 0) return Math.round(root) === 7 + (seed % 5) ? 0 : 2;
	if (edge === 1 && width > 2) return width > 4 ? 1 : -1;
	if (edge === 2 && width > 4) return -1;
	if (back === 0) return -1;
	if (width > 6 && back === 2 && t < 0.72) return -1;
	if (width > 6 && back === 3 && t < 0.72) return 1;
	// One glint across the flat.
	const k = Math.floor(root + back) % 23;
	return k === 9 || k === 10 ? 1 : 0;
}
