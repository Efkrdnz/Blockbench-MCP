import { add, apply, multiply, rotation, translation, type FaceName, type Matrix, type Vec3 } from '@bbmcp/contract';

/**
 * How a drawing lies in the model. `right` and `up` are the drawing's own directions, `out` points at whoever looks at it.
 * They match `faceCorners` of the contract, so a drawing lies on the face it is named after without any turning.
 */
export interface Frame {
	right: Vec3;
	up: Vec3;
	out: Vec3;
}
export const FRAMES: Record<FaceName, Frame> = {
	north: { right: [-1, 0, 0], up: [0, 1, 0], out: [0, 0, -1] },
	south: { right: [1, 0, 0], up: [0, 1, 0], out: [0, 0, 1] },
	west: { right: [0, 0, 1], up: [0, 1, 0], out: [-1, 0, 0] },
	east: { right: [0, 0, -1], up: [0, 1, 0], out: [1, 0, 0] },
	up: { right: [1, 0, 0], up: [0, 0, -1], out: [0, 1, 0] },
	down: { right: [1, 0, 0], up: [0, 0, 1], out: [0, -1, 0] },
};
export const OPPOSITE: Record<FaceName, FaceName> = { north: 'south', south: 'north', west: 'east', east: 'west', up: 'down', down: 'up' };
/** Seen from behind a standing drawing is mirrored left to right, a lying one top to bottom. */
export const BEHIND: Record<FaceName, 'x' | 'y'> = { north: 'x', south: 'x', west: 'x', east: 'x', up: 'y', down: 'y' };

export const HOLDS = ['bottom', 'top', 'left', 'right', 'center'] as const;
export type Hold = (typeof HOLDS)[number];

export const scale = (v: Vec3, by: number): Vec3 => [v[0] * by, v[1] * by, v[2] * by];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const turnVector = (m: Matrix, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[4] * v[0] + m[5] * v[1] + m[6] * v[2], m[8] * v[0] + m[9] * v[1] + m[10] * v[2]];

/** Right-handed turn around an axis. */
export function turnAbout(axis: Vec3, degrees: number): Matrix {
	const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), k = 1 - c, [x, y, z] = axis;
	return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0];
}

export interface Lean {
	/** Around the direction the drawing grows in, like a page around its spine. */
	turn: number;
	/** Around the held edge. Positive: the far end goes away from whoever looks at the drawing. */
	tilt: number;
	/** In its own plane, clockwise as seen. */
	roll: number;
}
/** Direction the drawing grows in, away from the edge it is held at. */
export function growth({ right, up }: Frame, hold: Hold): Vec3 {
	return hold === 'top' ? scale(up, -1) : hold === 'left' ? right : hold === 'right' ? scale(right, -1) : up;
}
export function lean(frame: Frame, hold: Hold, { turn, tilt, roll }: Lean): Matrix {
	const grows = growth(frame, hold), back = scale(frame.out, -1);
	return multiply(multiply(turnAbout(grows, turn), turnAbout(cross(grows, back), tilt)), turnAbout(back, roll));
}

/** The six ways a flat cube can lie, and what is left to turn. Quarter turns become another side, so that the cube itself stays straight. */
export function settle(facing: FaceName, turned: Matrix): { facing: FaceName; rest: Matrix } {
	const target = FRAMES[facing], wanted = [target.right, target.up, target.out].map((v) => turnVector(turned, v));
	let best = { facing, rest: turned }, most = trace(turned);
	for (const [name, frame] of Object.entries(FRAMES) as [FaceName, Frame][]) {
		const from = [frame.right, frame.up, frame.out];
		const rest = [0, 1, 2].flatMap((row) => [...[0, 1, 2].map((col) => wanted.reduce((sum, v, i) => sum + v[row] * from[i][col], 0)), 0]) as Matrix;
		if (trace(rest) > most + 1e-6) [best, most] = [{ facing: name, rest }, trace(rest)];
	}
	return best;
}
const trace = (m: Matrix) => m[0] + m[5] + m[10];

/** Degrees that `rotation(angles, order)` of the contract turns back into this matrix. */
export function anglesOf(m: Matrix, order: 'XYZ' | 'ZYX'): Vec3 {
	const deg = (rad: number) => (rad * 180) / Math.PI, unit = (v: number) => Math.max(-1, Math.min(1, v));
	const out: Vec3 = order === 'ZYX'
		? Math.abs(m[8]) > 0.999999 ? [deg(Math.atan2(-m[6], m[5])), deg(Math.asin(unit(-m[8]))), 0] : [deg(Math.atan2(m[9], m[10])), deg(Math.asin(unit(-m[8]))), deg(Math.atan2(m[4], m[0]))]
		: Math.abs(m[2]) > 0.999999 ? [deg(Math.atan2(m[9], m[5])), deg(Math.asin(unit(m[2]))), 0] : [deg(Math.atan2(-m[6], m[10])), deg(Math.asin(unit(m[2]))), deg(Math.atan2(-m[1], m[0]))];
	return out.map((v) => Math.round(v * 1e4) / 1e4 || 0) as Vec3;
}

/** Corners of a flat cube that shows a piece of the drawing: `x`, `y` count from the point where the drawing is held. */
export function rectangle(frame: Frame, at: Vec3, x: [number, number], y: [number, number], thick = 0): { from: Vec3; to: Vec3 } {
	const corners = [-1, 1].flatMap((side) => x.flatMap((a) => y.map((b) => add(add(add(at, scale(frame.right, a)), scale(frame.up, -b)), scale(frame.out, (side * thick) / 2)))));
	const tidy = (v: number) => Math.round(v * 1e4) / 1e4 || 0;
	return {
		from: [0, 1, 2].map((i) => tidy(Math.min(...corners.map((c) => c[i])))) as Vec3,
		to: [0, 1, 2].map((i) => tidy(Math.max(...corners.map((c) => c[i])))) as Vec3,
	};
}
export { add, apply, cross, dot, multiply, rotation, translation, type FaceName, type Matrix, type Vec3 };
