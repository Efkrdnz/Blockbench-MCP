/** Colour ramps the way pixel artists build them: shadows drift to blue and purple, lights to yellow, strongest colour in the middle. */

export type Rgb = [number, number, number];
export const CONTRASTS = { low: 0.055, medium: 0.085, high: 0.125 } as const;
export type Contrast = keyof typeof CONTRASTS;

export const parseRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
export const formatRgb = (rgb: readonly number[]) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

// OKLCH (Björn Ottosson, public domain): equal steps look equally big for every hue.
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
export function toLch(rgb: Rgb): { l: number; c: number; h: number } {
	const [r, g, b] = rgb.map((v) => toLinear(v / 255));
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180) / Math.PI };
}
function fromLch(L: number, c: number, h: number): Rgb {
	const at = (chroma: number): Rgb => {
		const a = chroma * Math.cos((h * Math.PI) / 180), b = chroma * Math.sin((h * Math.PI) / 180);
		const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
		return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((v) => toGamma(Math.max(0, v)) * 255) as Rgb;
	};
	// Outside what a screen can show: less colour, same lightness and hue.
	let chroma = c;
	for (let i = 0; i < 40 && at(chroma).some((v) => v > 255.5); i++) chroma *= 0.94;
	return at(chroma);
}

/** Warm lights stop at gold. Any further and the light side of brown, bone and brass turns olive. */
const GOLD = 84, YELLOW = 100, PURPLE = 285;
/** Greens stop short of yellow: dark yellow is brown, and moss would turn into mud. */
const LEAF = 112;
/** Share of the base's colour strength, by distance from the base. Strongest in the middle, but the neighbours stay vivid. */
const STRENGTH = { lighter: [1, 1.04, 1.04, 0.96, 0.8], darker: [1, 0.96, 0.87, 0.76, 0.65] };
export interface RampOptions {
	base: string;
	shades?: number;
	contrast?: Contrast;
	/** Degrees per step. */
	hueShift?: number;
	/** Cold light (ice cave, moon): lights drift to blue, shadows to red. */
	coldLight?: boolean;
}

export function makeRamp({ base, shades = 5, contrast = 'low', hueShift, coldLight = false }: RampOptions): string[] {
	const { l, c, h } = toLch(parseRgb(base));
	const step = CONTRASTS[contrast];
	// Close shades drift less per step, so that a long calm ramp stays one material.
	const turn = hueShift ?? Math.round((step / CONTRASTS.medium) * 9);
	// The base sits in the middle, or lower or higher when the ramp would run into black or white.
	let middle = Math.floor((shades - 1) / 2);
	while (middle > 0 && l - middle * step < 0.17) middle--;
	while (middle < shades - 1 && l + (shades - 1 - middle) * step > 0.96) middle++;
	const grey = c < 0.025, bony = l > 0.75 && c < 0.1;
	// Hue on a line from purple (-75) over red and yellow (100) to blue and purple (285).
	const hue = ((h + 75 + 720) % 360) - 75;
	return Array.from({ length: shades }, (_, i) => {
		const k = i - middle;
		if (k === 0) return base.toLowerCase();
		const L = Math.max(0.1, Math.min(0.97, l + k * step * (1 + 0.06 * Math.abs(k))));
		const away = Math.abs(k);
		if (grey) {
			// Stone and iron: a breath of colour, growing step by step. More would look like two materials.
			const tint = 0.004 * away, towards = ((k < 0 !== coldLight ? 280 : 90) * Math.PI) / 180, own = (h * Math.PI) / 180;
			const a = c * Math.cos(own) + tint * Math.cos(towards), b = c * Math.sin(own) + tint * Math.sin(towards);
			return formatRgb(fromLch(L, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI));
		}
		const toYellow = k > 0 !== coldLight;
		let to: number;
		// Gold gets brown shadows, not olive ones.
		if (toYellow) to = hue < YELLOW ? Math.max(hue, Math.min(GOLD, hue + away * turn)) : Math.min(hue, Math.max(LEAF, hue - away * turn));
		else to = hue <= YELLOW ? Math.max(PURPLE - 360, hue - away * turn * (hue > 60 && c > 0.1 ? 1.7 : bony ? 0.6 : 1)) : Math.min(PURPLE, hue + away * turn);
		// Pale colours such as bone and sand keep their colour in the shadow, or it turns to ash. Much more, and it is orange leather.
		const pale = k < 0 && bony ? 1 + 0.08 * away : 1;
		return formatRgb(fromLch(L, c * pale * STRENGTH[k > 0 ? 'lighter' : 'darker'][Math.min(away, 4)], to));
	});
}

function hsl([r, g, b]: Rgb): { h: number; s: number; l: number } {
	const [R, G, B] = [r / 255, g / 255, b / 255], max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min, l = (max + min) / 2;
	if (!d) return { h: 0, s: 0, l };
	const h = max === R ? ((G - B) / d + 6) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
	return { h: h * 60, s: d / (1 - Math.abs(2 * l - 1)), l };
}
const arc = (a: number, b: number) => Math.min(Math.abs(a - b) % 360, 360 - (Math.abs(a - b) % 360));

/** What is wrong with a ramp, in words. Empty when it is fine. */
export function rampNotes(colors: readonly string[]): string[] {
	const rgb = colors.map(parseRgb), tones = rgb.map(hsl), notes: string[] = [];
	for (let i = 1; i < rgb.length; i++) {
		const jump = Math.max(...rgb[i].map((v, a) => Math.abs(v - rgb[i - 1][a])));
		if (toLch(rgb[i]).l <= toLch(rgb[i - 1]).l) notes.push(`shade ${i + 1} is not lighter than shade ${i}: order them dark to light`);
		else if (jump <= 12) notes.push(`shades ${i} and ${i + 1} are only ${jump} apart and read as one colour`);
	}
	const chromatic = tones.filter((tone) => tone.s > 0.12 && tone.l > 0.04 && tone.l < 0.96);
	// Three close shades are allowed to share a hue.
	const span = toLch(rgb.at(-1)!).l - toLch(rgb[0]).l;
	if (chromatic.length > 2 && span > 0.2 && arc(chromatic[0].h, chromatic.at(-1)!.h) < 3) notes.push('only the brightness changes: let shadows drift towards blue or purple and lights towards yellow');
	if (colors.includes('#000000') || colors.includes('#ffffff')) notes.push('pure black or white looks cut out: use a very dark or very light shade of the colour');
	if (rgb.length > 6) notes.push(`${rgb.length} shades are more than a small texture can use, 4 to 6 are normal`);
	return notes;
}

const LIT_FROM_THE_SIDE = 0.6;
/** What the ramps do to each other on the model, in words. */
export function paletteNotes(ramps: readonly { name: string; colors: readonly string[] }[]): string[] {
	const notes: string[] = [];
	// Eyes, soot and other small accents of one to three shades may be as dark as they like.
	const large = ramps.filter(({ colors }) => colors.length > 3).map(({ name, colors }) => {
		const base = parseRgb(colors[Math.ceil(colors.length / 2) - 1]);
		return { name, base: toLch(base), side: toLch(base.map((v) => v * LIT_FROM_THE_SIDE) as Rgb) };
	});
	for (const { name, side } of large) {
		if (side.l < 0.255) notes.push(`${name} is nearly black on the left and right of the model, where the game shows 60% of the painted brightness: its marks will not be seen. Take a lighter base, unless it is a hole`);
	}
	const flat = ({ l, c, h }: { l: number; c: number; h: number }) => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
	large.forEach((a, i) => large.slice(i + 1).forEach((b) => {
		const [p, q] = [flat(a.base), flat(b.base)];
		if (Math.hypot(...p.map((v, k) => v - q[k])) < 0.05) notes.push(`${a.name} and ${b.name} are so close that the two materials run together where they touch`);
	}));
	return notes;
}
