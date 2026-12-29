/** A picture as it came in: RGBA, first row on top. */
export interface Source {
	w: number;
	h: number;
	data: Uint8Array;
}
export type Rgb = readonly [number, number, number];
/** Lightness, green to red, blue to yellow. Equal distances look equally far apart, which RGB does not give. */
export type Lab = readonly [number, number, number];

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => (v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
export function toLab(r: number, g: number, b: number): Lab {
	const [x, y, z] = [LINEAR[r], LINEAR[g], LINEAR[b]];
	const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z), m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z), s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
	return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function toRgb([L, a, b]: Lab): Rgb {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const out = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
	return out.map((v) => Math.round(255 * Math.max(0, Math.min(1, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)))) as unknown as Rgb;
}
export const apart = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const chroma = ([, a, b]: Lab) => Math.hypot(a, b);
export const hexOf = ([r, g, b]: Rgb) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** The whole picture in Lab, three numbers per pixel. */
export function labOf({ w, h, data }: Source): Float32Array {
	const out = new Float32Array(w * h * 3);
	for (let i = 0; i < w * h; i++) out.set(toLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]), i * 3);
	return out;
}

/** Sums over any rectangle in four steps. */
export class Sums {
	readonly #w: number;
	readonly #h: number;
	readonly #table: Float64Array;
	constructor(w: number, h: number, value: (i: number) => number) {
		[this.#w, this.#h] = [w, h];
		const table = (this.#table = new Float64Array((w + 1) * (h + 1)));
		for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) {
			row += value(y * w + x);
			table[(y + 1) * (w + 1) + x + 1] = table[y * (w + 1) + x + 1] + row;
		}
	}
	/** Mean over the square of this radius, as far as it lies in the picture. */
	mean(x: number, y: number, radius: number): number {
		const [x1, y1, x2, y2] = [Math.max(0, x - radius), Math.max(0, y - radius), Math.min(this.#w, x + radius + 1), Math.min(this.#h, y + radius + 1)], n = this.#w + 1, t = this.#table;
		return (t[y2 * n + x2] - t[y1 * n + x2] - t[y2 * n + x1] + t[y1 * n + x1]) / ((x2 - x1) * (y2 - y1));
	}
}

/** Connected pixels, largest group first. */
export function groups(w: number, h: number, on: (i: number) => boolean, corners = true): number[][] {
	const seen = new Uint8Array(w * h), out: number[][] = [];
	for (let start = 0; start < w * h; start++) {
		if (seen[start] || !on(start)) continue;
		const list = [start];
		seen[start] = 1;
		for (const at of list) {
			const x = at % w, y = (at - x) / w;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				if ((!dx && !dy) || (!corners && dx && dy)) continue;
				const [nx, ny] = [x + dx, y + dy], next = ny * w + nx;
				if (nx < 0 || ny < 0 || nx >= w || ny >= h || seen[next] || !on(next)) continue;
				seen[next] = 1;
				list.push(next);
			}
		}
		out.push(list);
	}
	return out.sort((a, b) => b.length - a.length);
}

/** Steps to the nearest pixel that is off (or to the edge of the picture), diagonals counted as 1.41. */
export function depthInside(w: number, h: number, on: ArrayLike<number | boolean>, rim = true): Float32Array {
	const out = new Float32Array(w * h).fill(Infinity), D = Math.SQRT2;
	const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? (rim ? 0 : Infinity) : out[y * w + x]);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = on[y * w + x] ? Math.min(at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + D, at(x + 1, y - 1) + D) : 0;
	for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) if (out[y * w + x]) out[y * w + x] = Math.min(out[y * w + x], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + D, at(x - 1, y + 1) + D);
	return out;
}

/** Is the point inside the outline? */
export function holds(polygon: readonly (readonly [number, number])[], x: number, y: number): boolean {
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [a, b] = [polygon[i], polygon[j]];
		if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
	}
	return inside;
}
