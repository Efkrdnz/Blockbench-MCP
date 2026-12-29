import { ToolError } from '@bbmcp/contract';
import type { Colors, Rgba } from '../../../plugin/features/texture/color.ts';

/** A picture as it is drawn: upright, first row on top. Empty pixels have alpha 0. */
export interface Picture {
	w: number;
	h: number;
	/** RGBA. */
	data: Uint8Array;
	/** Further frames of a moving picture, same size. */
	more?: Uint8Array[];
}
/** Each frame as a picture of its own. */
export const framesOf = ({ w, h, data, more = [] }: Picture): Picture[] => [data, ...more].map((own) => ({ w, h, data: own }));
export const blank = (w: number, h: number): Picture => ({ w, h, data: new Uint8Array(w * h * 4) });
export const filled = ({ w, h, data }: Picture, x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > 0;
function put({ w, h, data }: Picture, x: number, y: number, color: Rgba): void {
	if (x >= 0 && y >= 0 && x < w && y < h) data.set(color, (y * w + x) * 4);
}
export function cut({ w, data }: Picture, x: number, y: number, width: number, height: number): Picture {
	const out = blank(width, height);
	for (let row = 0; row < height; row++) out.data.set(data.subarray(((y + row) * w + x) * 4, ((y + row) * w + x + width) * 4), row * width * 4);
	return out;
}
export function flip(picture: Picture, axis: 'x' | 'y'): Picture {
	const { w, h, data, more } = picture;
	const out = blank(w, h);
	if (more) out.more = framesOf(picture).slice(1).map((frame) => flip(frame, axis).data);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const from = (axis === 'x' ? y * w + (w - 1 - x) : (h - 1 - y) * w + x) * 4;
		out.data.set(data.subarray(from, from + 4), (y * w + x) * 4);
	}
	return out;
}
/** Empty pixels are equal whatever colour hides in them. */
export const alike = (a: Picture, b: Picture): boolean =>
	a.w === b.w && a.h === b.h && (a.more?.length ?? 0) === (b.more?.length ?? 0) && (a.more ?? []).every((data, i) => alike({ ...a, data, more: undefined }, { ...b, data: b.more![i], more: undefined })) && a.data.every((v, i) => v === b.data[i] || (a.data[i | 3] === 0 && b.data[i | 3] === 0));

export interface Stroke {
	/** Two points: straight. Three or more: a curve through them. Pixels, 0,0 is the top left one. */
	points: [number, number][];
	/** Start to end. One number: the same all along. */
	width: number | number[];
	ramp?: string;
	level?: number;
	color?: string;
	shading?: 'lit' | 'flat';
	dark?: 'start' | 'end' | 'none';
}

/** One row per line, one character per pixel. `.` leaves what is below, `_` empties. */
export function draw(rows: string[] | undefined, strokes: Stroke[] | undefined, size: [number, number] | undefined, colors: Colors, legend: Record<string, string> | undefined, name: string): Picture {
	const wide = Math.max(size?.[0] ?? 0, ...(rows ?? []).map((row) => [...row].length));
	const tall = Math.max(size?.[1] ?? 0, rows?.length ?? 0);
	const reach = (strokes ?? []).flatMap(({ points }) => points);
	const w = wide || Math.ceil(Math.max(0, ...reach.map(([x]) => x))) + 1, h = tall || Math.ceil(Math.max(0, ...reach.map(([, y]) => y))) + 1;
	if (w > 128 || h > 128) throw new ToolError('BAD_INPUT', `"${name}" is ${w}x${h} px. One pixel is one model pixel and 16 make a block, so 128 is the limit.`);
	const picture = blank(w, h);
	for (const stroke of strokes ?? []) paintStroke(picture, stroke, colors, name);
	const chars = colors.legend(legend);
	rows?.forEach((row, y) => [...row].forEach((char, x) => {
		if (char === ' ') return;
		const color = chars.get(char);
		if (color === undefined) throw new ToolError('BAD_INPUT', `"${name}" row ${y + 1} uses "${char}", which stands for no colour.`, `Known: ${[...chars.keys()].join(' ')}. Add it to legend, e.g. {"${char}":"#7a9a45"}.`);
		if (color) put(picture, x, y, color);
	}));
	if (!picture.data.some((v, i) => i % 4 === 3 && v > 0)) throw new ToolError('BAD_INPUT', `The drawing of "${name}" is empty.`, 'Give rows, one string per pixel row, or strokes.');
	return picture;
}

/** Light falls from the top left, as everywhere in these tools. */
const LIGHT = [-0.55, -0.835];

/**
 * A hair, blade of grass, feather or flame: a line that gets thinner. Each pixel is either on or off. Wide enough strokes
 * have a lit side and a dark side, one step apart along the ramp, and are a step darker where they grow.
 */
function paintStroke(picture: Picture, stroke: Stroke, colors: Colors, name: string): void {
	const { points, shading = 'lit', dark = 'start' } = stroke;
	const flat = stroke.color ? colors.parse(stroke.color) : undefined;
	if (!flat && !stroke.ramp) throw new ToolError('BAD_INPUT', `A stroke of "${name}" needs ramp or color.`);
	const shades = flat ? [] : colors.ramp(stroke.ramp!);
	const level = stroke.level ?? Math.ceil((shades.length + 1) / 2);
	if (!flat && level > shades.length) throw new ToolError('BAD_INPUT', `Ramp ${stroke.ramp} has ${shades.length} shades, not ${level}.`);
	const tone = (by: number): Rgba => flat ?? shades[Math.max(0, Math.min(shades.length - 1, level - 1 + by))].color;

	const widths = [stroke.width].flat();
	const line = curve(points);
	const length = line[line.length - 1].at || 1;
	const widthAt = (at: number) => {
		const t = (at / length) * (widths.length - 1), i = Math.min(Math.floor(t), widths.length - 2);
		return widths.length === 1 ? widths[0] : widths[i] + (widths[i + 1] - widths[i]) * (t - i);
	};
	const age = (at: number) => (dark === 'none' ? 0 : (dark === 'start' ? at < length * 0.3 : at > length * 0.7) ? -1 : 0);
	const cells = new Map<number, Rgba>();
	for (let y = 0; y < picture.h; y++) for (let x = 0; x < picture.w; x++) {
		let best = line[0], near = Infinity;
		for (const p of line) {
			const d = (p.x - x) ** 2 + (p.y - y) ** 2;
			if (d < near - 1e-9) [best, near] = [p, d];
		}
		const [ox, oy] = [x - best.x, y - best.y], width = widthAt(best.at);
		// Half open, so that a width of 2 is two pixels and not three.
		const across = best.dx * oy - best.dy * ox, along = Math.abs(best.dx * ox + best.dy * oy);
		if (width < 1.5 || along > 0.5 || across <= -width / 2 || across > width / 2) continue;
		const facing = (ox * LIGHT[0] + oy * LIGHT[1]) / (width / 2);
		const side = shading === 'flat' || width < 2 ? 0 : width < 2.75 ? (across > 0.25 === best.dx * LIGHT[1] - best.dy * LIGHT[0] > 0 ? 0 : -1) : facing > 0.34 ? 1 : facing < -0.34 ? -1 : 0;
		cells.set(y * picture.w + x, tone(side + age(best.at)));
	}
	// Thin parts: one pixel after the other, without the corner pixels that make a line look like stairs.
	const thin: { x: number; y: number; at: number }[] = [];
	for (const p of line) {
		if (widthAt(p.at) >= 1.5) continue;
		const [x, y] = [Math.round(p.x), Math.round(p.y)], last = thin[thin.length - 1], before = thin[thin.length - 2];
		if (last && last.x === x && last.y === y) continue;
		if (last && before && Math.abs(before.x - x) === 1 && Math.abs(before.y - y) === 1) thin.pop();
		thin.push({ x, y, at: p.at });
	}
	for (const { x, y, at } of thin) if (x >= 0 && y >= 0 && x < picture.w && y < picture.h && !cells.has(y * picture.w + x)) cells.set(y * picture.w + x, tone(age(at)));
	for (const [i, color] of cells) put(picture, i % picture.w, Math.floor(i / picture.w), color);
}

/** Points along the line, close together, with direction and distance from the start. */
function curve(points: [number, number][]): { x: number; y: number; dx: number; dy: number; at: number }[] {
	const raw: [number, number][] = [];
	for (let i = 0; i + 1 < points.length; i++) {
		const [a, b] = [points[i], points[i + 1]];
		const p = points[i - 1] ?? (points.length > 2 ? bend(a, b, points[i + 2]) : [2 * a[0] - b[0], 2 * a[1] - b[1]]);
		const q = points[i + 2] ?? (points.length > 2 ? bend(b, a, points[i - 1]) : [2 * b[0] - a[0], 2 * b[1] - a[1]]);
		const steps = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 8));
		for (let k = i ? 1 : 0; k <= steps; k++) {
			const t = k / steps;
			raw.push([0, 1].map((n) => 0.5 * (2 * a[n] + (b[n] - p[n]) * t + (2 * p[n] - 5 * a[n] + 4 * b[n] - q[n]) * t * t + (3 * a[n] - p[n] - 3 * b[n] + q[n]) * t ** 3)) as [number, number]);
		}
	}
	let at = 0;
	return raw.map(([x, y], i) => {
		const [px, py] = raw[Math.max(0, i - 1)], [nx, ny] = raw[Math.min(raw.length - 1, i + 1)];
		at += Math.hypot(x - px, y - py);
		const long = Math.hypot(nx - px, ny - py) || 1;
		return { x, y, dx: (nx - px) / long, dy: (ny - py) / long, at };
	});
}
/** The point before the first one, so that a curve of three points keeps bending at its ends. */
const bend = (a: [number, number], b: [number, number], c: [number, number]): [number, number] => [3 * a[0] - 3 * b[0] + c[0], 3 * a[1] - 3 * b[1] + c[1]];

export interface Trimmed {
	picture: Picture;
	/** Empty columns left of it and rows above it that were cut off. */
	x: number;
	y: number;
}
export function trim(picture: Picture): Trimmed {
	const { w, h } = picture;
	let [x1, y1, x2, y2] = [w, h, -1, -1];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (filled(picture, x, y)) [x1, y1, x2, y2] = [Math.min(x1, x), Math.min(y1, y), Math.max(x2, x), Math.max(y2, y)];
	return { picture: cut(picture, x1, y1, x2 - x1 + 1, y2 - y1 + 1), x: x1, y: y1 };
}

/** What makes a cut-out read badly. Measured on the drawing alone, in the drawer's own coordinates. */
export function critique(picture: Picture): string[] {
	const { w, h, data } = picture, out: string[] = [];
	const group = new Int32Array(w * h).fill(-1), groups: number[][] = [];
	for (let i = 0; i < w * h; i++) {
		if (group[i] >= 0 || !data[i * 4 + 3]) continue;
		const list = [i], id = groups.push(list) - 1;
		group[i] = id;
		for (const at of list) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const x = (at % w) + dx, y = Math.floor(at / w) + dy, next = y * w + x;
			if (!filled(picture, x, y) || group[next] >= 0) continue;
			group[next] = id;
			list.push(next);
		}
	}
	const total = groups.reduce((sum, list) => sum + list.length, 0);
	const spot = (i: number) => `${i % w},${Math.floor(i / w)}`;
	const loose = groups.filter((list) => list.length <= 2 && list.length < total / 2);
	if (loose.length) out.push(`${loose.length} loose speck${loose.length > 1 ? 's' : ''} at ${loose.slice(0, 5).map(([i]) => spot(i)).join(' ')}: ${loose.length > 2 ? 'fine as sparks, otherwise ' : ''}join them to the shape or drop them`);
	const pin: number[] = [];
	for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (!filled(picture, x, y) && filled(picture, x - 1, y) && filled(picture, x + 1, y) && filled(picture, x, y - 1) && filled(picture, x, y + 1)) pin.push(y * w + x);
	if (pin.length) out.push(`${pin.length} pinhole${pin.length > 1 ? 's' : ''} at ${pin.slice(0, 5).map(spot).join(' ')}: they flicker at a distance. Close them or make them 2 px`);
	if (w * h >= 16 && total === w * h) out.push('it fills its whole rectangle, so nothing is cut out: give it an outline, or build a cube');
	const shades = new Set<string>();
	for (let i = 0; i < w * h; i++) if (data[i * 4 + 3]) shades.add(data.subarray(i * 4, i * 4 + 4).join());
	if (total >= 24 && shades.size === 1) out.push('it has one flat colour: add a darker shade where it grows and where parts overlap');
	return out;
}
