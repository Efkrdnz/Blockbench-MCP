import { rotation as rotate, type Vec3 } from '@bbmcp/contract';
import { mainAxes } from './stage.ts';
import { Field, isStraight, nextBox, straight, type Box, type FitOptions, type Frame } from './fit.ts';
import type { Volume } from './volume.ts';

/** Which angles a cube may have in the target. */
export interface Turning {
	/** Allowed angles, or null for any (in steps of 2.5 degrees). */
	angles: number[] | null;
	singleAxis: boolean;
}

export interface Shape {
	mean: Vec3;
	/** Longest first, as unit vectors. */
	axes: Vec3[];
	/** Extent along these axes, px. */
	extent: Vec3;
	/** Cubic px. */
	volume: number;
	/** Mean thickness across its flat side, px. */
	thick: number;
	min: Vec3;
	max: Vec3;
	/** Middles of its cells, x, y, z. */
	points: Float64Array;
}

/** Thinner than a pixel and wide: a plane says it better than a plate. */
export const isSheet = ({ thick, extent }: Shape) => thick < 0.85 && extent[1] >= 3 * thick && extent[1] >= 2.5;

export function pointOf(volume: Volume, i: number): Vec3 {
	const { n, res, lo } = volume;
	return [((i % n[0]) + 0.5) / res + lo[0], ((Math.floor(i / n[0]) % n[1]) + 0.5) / res + lo[1], (Math.floor(i / (n[0] * n[1])) + 0.5) / res + lo[2]];
}
export function shapeOf(volume: Volume, list: ArrayLike<number>): Shape {
	const points = new Float64Array(list.length * 3);
	const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
	for (let k = 0; k < list.length; k++) {
		const p = pointOf(volume, list[k]);
		for (let a = 0; a < 3; a++) {
			points[k * 3 + a] = p[a];
			min[a] = Math.min(min[a], p[a] - 0.5 / volume.res);
			max[a] = Math.max(max[a], p[a] + 0.5 / volume.res);
		}
	}
	const { mean, axes } = mainAxes(points), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
	for (let k = 0; k < list.length; k++) for (let a = 0; a < 3; a++) {
		const v = axes[a][0] * points[k * 3] + axes[a][1] * points[k * 3 + 1] + axes[a][2] * points[k * 3 + 2];
		lo[a] = Math.min(lo[a], v);
		hi[a] = Math.max(hi[a], v);
	}
	const extent = hi.map((v, a) => v - lo[a] + 1 / volume.res) as Vec3;
	// Seen flat on, how many pixels does it cover?
	const shadow = new Set<number>();
	for (let k = 0; k < list.length; k++) {
		const u = axes[0][0] * points[k * 3] + axes[0][1] * points[k * 3 + 1] + axes[0][2] * points[k * 3 + 2], v = axes[1][0] * points[k * 3] + axes[1][1] * points[k * 3 + 1] + axes[1][2] * points[k * 3 + 2];
		shadow.add(Math.floor((u - lo[0]) * volume.res) * 65536 + Math.floor((v - lo[1]) * volume.res));
	}
	const cubic = list.length / volume.res ** 3;
	return { mean, axes, extent, volume: cubic, thick: cubic / (shadow.size / volume.res ** 2 || 1), min, max, points };
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const DEGREES = 180 / Math.PI;

/** Angles (x first, then y, then z) for a rotation given by where the three axes go. */
export function anglesOf(columns: readonly Vec3[]): Vec3 {
	const [x, y, z] = columns;
	const b = Math.asin(Math.max(-1, Math.min(1, -x[2])));
	if (Math.abs(x[2]) > 0.99999) return [0, b * DEGREES, Math.atan2(-y[0], y[1]) * DEGREES];
	return [Math.atan2(y[2], z[2]) * DEGREES, b * DEGREES, Math.atan2(x[1], x[0]) * DEGREES];
}
/** Smallest turn that brings the axes of a shape onto the axes of the model. `roll`: also its flat side. */
export function axesToAngles(axes: readonly Vec3[], roll: boolean): Vec3 {
	const long = axes[0], home = [0, 1, 2].reduce((a, b) => (Math.abs(long[b]) > Math.abs(long[a]) + 1e-6 ? b : a));
	const l = (long[home] < 0 ? long.map((v) => -v) : long) as Vec3;
	const columns: Vec3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
	columns[home] = l;
	const [p, q] = [(home + 1) % 3, (home + 2) % 3];
	if (roll) {
		const wide = axes[1], to = Math.abs(wide[p]) >= Math.abs(wide[q]) ? p : q;
		const w = (wide[to] < 0 ? wide.map((v) => -v) : wide) as Vec3;
		columns[to] = w;
		if (to === p) columns[q] = cross(l, w);
		else columns[p] = cross(w, l);
	} else {
		// The shortest way: turn about the line across both.
		const from: Vec3 = [0, 0, 0];
		from[home] = 1;
		const axis = cross(from, l), s = Math.hypot(...axis), c = dot(from, l);
		if (s < 1e-6) return [0, 0, 0];
		const u = axis.map((v) => v / s) as Vec3;
		for (const k of [0, 1, 2]) {
			const e: Vec3 = [0, 0, 0];
			e[k] = 1;
			const out = cross(u, e), along = dot(u, e) * (1 - c);
			columns[k] = e.map((v, i) => v * c + out[i] * s + u[i] * along) as Vec3;
		}
	}
	return anglesOf(columns);
}

const roundTo = (v: number, step: number) => Math.round(v / step) * step || 0;
export function allowed(angles: Vec3, turning: Turning): Vec3 {
	if (!turning.angles) return angles.map((a) => roundTo(a, 2.5)) as Vec3;
	return angles.map((a) => turning.angles!.reduce((p, q) => (Math.abs(q - a) < Math.abs(p - a) ? q : p))) as Vec3;
}

export interface Seat {
	frame: Frame;
	field: Field;
	/** Worth of the one best box: the shape it covers minus the air it takes in, px cubed. */
	score: number;
	box: Box | null;
}
/** Tries the part straight and turned along its own axes, and keeps turned only when it is clearly better. */
export function seat(volume: Volume, member: Uint8Array, list: ArrayLike<number>, shape: Shape, turning: Turning, options: Pick<FitOptions, 'middle' | 'air'> & { quick?: boolean; margin?: number; along?: Vec3 }): Seat {
	const pivot = shape.mean.map((v, a) => (a === 0 && options.middle !== null ? options.middle : roundTo(v, 0.5))) as Vec3;
	const tried = new Map<string, Seat>();
	const attempt = (rotation: Vec3): Seat => {
		const key = rotation.join();
		const known = tried.get(key);
		if (known) return known;
		const frame = rotation.every((v) => !v) ? straight : { pivot, rotation };
		const field = new Field(volume, member, list, frame, options.air);
		const box = nextBox(field, { most: 1, least: 0, middle: options.middle }, []);
		const out: Seat = { frame, field, box, score: box?.score ?? -Infinity };
		tried.set(key, out);
		return out;
	};
	const plain = attempt([0, 0, 0]);
	const [a, b, c] = shape.extent, axes = options.along ? [options.along, shape.axes[1], shape.axes[2]] : shape.axes;
	if (a / Math.max(b, 0.5) < 1.3 && b / Math.max(c, 0.5) < 1.5) return plain;
	const wanted: Vec3[] = [];
	if (options.middle !== null) {
		// The same left and right: it can only nod.
		const flat = axes.map((v): Vec3 => [0, v[1], v[2]]).sort((p, q) => Math.hypot(...q) - Math.hypot(...p))[0], tilt = Math.atan2(flat[1], -flat[2]) * DEGREES;
		const near = ((((tilt + 45) % 90) + 90) % 90) - 45;
		wanted.push([near, 0, 0]);
	} else {
		if (a / Math.max(b, 0.5) >= 1.3) wanted.push(axesToAngles(axes, false));
		if (b / Math.max(c, 0.5) >= 1.4) wanted.push(axesToAngles(axes, true));
	}
	let best = plain;
	const margin = Math.max(1, (options.margin ?? 0.06) * shape.volume);
	const consider = (angles: Vec3) => {
		const rotation = allowed(angles, turning);
		if (rotation.every((v) => !v)) return;
		if (turning.singleAxis && rotation.filter((v) => v).length > 1) return;
		const found = attempt(rotation);
		if (found.score > (isStraight(best.frame) ? plain.score + margin : best.score + 0.01)) best = found;
	};
	for (const angles of wanted) {
		if (turning.singleAxis) {
			for (const k of [0, 1, 2]) consider([0, 1, 2].map((i) => (i === k ? angles[i] : 0)) as Vec3);
			const [l] = axes;
			// Seen along each axis the long side has an angle of its own.
			for (const k of options.middle !== null ? [0] : [0, 1, 2]) {
				const [p, q] = [(k + 1) % 3, (k + 2) % 3], tilt = Math.atan2(l[q], l[p]) * DEGREES, near = ((((tilt + 45) % 90) + 90) % 90) - 45;
				consider([0, 1, 2].map((i) => (i === k ? near : 0)) as Vec3);
			}
		} else consider(angles);
	}
	if (options.quick || isStraight(best.frame) || turning.angles) return best;
	for (const step of [10, 5, 2.5]) for (let go = true; go; ) {
		go = false;
		for (const k of options.middle !== null ? [0] : [0, 1, 2]) for (const sign of [1, -1]) {
			const before = best;
			consider(best.frame.rotation.map((v, i) => (i === k ? v + sign * step : v)) as Vec3);
			go ||= best !== before;
		}
		if (tried.size > 40) break;
	}
	return best;
}
/** Where the axes of a frame point in the model. */
export function columnsOf(rotation: Vec3): Vec3[] {
	const m = rotate(rotation);
	return [0, 1, 2].map((c) => [m[c], m[c + 4], m[c + 8]] as Vec3);
}
