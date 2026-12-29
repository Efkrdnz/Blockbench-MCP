import type { Mat4 } from '../source.ts';

export const identity = (): Mat4 => Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
export const translation = (x: number, y: number, z: number): Mat4 => Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
export const scaling = (x: number, y: number, z: number): Mat4 => Float64Array.of(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1);

/** a · b: b happens first. */
export function mul(a: Mat4, b: Mat4): Mat4 {
	const out = new Float64Array(16);
	for (let c = 0; c < 16; c += 4) for (let r = 0; r < 4; r++) out[c + r] = a[r] * b[c] + a[r + 4] * b[c + 1] + a[r + 8] * b[c + 2] + a[r + 12] * b[c + 3];
	return out;
}
export const chain = (...matrices: Mat4[]): Mat4 => matrices.reduce(mul);

/** Volume factor of the 3x3 part. Negative when it mirrors. */
export const det = (m: Mat4) => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);

/** For matrices without perspective. null when something is squashed flat. */
export function invert(m: Mat4): Mat4 | null {
	const d = det(m);
	const size = Math.hypot(m[0], m[1], m[2]) * Math.hypot(m[4], m[5], m[6]) * Math.hypot(m[8], m[9], m[10]);
	if (!Number.isFinite(d) || !(Math.abs(d) > size * 1e-9)) return null;
	const out = new Float64Array(16);
	out[0] = (m[5] * m[10] - m[9] * m[6]) / d;
	out[1] = (m[9] * m[2] - m[1] * m[10]) / d;
	out[2] = (m[1] * m[6] - m[5] * m[2]) / d;
	out[4] = (m[8] * m[6] - m[4] * m[10]) / d;
	out[5] = (m[0] * m[10] - m[8] * m[2]) / d;
	out[6] = (m[4] * m[2] - m[0] * m[6]) / d;
	out[8] = (m[4] * m[9] - m[8] * m[5]) / d;
	out[9] = (m[8] * m[1] - m[0] * m[9]) / d;
	out[10] = (m[0] * m[5] - m[4] * m[1]) / d;
	for (let r = 0; r < 3; r++) out[12 + r] = -(out[r] * m[12] + out[r + 4] * m[13] + out[r + 8] * m[14]);
	out[15] = 1;
	return out;
}

/** Quaternion x, y, z, w; any length. */
export function rotation(x: number, y: number, z: number, w: number): Mat4 {
	const n = x * x + y * y + z * z + w * w, s = n > 0 ? 2 / n : 0;
	return Float64Array.of(
		1 - s * (y * y + z * z), s * (x * y + z * w), s * (x * z - y * w), 0,
		s * (x * y - z * w), 1 - s * (x * x + z * z), s * (y * z + x * w), 0,
		s * (x * z + y * w), s * (y * z - x * w), 1 - s * (x * x + y * y), 0,
		0, 0, 0, 1,
	);
}
/** Degrees. `order` names the axes in the order they are applied: 'XYZ' turns about x first. */
export function euler(x: number, y: number, z: number, order = 'XYZ'): Mat4 {
	let out = identity();
	for (const axis of order) {
		const angle = ((axis === 'X' ? x : axis === 'Y' ? y : z) * Math.PI) / 180;
		if (!angle) continue;
		const c = Math.cos(angle), s = Math.sin(angle), turn = identity();
		const [a, b] = axis === 'X' ? [1, 2] : axis === 'Y' ? [2, 0] : [0, 1];
		turn[a * 5] = turn[b * 5] = c;
		turn[a * 4 + b] = s;
		turn[b * 4 + a] = -s;
		out = mul(turn, out);
	}
	return out;
}
