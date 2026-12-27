import type { Ref } from './handles.ts';
import { FACES, type Cube, type FaceName, type MotionFrame, type Snapshot, type Vec3 } from './model.ts';

/** Row-major 3x4 affine transform: rotation/scale part and translation. */
export type Matrix = [number, number, number, number, number, number, number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

export function multiply(a: Matrix, b: Matrix): Matrix {
	const out = new Array(12) as Matrix;
	for (let r = 0; r < 3; r++) {
		for (let c = 0; c < 4; c++) {
			out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
		}
	}
	return out;
}
export function apply(m: Matrix, p: Vec3): Vec3 {
	return [
		m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
		m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
		m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
	];
}
export function translation([x, y, z]: Vec3): Matrix {
	return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
}
/** Degrees. `ZYX` means R = Rz * Ry * Rx, the three.js naming that Blockbench uses. */
export function rotation(angles: Vec3, order: 'XYZ' | 'ZYX' = 'ZYX'): Matrix {
	const [x, y, z] = angles.map((a) => (a * Math.PI) / 180);
	const rx: Matrix = [1, 0, 0, 0, 0, Math.cos(x), -Math.sin(x), 0, 0, Math.sin(x), Math.cos(x), 0];
	const ry: Matrix = [Math.cos(y), 0, Math.sin(y), 0, 0, 1, 0, 0, -Math.sin(y), 0, Math.cos(y), 0];
	const rz: Matrix = [Math.cos(z), -Math.sin(z), 0, 0, Math.sin(z), Math.cos(z), 0, 0, 0, 0, 1, 0];
	return order === 'ZYX' ? multiply(multiply(rz, ry), rx) : multiply(multiply(rx, ry), rz);
}
export function scaling([x, y, z]: Vec3): Matrix {
	return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0];
}

/**
 * World transform of every bone. A point given in editor coordinates (which ignore bone rotations) is moved to
 * where it really is. Pass a motion frame for the posed model.
 */
export function boneTransforms(snapshot: Snapshot, frame?: MotionFrame): Map<Ref, Matrix> {
	const out = new Map<Ref, Matrix>();
	const byRef = new Map(snapshot.bones.map((bone) => [bone.ref, bone]));
	const visit = (ref: Ref): Matrix => {
		const done = out.get(ref);
		if (done) return done;
		const bone = byRef.get(ref);
		if (!bone) return IDENTITY;
		const parent = bone.parent ? visit(bone.parent) : IDENTITY;
		let own = IDENTITY;
		if (snapshot.project.boneRig) {
			const parentPivot: Vec3 = (bone.parent && byRef.get(bone.parent)?.pivot) || [0, 0, 0];
			const pose = frame?.bones[ref];
			// Frame positions are local to the parent pivot.
			const at: Vec3 = pose ? add(pose.position, parentPivot) : bone.pivot;
			own = multiply(translation(at), rotation(pose?.rotation ?? bone.rotation, snapshot.project.eulerOrder));
			if (pose) own = multiply(own, scaling(pose.scale));
			own = multiply(own, translation(negate(bone.pivot)));
		}
		const world = multiply(parent, own);
		out.set(ref, world);
		return world;
	};
	for (const bone of snapshot.bones) visit(bone.ref);
	return out;
}

export function cubeTransform(snapshot: Snapshot, cube: Cube, bones = boneTransforms(snapshot)): Matrix {
	const parent = (cube.parent && bones.get(cube.parent)) || IDENTITY;
	if (cube.rotation.every((v) => v === 0)) return parent;
	const own = multiply(
		multiply(translation(cube.origin), rotation(cube.rotation, snapshot.project.eulerOrder)),
		translation(negate(cube.origin)),
	);
	return multiply(parent, own);
}

/** Corners in world space, order x-y-z bits: index = (x?4:0)+(y?2:0)+(z?1:0). Inflate included. */
export function cubeCorners(cube: Cube, transform: Matrix): Vec3[] {
	const lo = cube.from.map((v) => v - cube.inflate) as Vec3, hi = cube.to.map((v) => v + cube.inflate) as Vec3;
	const out: Vec3[] = [];
	for (let i = 0; i < 8; i++) out.push(apply(transform, [i & 4 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 1 ? hi[2] : lo[2]]));
	return out;
}

const FACE_CORNERS: Record<FaceName, [number, number, number, number]> = {
	north: [6, 2, 0, 4],
	south: [3, 7, 5, 1],
	east: [7, 6, 4, 5],
	west: [2, 3, 1, 0],
	// Seen from outside, matching faceToUv: up has its north edge at the top, down its south edge.
	up: [2, 6, 7, 3],
	down: [1, 5, 4, 0],
};
/** Face corners in world space as top-left, top-right, bottom-right, bottom-left seen from outside. */
export function faceCorners(cube: Cube, face: FaceName, transform: Matrix): [Vec3, Vec3, Vec3, Vec3] {
	const corners = cubeCorners(cube, transform);
	return FACE_CORNERS[face].map((i) => corners[i]) as [Vec3, Vec3, Vec3, Vec3];
}

export interface Box {
	min: Vec3;
	max: Vec3;
}
/** World bounds of the visible cubes, or null for an empty model. */
export function modelBounds(snapshot: Snapshot, frame?: MotionFrame): Box | null {
	const bones = boneTransforms(snapshot, frame);
	const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
	for (const cube of snapshot.cubes) {
		if (!cube.visible) continue;
		for (const corner of cubeCorners(cube, cubeTransform(snapshot, cube, bones))) {
			for (let i = 0; i < 3; i++) {
				min[i] = Math.min(min[i], corner[i]);
				max[i] = Math.max(max[i], corner[i]);
			}
		}
	}
	return min[0] === Infinity ? null : { min, max };
}

export function add(a: Vec3, b: Vec3): Vec3 {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
export function subtract(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
export function negate(a: Vec3): Vec3 {
	return [-a[0], -a[1], -a[2]];
}
export { FACES };
