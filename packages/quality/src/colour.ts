/** OKLab: distances and hue angles in it match what the eye sees far better than RGB does. */
export interface Colour {
	r: number;
	g: number;
	b: number;
	/** Lightness 0..1, then the two colour axes. */
	L: number;
	A: number;
	B: number;
	/** Colourfulness, and hue in degrees. */
	chroma: number;
	hue: number;
	hex: string;
}

const cache = new Map<number, Colour>();
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** `rgb` is 0xRRGGBB. */
export function colour(rgb: number): Colour {
	const known = cache.get(rgb);
	if (known) return known;
	const r = rgb >> 16, g = (rgb >> 8) & 255, b = rgb & 255;
	const [x, y, z] = [linear(r / 255), linear(g / 255), linear(b / 255)];
	const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
	const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
	const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	const out: Colour = { r, g, b, L, A, B, chroma: Math.hypot(A, B), hue: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360, hex: `#${rgb.toString(16).padStart(6, '0')}` };
	if (cache.size > 200_000) cache.clear();
	cache.set(rgb, out);
	return out;
}
/** About 0.02 is just noticeable, 0.1 is a clear step. */
export function distance(a: Colour, b: Colour): number {
	return Math.hypot(a.L - b.L, a.A - b.A, a.B - b.B);
}
/** Signed way from hue a to hue b, -180..180. */
export function hueTurn(a: number, b: number): number {
	return ((b - a + 540) % 360) - 180;
}
