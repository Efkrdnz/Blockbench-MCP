import type { Vec3 } from '@bbmcp/contract';
import { det } from './load/matrix.ts';
import type { Mat4, SourceMesh } from './source.ts';

export type Axis = 'x' | 'y' | 'z';
export type Heading = Axis | `-${Axis}`;
export const HEADINGS = ['x', '-x', 'y', '-y', 'z', '-z'] as const satisfies readonly Heading[];

/** A decoded picture of the file. */
export interface Bitmap {
	width: number;
	height: number;
	data: Uint8Array;
}
export interface Placement {
	/** Axis of the file that points up in the model. */
	up: Heading;
	/** Axis of the file the thing looks along. */
	front: Heading;
	/** Turn it so that its longest side stands upright (or lies along z) and its flat side faces left and right. */
	straighten: 'no' | 'upright' | 'lying';
	/** Pixels of its longest side, or of its height. */
	size: number;
	measure: 'longest' | 'height';
	/** Middle of the model, left to right and front to back. */
	middle: number;
	/** Height its lowest point stands at. Default 0. */
	floor?: number;
}
/** The file standing where the Minecraft model will stand: pixels, y up, front -z, feet on 0. */
export interface Stage {
	mesh: SourceMesh;
	images: (Bitmap | null)[];
	position: Float32Array;
	/** File space to model space. */
	matrix: Mat4;
	min: Vec3;
	max: Vec3;
	/** Model pixels per unit of the file. */
	scale: number;
	/** How well the left half matches the right one, 0..1. Filled in by the volume. */
	middle: number;
}

const unit = (heading: Heading): Vec3 => {
	const v: Vec3 = [0, 0, 0];
	v['xyz'.indexOf(heading.slice(-1))] = heading.startsWith('-') ? -1 : 1;
	return v;
};
export const heading = (axis: Axis, sign: number): Heading => (sign < 0 ? `-${axis}` : axis);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Rows of the rotation that brings the file upright: right (+x), up (+y), back (+z). */
function upright(up: Heading, front: Heading): Vec3[] {
	const y = unit(up), z = unit(front).map((v) => -v) as Vec3;
	return [cross(y, z), y, z];
}

export function setStage(mesh: SourceMesh, images: (Bitmap | null)[], place: Placement): Stage {
	let rows = upright(place.up, place.front);
	if (place.straighten !== 'no') rows = straighten(mesh.position, rows, place.straighten);
	const count = mesh.position.length / 3, position = new Float32Array(count * 3);
	const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
	// Points nobody uses must not count for the size.
	const used = new Uint8Array(count);
	for (const i of mesh.index) used[i] = 1;
	for (let i = 0; i < count; i++) {
		const [x, y, z] = [mesh.position[i * 3], mesh.position[i * 3 + 1], mesh.position[i * 3 + 2]];
		for (let k = 0; k < 3; k++) {
			const v = rows[k][0] * x + rows[k][1] * y + rows[k][2] * z;
			position[i * 3 + k] = v;
			if (!used[i]) continue;
			if (v < min[k]) min[k] = v;
			if (v > max[k]) max[k] = v;
		}
	}
	const extent = max.map((v, k) => v - min[k]);
	const scale = place.size / ((place.measure === 'height' ? extent[1] : Math.max(...extent)) || 1);
	const shift: Vec3 = [place.middle - ((min[0] + max[0]) / 2) * scale, (place.floor ?? 0) - min[1] * scale, place.middle - ((min[2] + max[2]) / 2) * scale];
	for (let i = 0; i < position.length; i++) position[i] = position[i] * scale + shift[i % 3];
	const matrix = new Float64Array(16);
	for (let r = 0; r < 3; r++) {
		for (let c = 0; c < 3; c++) matrix[c * 4 + r] = rows[r][c] * scale;
		matrix[12 + r] = shift[r];
	}
	matrix[15] = 1;
	return { mesh, images, position, matrix, scale, middle: place.middle, min: min.map((v, k) => v * scale + shift[k]) as Vec3, max: max.map((v, k) => v * scale + shift[k]) as Vec3 };
}
/** Moves everything along x, once the middle is known better than from the outer edges. */
export function shiftStage(stage: Stage, by: Vec3): void {
	for (let i = 0; i < stage.position.length; i++) stage.position[i] += by[i % 3];
	for (let k = 0; k < 3; k++) {
		stage.min[k] += by[k];
		stage.max[k] += by[k];
		stage.matrix[12 + k] += by[k];
	}
}

/** Three main directions of a cloud of points, longest first. */
export function mainAxes(points: Float32Array | Float64Array | number[], weight?: ArrayLike<number>): { mean: Vec3; axes: Vec3[]; spread: Vec3 } {
	const mean: Vec3 = [0, 0, 0], m = [0, 0, 0, 0, 0, 0];
	let total = 0;
	const n = points.length / 3;
	for (let i = 0; i < n; i++) {
		const w = weight ? weight[i] : 1;
		total += w;
		for (let k = 0; k < 3; k++) mean[k] += points[i * 3 + k] * w;
	}
	for (let k = 0; k < 3; k++) mean[k] /= total || 1;
	for (let i = 0; i < n; i++) {
		const w = weight ? weight[i] : 1, x = points[i * 3] - mean[0], y = points[i * 3 + 1] - mean[1], z = points[i * 3 + 2] - mean[2];
		m[0] += w * x * x; m[1] += w * x * y; m[2] += w * x * z; m[3] += w * y * y; m[4] += w * y * z; m[5] += w * z * z;
	}
	const { values, vectors } = eigen([[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]]);
	const order = [0, 1, 2].sort((a, b) => values[b] - values[a]);
	return { mean, axes: order.map((i) => vectors[i]), spread: order.map((i) => Math.sqrt(Math.max(0, values[i]) / (total || 1))) as Vec3 };
}
/** Jacobi, symmetric 3x3. */
function eigen(a: number[][]): { values: Vec3; vectors: Vec3[] } {
	const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
	for (let sweep = 0; sweep < 24; sweep++) {
		for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
			if (Math.abs(a[p][q]) < 1e-12) continue;
			const angle = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), c = Math.cos(angle), s = Math.sin(angle);
			for (let k = 0; k < 3; k++) [a[k][p], a[k][q]] = [c * a[k][p] - s * a[k][q], s * a[k][p] + c * a[k][q]];
			for (let k = 0; k < 3; k++) [a[p][k], a[q][k]] = [c * a[p][k] - s * a[q][k], s * a[p][k] + c * a[q][k]];
			for (let k = 0; k < 3; k++) [v[k][p], v[k][q]] = [c * v[k][p] - s * v[k][q], s * v[k][p] + c * v[k][q]];
		}
	}
	return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((i) => [v[0][i], v[1][i], v[2][i]] as Vec3) };
}

/** Long side up (or along z), thin side left to right, keeping whichever ends were up and in front. */
function straighten(points: Float32Array, rows: Vec3[], how: 'upright' | 'lying'): Vec3[] {
	const { axes: [long, wide] } = mainAxes(points);
	const inside = (v: Vec3): Vec3 => rows.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Vec3;
	const flip = (v: Vec3, against: number): Vec3 => (against < 0 ? (v.map((n) => -n) as Vec3) : v);
	if (how === 'upright') {
		// Something that lies on its side has no up in it: then its front end goes up.
		const l = inside(long), y = flip(long, Math.abs(l[1]) > 0.1 ? l[1] : Math.abs(l[0]) > Math.abs(l[2]) ? l[0] : -l[2]);
		const z = flip(wide, inside(wide)[2] || 1);
		return [cross(y, z), y, z];
	}
	const z = flip(long, inside(long)[2] || 1), y = flip(wide, inside(wide)[1] || 1);
	return [cross(y, z), y, z];
}

export function transform(m: Mat4, p: ArrayLike<number>): Vec3 {
	return [0, 1, 2].map((r) => m[r] * p[0] + m[r + 4] * p[1] + m[r + 8] * p[2] + m[r + 12]) as Vec3;
}
export const mirrored = (m: Mat4) => det(m) < 0;
