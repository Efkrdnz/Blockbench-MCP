import { ToolError } from '@bbmcp/contract';
import { CLEAR, KEEP, sameColor, toHex, type Colors, type Rgba } from './color.ts';
import type { Surface } from './surface.ts';

/** RGBA pixels, row by row. */
export interface Bitmap {
	width: number;
	height: number;
	data: Uint8ClampedArray;
}
export const readPixel = (bitmap: Bitmap, at: number): Rgba => {
	const i = at * 4;
	return at < 0 ? CLEAR : [bitmap.data[i], bitmap.data[i + 1], bitmap.data[i + 2], bitmap.data[i + 3]];
};

export type OpName = 'fill' | 'planes' | 'grid' | 'stamp' | 'line' | 'dots' | 'shade' | 'swap' | 'copy';
/** One flat shape for all operations: which fields count depends on `op`. */
export interface PaintOp {
	op: OpName;
	/** Where: resolved to surfaces by the caller. */
	on: string[];
	color?: string;
	ramp?: string;
	level?: number;
	rows?: string[];
	at?: [number, number];
	points?: [number, number][];
	rect?: [number, number, number, number];
	by?: number;
	from?: string;
	flip?: 'x' | 'y';
	legend?: Record<string, string>;
}

export interface OpContext {
	bitmap: Bitmap;
	colors: Colors;
	/** Legend of the whole call. An operation's own legend is added to it. */
	legend?: Record<string, string>;
	surfaces(on: string[]): Surface[];
	/** Which way a surface faces, for `planes`. */
	facing(surface: Surface): 'up' | 'down' | 'side';
	/** Bitmap pixels that were written. */
	touched: Set<number>;
	notes: string[];
}

const bad = (index: number, op: PaintOp, message: string, next?: string) => new ToolError('BAD_INPUT', `Step ${index + 1} (${op.op} on ${op.on.join(', ')}): ${message}`, next ?? 'Nothing was painted. Fix this step and call again.');

/** Applies the steps in order. There is deliberately nothing random, blurred or blended in here. */
export function applyOps(ops: readonly PaintOp[], ctx: OpContext): void {
	ops.forEach((op, index) => {
		const fail = (message: string, next?: string) => bad(index, op, message, next);
		const colorOf = (token: string): Rgba => {
			try {
				return colors.parse(token);
			} catch (error) {
				if (error instanceof ToolError) throw fail(error.message, error.next);
				throw error;
			}
		};
		const need = <T>(value: T | undefined, name: string): T => {
			if (value === undefined) throw fail(`it needs "${name}".`);
			return value;
		};
		const { bitmap, colors } = ctx;
		const write = (at: number, color: Rgba) => {
			if (at < 0) return;
			bitmap.data.set(color[3] === 0 ? CLEAR : color, at * 4);
			ctx.touched.add(at);
		};
		const surfaces = ctx.surfaces(op.on);

		for (const surface of surfaces) {
			const size = `${surface.label} is ${surface.width}x${surface.height}`;
			const [rx, ry, rw, rh] = op.rect ?? [0, 0, surface.width, surface.height];
			if (rx < 0 || ry < 0 || rw < 1 || rh < 1 || rx + rw > surface.width || ry + rh > surface.height) throw fail(`rect ${JSON.stringify(op.rect)} does not fit, ${size}.`);
			const inRect = (visit: (x: number, y: number) => void) => {
				for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) visit(x, y);
			};
			const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < surface.width && y < surface.height;
			/** Rows of a grid with their position, checked. */
			const grid = (rows: string[], [ox, oy]: [number, number], clip: boolean, visit: (x: number, y: number, char: string) => void) => {
				const lines = rows.map((row) => [...row]);
				const width = Math.max(...lines.map((line) => line.length));
				if (lines.some((line) => line.length !== width)) throw fail(`the rows have different lengths (${lines.map((line) => line.length).join(', ')}).`);
				if (!clip && (ox < 0 || oy < 0 || ox + width > surface.width || oy + lines.length > surface.height)) throw fail(`a grid of ${width}x${lines.length} at ${ox},${oy} does not fit, ${size}.`);
				lines.forEach((line, y) => line.forEach((char, x) => {
					const px = op.flip === 'x' ? width - 1 - x : x, py = op.flip === 'y' ? lines.length - 1 - y : y;
					if (inside(ox + px, oy + py)) visit(ox + px, oy + py, char);
				}));
			};
			const legend = () => {
				const map = colors.legend({ ...ctx.legend, ...op.legend });
				return (char: string, x: number, y: number): Rgba | null => {
					const color = map.get(char);
					if (color === undefined) throw fail(`"${char}" at column ${x + 1}, row ${y + 1} is not in the legend.`, `Known: ${[...map.keys()].join(' ')}. Add it to "legend", or see bb_palette for the letters.`);
					return color;
				};
			};

			switch (op.op) {
				case 'fill': {
					const color = colorOf(need(op.color, 'color'));
					inRect((x, y) => write(surface.at(x, y), color));
					break;
				}
				case 'planes': {
					// Light from above: one flat shade per side of the shape. The eye reads the form before any detail is painted.
					const shades = colors.ramp(need(op.ramp, 'ramp'));
					const level = op.level ?? Math.ceil(shades.length / 2);
					if (level < 1 || level > shades.length) throw fail(`ramp ${op.ramp} has shades 1 to ${shades.length}.`);
					const facing = ctx.facing(surface);
					const step = Math.max(1, Math.min(shades.length, level + (facing === 'up' ? 1 : facing === 'down' ? -1 : 0)));
					inRect((x, y) => write(surface.at(x, y), shades[step - 1].color));
					break;
				}
				case 'grid': {
					const look = legend();
					grid(need(op.rows, 'rows'), op.at ?? [0, 0], false, (x, y, char) => {
						const color = look(char, x, y);
						if (color) write(surface.at(x, y), color);
					});
					break;
				}
				case 'stamp': {
					const look = legend();
					const rows = need(op.rows, 'rows');
					for (const at of need(op.points, 'points')) {
						if (!inside(...at)) throw fail(`${at} is outside, ${size}.`);
						grid(rows, at, true, (x, y, char) => {
							const color = look(char, x, y);
							if (color) write(surface.at(x, y), color);
						});
					}
					break;
				}
				case 'line': {
					const color = colorOf(need(op.color, 'color'));
					const points = need(op.points, 'points');
					if (points.length < 2) throw fail('a line needs at least two points.');
					for (const point of points) if (!inside(...point)) throw fail(`${point} is outside, ${size}.`);
					for (let i = 1; i < points.length; i++) for (const [x, y] of linePixels(points[i - 1], points[i])) write(surface.at(x, y), color);
					break;
				}
				case 'dots': {
					const color = colorOf(need(op.color, 'color'));
					for (const point of need(op.points, 'points')) {
						if (!inside(...point)) throw fail(`${point} is outside, ${size}.`);
						write(surface.at(...point), color);
					}
					break;
				}
				case 'shade': {
					const by = need(op.by, 'by');
					const seen = new Set<number>();
					let foreign = 0, ends = 0;
					const shift = (x: number, y: number) => {
						const at = surface.at(x, y);
						// A pixel named twice in one step moves once.
						if (at < 0 || seen.has(at)) return;
						seen.add(at);
						const now = readPixel(bitmap, at);
						if (now[3] === 0) return;
						const next = colors.step(now, by);
						if (!next) foreign++;
						else if (sameColor(next, now)) ends++;
						else write(at, next);
					};
					if (op.points) {
						for (const point of op.points) {
							if (!inside(...point)) throw fail(`${point} is outside, ${size}.`);
							shift(...point);
						}
					} else if (op.rows) grid(op.rows, op.at ?? [0, 0], false, (x, y, char) => char !== KEEP && shift(x, y));
					else inRect(shift);
					if (foreign) ctx.notes.push(`Step ${index + 1}: ${foreign} px on ${surface.label} are in no ramp and stayed as they are.`);
					if (ends) ctx.notes.push(`Step ${index + 1}: ${ends} px on ${surface.label} were already at the end of their ramp.`);
					break;
				}
				case 'swap': {
					const from = colorOf(need(op.from, 'from')), to = colorOf(need(op.color, 'color'));
					let hits = 0;
					inRect((x, y) => {
						const at = surface.at(x, y);
						if (at < 0 || !sameColor(readPixel(bitmap, at), from)) return;
						write(at, to);
						hits++;
					});
					if (!hits) ctx.notes.push(`Step ${index + 1}: ${surface.label} has no ${op.from} (${toHex(from)}).`);
					break;
				}
				case 'copy': {
					const source = ctx.surfaces([need(op.from, 'from')])[0];
					if (source.width !== surface.width || source.height !== surface.height) throw fail(`the source ${source.label} is ${source.width}x${source.height}, ${size}.`, 'Copy between faces of the same size, or paint a grid.');
					const pixels: Rgba[] = [];
					for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) pixels.push(readPixel(bitmap, source.at(x, y)));
					for (let y = 0; y < source.height; y++) {
						for (let x = 0; x < source.width; x++) {
							const sx = op.flip === 'x' ? source.width - 1 - x : x, sy = op.flip === 'y' ? source.height - 1 - y : y;
							write(surface.at(x, y), pixels[sy * source.width + sx]);
						}
					}
					break;
				}
			}
		}
	});
}

/** One pixel per step along the longer axis: no doubled corners. */
export function linePixels([x0, y0]: [number, number], [x1, y1]: [number, number]): [number, number][] {
	const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
	if (!steps) return [[x0, y0]];
	return Array.from({ length: steps + 1 }, (_, i) => [Math.round(x0 + ((x1 - x0) * i) / steps), Math.round(y0 + ((y1 - y0) * i) / steps)]);
}
