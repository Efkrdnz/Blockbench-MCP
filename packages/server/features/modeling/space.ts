import { add, apply, multiply, negate, rotation as rotate, subtract, translation, type Box, type Cube, type Matrix, type Snapshot, type Vec3 } from '@bbmcp/contract';

/**
 * Two spaces matter here. Editor space is what Blockbench shows in its number fields: bone rotations are ignored, the
 * cube's own rotation counts. Bones and cubes that share a parent chain meet in it exactly where they meet on screen.
 * World space has everything applied and comes from the contract.
 */

/** What the maths needs of a cube, true for snapshot cubes and for drafts. */
export type Solid = Pick<Cube, 'from' | 'to' | 'origin' | 'rotation' | 'inflate'>;

export const AXES = ['x', 'y', 'z'] as const;
export const SIDES = ['top', 'bottom', 'front', 'back', 'left', 'right'] as const;
export type Side = (typeof SIDES)[number];
/** Axis and direction of a side. Front is north (-z), a creature's own left is -x. */
export const SIDE: Record<Side, { axis: 0 | 1 | 2; sign: 1 | -1 }> = {
	top: { axis: 1, sign: 1 },
	bottom: { axis: 1, sign: -1 },
	front: { axis: 2, sign: -1 },
	back: { axis: 2, sign: 1 },
	left: { axis: 0, sign: -1 },
	right: { axis: 0, sign: 1 },
};

export const TOUCH = 0.05;

export const map3 = (fn: (axis: 0 | 1 | 2) => number): Vec3 => [fn(0), fn(1), fn(2)];
export const round = (value: number, step = 1e-4) => {
	const out = Math.round(value / step) * step;
	return Math.round(out * 1e4) / 1e4 || 0;
};
export const tidy = (v: Vec3): Vec3 => v.map((n) => round(n)) as Vec3;
export const same = (a: readonly number[], b: readonly number[], within = 1e-4) => a.every((v, i) => Math.abs(v - b[i]) <= within);
export const sizeOf = (cube: Pick<Cube, 'from' | 'to'>): Vec3 => tidy(subtract(cube.to, cube.from));
/**
 * GeckoLib rounds the difference of both corners down before it reads the texture, and 16.5175 - 15.5175 is a hair less
 * than 1. The cube moves by 0.0001 until its whole sides are whole.
 */
export function keepWhole(cube: Pick<Cube, 'from' | 'to'>): void {
	for (const i of [0, 1, 2]) {
		const side = Math.round(cube.to[i] - cube.from[i]), start = cube.from[i];
		if (cube.to[i] - start >= side || side - (cube.to[i] - start) > 1e-3) continue;
		for (let k = 0; k < 20 && !(cube.to[i] - cube.from[i] >= side); k++) {
			cube.from[i] = round(start + Math.ceil(k / 2) * (k % 2 ? -1e-4 : 1e-4));
			cube.to[i] = round(cube.from[i] + side);
		}
	}
}
export const centreOf = (box: Pick<Cube, 'from' | 'to'>): Vec3 => map3((i) => (box.from[i] + box.to[i]) / 2);
export const boxCentre = (box: Box): Vec3 => map3((i) => (box.min[i] + box.max[i]) / 2);
export const boxSize = (box: Box): Vec3 => tidy(subtract(box.max, box.min));

export function turnAround(pivot: Vec3, angles: Vec3, order: 'XYZ' | 'ZYX' = 'ZYX'): Matrix {
	return multiply(multiply(translation(pivot), rotate(angles, order)), translation(negate(pivot)));
}

/** Box around a cube in editor space. Without inflate, because inflate is a skin and not a shape. */
export function editorBox(cube: Solid, order?: 'XYZ' | 'ZYX', inflate = false): Box {
	const grow = inflate ? cube.inflate : 0;
	const min = cube.from.map((v) => v - grow) as Vec3, max = cube.to.map((v) => v + grow) as Vec3;
	if (cube.rotation.every((v) => v === 0)) return { min, max };
	const turn = turnAround(cube.origin, cube.rotation, order);
	const corners: Vec3[] = [];
	for (let i = 0; i < 8; i++) corners.push(apply(turn, [i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]]));
	return aroundPoints(corners);
}
export function aroundPoints(points: readonly Vec3[]): Box {
	return { min: map3((i) => Math.min(...points.map((p) => p[i]))), max: map3((i) => Math.max(...points.map((p) => p[i]))) };
}
export function around(boxes: readonly Box[]): Box | null {
	return boxes.length ? aroundPoints(boxes.flatMap((box) => [box.min, box.max])) : null;
}

/** Distance between two boxes, 0 when they touch or overlap. */
export function gap(a: Box, b: Box): number {
	return Math.hypot(...map3((i) => Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i])));
}
/** The box two boxes share. Where they are apart on an axis, that axis collapses to the middle of the gap. */
export function shared(a: Box, b: Box): Box {
	const min = map3((i) => Math.max(a.min[i], b.min[i])), max = map3((i) => Math.min(a.max[i], b.max[i]));
	for (const i of [0, 1, 2]) if (min[i] > max[i]) min[i] = max[i] = (min[i] + max[i]) / 2;
	return { min, max };
}
export const depth = (a: Box, b: Box): Vec3 => map3((i) => Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i]));

/** Where left turns into right. Block and item models live in 0..16, creatures stand on the origin. */
export function mirrorPlane(snapshot: Pick<Snapshot, 'project'>): number {
	return snapshot.project.format === 'java_block' ? 8 : 0;
}
export { add, subtract, type Box };
