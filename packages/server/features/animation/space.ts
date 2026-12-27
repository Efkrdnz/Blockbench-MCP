import { add, apply, multiply, negate, rotation, scaling, subtract, translation, type Bone, type Cube, type Matrix, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';

/** What a clip adds to the rest pose of one bone. */
export interface Offset {
	rotation: Vec3;
	position: Vec3;
	scale: Vec3;
}
export const still = (): Offset => ({ rotation: [0, 0, 0], position: [0, 0, 0], scale: [1, 1, 1] });
export type Pose = (bone: Ref) => Offset | undefined;

const DEG = 180 / Math.PI;
const clamp = (v: number) => Math.min(1, Math.max(-1, v));

export function invert(m: Matrix): Matrix {
	const [a, b, c, , d, e, f, , g, h, i] = m;
	const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
	const det = a * A + b * B + c * C || 1e-9;
	const r: Matrix = [A / det, (c * h - b * i) / det, (b * f - c * e) / det, 0, B / det, (a * i - c * g) / det, (c * d - a * f) / det, 0, C / det, (b * g - a * h) / det, (a * e - b * d) / det, 0];
	const t = apply(r, [m[3], m[7], m[11]]);
	[r[3], r[7], r[11]] = negate(t);
	return r;
}
export const turnOnly = (m: Matrix): Matrix => [m[0], m[1], m[2], 0, m[4], m[5], m[6], 0, m[8], m[9], m[10], 0];
export const direction = (m: Matrix, v: Vec3): Vec3 => apply(turnOnly(m), v);

/** Angles in degrees of a pure rotation, in the order the format uses. */
export function anglesOf(m: Matrix, order: 'XYZ' | 'ZYX'): Vec3 {
	if (order === 'ZYX') return [Math.atan2(m[9], m[10]) * DEG, Math.asin(clamp(-m[8])) * DEG, Math.atan2(m[4], m[0]) * DEG];
	return [Math.atan2(-m[6], m[10]) * DEG, Math.asin(clamp(m[2])) * DEG, Math.atan2(-m[1], m[0]) * DEG];
}

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const times = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** Turn around an axis, radians. */
export function around(axis: Vec3, angle: number): Matrix {
	const l = length(axis);
	if (l < 1e-9 || Math.abs(angle) < 1e-9) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
	const [x, y, z] = times(axis, 1 / l), c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
	return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0];
}
/** Shortest turn that brings one direction onto another: axis and angle in radians. */
export function between(from: Vec3, to: Vec3): { axis: Vec3; angle: number } {
	const axis = cross(from, to);
	const angle = Math.atan2(length(axis), dot(from, to));
	return length(axis) < 1e-9 ? { axis: [1, 0, 0], angle: 0 } : { axis, angle };
}
/** Axis and angle of a rotation matrix. */
export function axisAngle(m: Matrix): { axis: Vec3; angle: number } {
	const axis: Vec3 = [m[9] - m[6], m[2] - m[8], m[4] - m[1]];
	return { axis: length(axis) < 1e-9 ? [1, 0, 0] : axis, angle: Math.atan2(length(axis), m[0] + m[5] + m[10] - 1) };
}
export const nearestTurn = (angles: Vec3, near: Vec3): Vec3 => angles.map((v, i) => v - 360 * Math.round((v - near[i]) / 360)) as Vec3;

/** The skeleton, with quick access to what the solvers need. */
export class Rig {
	readonly snapshot: Snapshot;
	readonly bones: Map<Ref, Bone>;
	readonly order: 'XYZ' | 'ZYX';
	constructor(snapshot: Snapshot) {
		this.snapshot = snapshot;
		this.bones = new Map(snapshot.bones.map((bone) => [bone.ref, bone]));
		this.order = snapshot.project.eulerOrder;
	}
	bone(ref: Ref): Bone {
		return this.bones.get(ref)!;
	}
	/** From the parent up to the root. */
	ancestors(ref: Ref): Ref[] {
		const out: Ref[] = [];
		for (let at = this.bone(ref).parent; at; at = this.bones.get(at)?.parent ?? null) out.push(at);
		return out;
	}
	children(ref: Ref): Bone[] {
		return this.snapshot.bones.filter((bone) => bone.parent === ref);
	}
	inside(ref: Ref): Ref[] {
		return this.snapshot.bones.filter((bone) => bone.ref === ref || this.ancestors(bone.ref).includes(ref)).map((bone) => bone.ref);
	}
	cubes(ref: Ref, deep = true): Cube[] {
		const wanted = new Set(deep ? this.inside(ref) : [ref]);
		return this.snapshot.cubes.filter((cube) => cube.visible && cube.parent && wanted.has(cube.parent));
	}
	/** Editor coordinates to the parent's space, the bone's own turn included. */
	local(ref: Ref, offset: Offset = still()): Matrix {
		const { pivot, rotation: rest } = this.bone(ref);
		const own = multiply(multiply(translation(add(pivot, offset.position)), rotation(add(rest, offset.rotation), this.order)), scaling(offset.scale));
		return multiply(own, translation(negate(pivot)));
	}
	world(ref: Ref | null, pose?: Pose): Matrix {
		let out: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
		for (let at = ref; at; at = this.bones.get(at)?.parent ?? null) out = multiply(this.local(at, pose?.(at)), out);
		return out;
	}
	/** Farthest visible point from the pivot: how much a degree of error shows. */
	radius(ref: Ref): number {
		const { pivot } = this.bone(ref);
		return Math.max(2, ...this.cubes(ref).flatMap((cube) => this.corners(cube).map((p) => length(subtract(p, pivot)))));
	}
	/** Corners of a cube in editor coordinates, its own rotation included. */
	corners(cube: Cube): Vec3[] {
		const own = cube.rotation.some(Boolean) ? multiply(multiply(translation(cube.origin), rotation(cube.rotation, this.order)), translation(negate(cube.origin))) : null;
		const out: Vec3[] = [];
		for (let i = 0; i < 8; i++) {
			const p: Vec3 = [i & 4 ? cube.to[0] : cube.from[0], i & 2 ? cube.to[1] : cube.from[1], i & 1 ? cube.to[2] : cube.from[2]];
			out.push(own ? apply(own, p) : p);
		}
		return out;
	}
	/** Offset angles that turn a bone (rest pose included) as `turn` says. */
	offsetFor(ref: Ref, turn: Matrix, near: Vec3 = [0, 0, 0]): Vec3 {
		return nearestTurn(subtract(anglesOf(turn, this.order), this.bone(ref).rotation), near);
	}
	turn(ref: Ref, offset: Offset | undefined): Matrix {
		return rotation(add(this.bone(ref).rotation, offset?.rotation ?? [0, 0, 0]), this.order);
	}
}
