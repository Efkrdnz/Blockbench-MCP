import { ToolError, type Cube, type FaceName } from '@bbmcp/contract';
import { CLEAR, KEEP, sameColor, toHex, type Colors, type Rgba, type Shade } from './color.ts';
import { dayOn, fineness, lightOn, lockAt, pick, type Edges, type Form, type Plot } from './form.ts';
import { Limb } from './limb.ts';
import { marksOf, type Amount, type MaterialName } from './material.ts';
import { chainsOf, Run, runLight, type Profile } from './run.ts';
import type { Placed, Surface } from './surface.ts';
import type { Reach, Side } from './side.ts';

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

export type OpName = 'fill' | 'planes' | 'material' | 'light' | 'fringe' | 'grid' | 'stamp' | 'line' | 'area' | 'dots' | 'shade' | 'swap' | 'copy' | 'pixels';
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
	/** pixels, only from our own server: bitmap positions of the first frame per colour, worked out from the reference picture. */
	pixels?: [string, number[]][];
	points?: [number, number][];
	/** line: pixels, a colour for its lower right edge, bent through its points, thinner to the end. */
	width?: number;
	lip?: string;
	curve?: boolean;
	taper?: boolean;
	rect?: [number, number, number, number];
	by?: number;
	from?: string;
	flip?: 'x' | 'y';
	legend?: Record<string, string>;
	kind?: MaterialName;
	amount?: Amount;
	along?: 'x' | 'y' | 'z';
	size?: number;
	shift?: number;
	holes?: boolean;
	edges?: Edges;
	/** material: shades darker at the foot of everything this step paints. */
	fade?: number;
	/** horn, blade: where the light or sharp border is. */
	edge?: Side;
	/** Paint on all these cubes together, as one picture seen from this side, or rolled out along the run they form. */
	side?: Side | 'along';
	/** side: also on the far side, and on the narrow sides beside it. */
	both?: boolean;
	walls?: boolean;
	/** line, area on a side: points are places in the model. */
	space?: 'model';
	/** material: all these cubes are one surface with this section. */
	surface?: Profile | 'apart';
}

/** material and planes; a plain fill; or drawn pixel by pixel. */
/** lit: a long blade out of many pieces, whose light runs along all of them. Edges of the single pieces would show how it is built. */
export type Maker = 'ground' | 'fill' | 'hand' | 'lit';

export interface OpContext {
	bitmap: Bitmap;
	colors: Colors;
	/** Legend of the whole call. An operation's own legend is added to it. */
	legend?: Record<string, string>;
	surfaces(on: string[], side?: Side | 'along', edge?: Side, reach?: Reach): Surface[];
	/** A single face in space. undefined for strips and for the flat picture. */
	plot(surface: Surface): Plot | undefined;
	form(): Form;
	/** A face by itself, whatever the steps name. */
	face(cube: Cube, face: FaceName): Surface | null;
	/** Where the painted frame starts in the bitmap. */
	offset?: number;
	/** Bitmap pixels that were written. */
	touched: Set<number>;
	/** Pixels that got a new colour, not only another shade of the one they had, and who chose it. */
	fresh?: Map<number, Maker>;
	notes: string[];
	/** Uuids of the cubes that a step painted as one surface. */
	runs?: string[][];
	/** Cubes a step left single on purpose. */
	apart?: string[];
}

const bad = (index: number, op: PaintOp, message: string, next?: string) => new ToolError('BAD_INPUT', `Step ${index + 1} (${op.op} on ${op.on.join(', ')}): ${message}`, next ?? 'Nothing was painted. Fix this step and call again.');

/** Applies the steps in order. There is deliberately nothing random, blurred or blended in here. */
export function applyOps(ops: readonly PaintOp[], ctx: OpContext): void {
	const told = new Set<number>();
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
		if (op.op !== 'line' && op.op !== 'area' && op.points?.flat().some((v) => !Number.isInteger(v))) throw fail('points of this step are whole pixels.');
		const { bitmap, colors } = ctx;
		const write = (at: number, color: Rgba) => {
			if (at < 0) return;
			bitmap.data.set(color[3] === 0 ? CLEAR : color, at * 4);
			ctx.touched.add(at);
			if (op.op === 'shade' || op.op === 'light') return;
			if (color[3]) ctx.fresh?.set(at, (op.kind === 'blade' && limb && limb.pieces > 4) || run ? 'lit' : op.op === 'material' || op.op === 'planes' ? 'ground' : op.op === 'fill' ? 'fill' : 'hand');
			else ctx.fresh?.delete(at);
		};
		/** On a picture of a whole side one place can stand for several pixels. */
		const spots = (surface: Surface, x: number, y: number, clear = false): readonly number[] => (clear ? surface.through?.(x, y) : undefined) ?? surface.spots?.(x, y) ?? [surface.at(x, y)];
		const put = (surface: Surface, x: number, y: number, color: Rgba) => {
			for (const at of spots(surface, x, y, color[3] === 0)) write(at, color);
		};
		const surfaces = ctx.surfaces(op.on, op.side, op.edge, op);
		const turn = (surface: Surface) => {
			const plot = ctx.plot(surface);
			return plot ? ctx.form().turn(plot) : 0;
		};
		let swapped = false;
		let limb: Limb | undefined;
		let foot: [number, number] | undefined;
		let extent: ReturnType<typeof extentOf> | undefined;
		let run: Run | undefined;
		/** Runs found without being told, by cube. */
		let chains: Map<string, Run> | undefined;
		/** Pixels this step has lit. Cubes that share their pixels are lit once. */
		const lit = new Set<number>();

		if (op.op === 'pixels') {
			for (const [color, list] of op.pixels ?? []) for (const at of list) write(at + (ctx.offset ?? 0), colorOf(color));
			return;
		}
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
			/** Corners of a line or an area, on the picture, where a whole number is the middle of a pixel. */
			const corners = (least: number, what: string): Point[] => {
				const points = need(op.points, 'points');
				if (points.length < least) throw fail(what);
				if (op.space !== 'model') return points.map(([x, y]) => [x + 0.5, y + 0.5]);
				if (!surface.fromModel) throw fail('places in the model need side front, back, left, right, top or bottom.');
				return points.map((at) => surface.fromModel!(at));
			};
			const missed = () => void ctx.notes.push(`Step ${index + 1} (${op.op}) meets no pixel of ${op.on.join(', ')}. ${size}${surface.origin ? `. ${surface.origin}` : ''}.`);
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
					inRect((x, y) => put(surface, x, y, color));
					break;
				}
				case 'planes': {
					// Light from above: one flat shade per side of the shape. The eye reads the form before any detail is painted.
					const shades = colors.ramp(need(op.ramp, 'ramp'));
					const level = op.level ?? Math.ceil(shades.length / 2);
					if (level < 1 || level > shades.length) throw fail(`ramp ${op.ramp} has shades 1 to ${shades.length}.`);
					const step = Math.max(1, Math.min(shades.length, level + turn(surface)));
					inRect((x, y) => put(surface, x, y, shades[step - 1].color));
					break;
				}
				case 'material': {
					const shades = colors.ramp(need(op.ramp, 'ramp'));
					const level = op.level ?? Math.ceil(shades.length / 2);
					if (level < 1 || level > shades.length) throw fail(`ramp ${op.ramp} has shades 1 to ${shades.length}.`);
					const plot = ctx.plot(surface);
					if (!plot) throw fail(`a material needs faces of cubes, not ${surface.label}.`, 'Use cube.sides or cube.all. The drawing runs on from face to face by itself.');
					const cubes = () => surfaces.flatMap((s) => ctx.plot(s)?.cube ?? []);
					if (op.surface === 'apart') ctx.apart?.push(plot.cube.uuid);
					if (op.surface && op.surface !== 'apart') {
						if (!run) (run = new Run(ctx.form(), cubes(), op.edge)), ctx.runs?.push([...run.members]);
					} else if (op.surface !== 'apart' && !op.rows && !op.along && !LIMBS.has(op.kind!)) {
						if (!chains) {
							const found = chainsOf(ctx.form(), cubes());
							chains = new Map(found.flatMap((chain) => [...chain.members].map((uuid) => [uuid, chain] as const)));
							for (const chain of found) ctx.runs?.push([...chain.members]);
							if (found.length) ctx.notes.push(`Step ${index + 1}: ${found.map(({ members }) => `${members.size} cubes`).join(' and ')} form one bent surface each, so light and drawing run along ${found.length > 1 ? 'them' : 'it'}. Name the section yourself with surface (round, bevel, ridge, flat, hollow), or use surface "apart" for parts that are meant to be single, such as plates or vertebrae.`);
						}
						run = chains.get(plot.cube.uuid);
					}
					const profile = op.surface && op.surface !== 'apart' ? op.surface : op.kind === 'bricks' ? 'flat' : 'round';
					const marks = marksOf(plot, { run, kind: need(op.kind, 'kind'), amount: op.amount ?? 'normal', along: op.along, size: op.size, shift: op.shift ?? 0, length: ctx.form().length, limb: () => (limb ??= new Limb(ctx.form(), surfaces.flatMap((s) => ctx.plot(s)?.cube ?? []), op.edge)), ...(extent ??= extentOf(surfaces.map((s) => ctx.plot(s)))) });
					// One light over the whole surface, and shadows only where something else touches it.
					const lamp = run && runLight(run, plot, { profile, strength: STRENGTH[op.amount ?? 'normal'], shiny: SHINY.has(op.kind!), shift: op.shift ?? 0 });
					const shadow = run && lightOn(ctx.form(), plot, 'contact', run.members);
					const base = level - 1 + (run ? 0 : turn(surface));
					const fade = op.fade ?? FADE[op.kind!] ?? 0;
					const heights = (foot ??= footOf(surfaces.flatMap((s) => ctx.plot(s)?.cube ?? []), ctx.form()));
					const sink = (x: number, y: number) => (fade && heights[1] - heights[0] >= 8 ? sunk(plot, x, y, heights, fade) : 0);
					// A sliver beside another part takes the shade of a side in shadow. As a lit top it would shine as a seam.
					const covered = ctx.form().covers(plot);
					const only = op.from === undefined ? undefined : new Set(colors.ramp(op.from).map(({ color }) => toHex(color)));
					const paint = (x: number, y: number) => {
						const at = surface.at(x, y);
						if (only && (at < 0 || !only.has(toHex(readPixel(bitmap, at))))) return;
						let step = marks(x, y);
						if (lamp && step !== null) step += lamp(x, y) + shadow!(x, y);
						if (step === null && op.holes) return write(at, CLEAR);
						if (covered(x, y)) return write(at, shades[Math.max(0, level - 2)].color);
						write(at, shades[Math.max(0, Math.min(shades.length - 1, base - sink(x, y) + (step ?? -2)))].color);
					};
					if (op.rows) grid(op.rows, op.at ?? [0, 0], false, (x, y, char) => char !== KEEP && paint(x, y));
					else inRect(paint);
					if (shades.length < 5 && !told.has(index)) {
						told.add(index);
						ctx.notes.push(`Step ${index + 1}: ramp ${op.ramp} has only ${shades.length} shades, so most marks fall together. A material needs 5 or 6 close shades.`);
					}
					break;
				}
				case 'light': {
					const plot = ctx.plot(surface);
					if (!plot) throw fail(`light needs faces of cubes, not ${surface.label}.`, 'Use cube.all.');
					lightFace(surface, plot, op.edges ?? 'hard', ctx, lit, write);
					break;
				}
				case 'fringe': {
					const plot = ctx.plot(surface);
					if (!plot) throw fail(`fringe needs faces of cubes, not ${surface.label}.`, 'Use cube.sides.');
					if (Math.abs(plot.out[1]) > 0.6) {
						if (plot.out[1] < 0) inRect((x, y) => write(surface.at(x, y), CLEAR));
						break;
					}
					hangingEdge(surface, plot, op.size ?? Math.round(surface.height * 0.6), op.shift ?? 0, ctx, write);
					break;
				}
				case 'grid': {
					const look = legend();
					grid(need(op.rows, 'rows'), op.at ?? [0, 0], false, (x, y, char) => {
						const color = look(char, x, y);
						if (color) put(surface, x, y, color);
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
							if (color) put(surface, x, y, color);
						});
					}
					break;
				}
				case 'line': {
					const color = colorOf(need(op.color, 'color')), lip = op.lip === undefined ? null : colorOf(op.lip);
					const path = strokePath(corners(2, 'a line needs at least two points.'), !!op.curve), points = op.points!;
					const wide = op.width ?? 1;
					if (!surface.field && points.every((at) => inside(...at)) && points.flat().every(Number.isInteger) && wide === 1 && !lip && !op.curve && !op.taper) {
						for (let i = 1; i < points.length; i++) for (const [x, y] of linePixels(points[i - 1], points[i])) put(surface, x, y, color);
						break;
					}
					const field = fieldOf(surface);
					const hits = field.map((pixel) => strokeHit(path, pixel, wide, !!op.taper, surface.loop ? surface.width : 0));
					// The lit lower edge first, so that no line loses pixels to the edge of another.
					if (lip) field.forEach(({ at }, i) => hits[i] === 'lip' && write(at, lip));
					field.forEach(({ at }, i) => hits[i] === 'line' && write(at, color));
					if (!hits.includes('line')) missed();
					break;
				}
				case 'area': {
					const outline = strokePath(corners(3, 'an area needs at least three points.'), !!op.curve, true);
					if (op.color === undefined && op.by === undefined) throw fail('it needs "color", or "by" to shift the shades that are there.');
					const color = op.color === undefined ? null : colorOf(op.color), lip = op.lip === undefined ? null : colorOf(op.lip);
					const field = fieldOf(surface), loop = surface.loop ? surface.width : 0;
					const seen = new Set<number>();
					const within = ({ x, y }: Placed, dx = 0, dy = 0) => (loop ? [-loop, 0, loop] : [0]).some((turn) => encloses(outline, x + turn + dx, y + dy));
					for (const pixel of field) {
						if (pixel.at < 0 || seen.has(pixel.at)) continue;
						if (within(pixel)) {
							seen.add(pixel.at);
							if (color) write(pixel.at, color);
							else {
								const shade = colors.shadeOf(readPixel(bitmap, pixel.at)), ramp = shade && colors.ramp(shade.ramp);
								if (shade && ramp) write(pixel.at, ramp[Math.max(0, Math.min(ramp.length - 1, shade.step - 1 + op.by!))].color);
							}
						} else if (lip && within(pixel, -0.7, -0.7)) write(pixel.at, lip);
					}
					if (!seen.size) missed();
					break;
				}
				case 'dots': {
					const color = colorOf(need(op.color, 'color'));
					for (const point of need(op.points, 'points')) {
						if (!inside(...point)) throw fail(`${point} is outside, ${size}.`);
						put(surface, ...point, color);
					}
					break;
				}
				case 'shade': {
					const by = need(op.by, 'by');
					const seen = new Set<number>();
					let foreign = 0, ends = 0;
					const shift = (x: number, y: number) => {
						for (const at of spots(surface, x, y)) {
							// A pixel named twice in one step moves once.
							if (at < 0 || seen.has(at)) continue;
							seen.add(at);
							const now = readPixel(bitmap, at);
							if (now[3] === 0) continue;
							const next = colors.step(now, by);
							if (!next) foreign++;
							else if (sameColor(next, now)) ends++;
							else write(at, next);
						}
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
					inRect((x, y) => {
						for (const at of spots(surface, x, y)) {
							if (at < 0 || !sameColor(readPixel(bitmap, at), from)) continue;
							write(at, to);
							swapped = true;
						}
					});
					// Twins that share pixels were already done with the first of them.
					if (!swapped && surface === surfaces.at(-1)) ctx.notes.push(`Step ${index + 1}: no ${op.from} (${toHex(from)}) on these faces.`);
					break;
				}
				case 'copy': {
					if (op.side) throw fail('copy works from face to face, without side.');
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

/** A run: shades between its light and its dark side. */
const STRENGTH: Record<Amount, number> = { calm: 1.7, normal: 2.5, rich: 3.4 };
/** They bring their own long form. */
const LIMBS = new Set<MaterialName>(['horn', 'blade']);
const SHINY = new Set<MaterialName>(['metal', 'blade', 'fitting', 'horn']);

/** Animals are light on the back and dark at the feet. Without that every leg looks like every other part. */
const FADE: Partial<Record<MaterialName, number>> = { fur: 2, coat: 2, skin: 1, scales: 1, feathers: 1 };
function footOf(cubes: readonly Cube[], form: Form): [number, number] {
	const heights = [...new Set(cubes)].flatMap((cube) => form.corners(cube).map(([, y]) => y));
	return [Math.min(...heights), Math.max(...heights)];
}
/** Zones from top to bottom with a border of hanging locks. Nothing is blended. */
function sunk(plot: Plot, x: number, y: number, [low, high]: [number, number], fade: number): number {
	if (Math.abs(plot.out[1]) > 0.6) return 0;
	const at = plot.world(x, y);
	const column = Math.floor(at[Math.abs(plot.out[0]) > 0.7 ? 2 : 0] * plot.density) + (plot.out[0] > 0 || plot.out[2] > 0 ? 5 : 0);
	const fine = fineness(plot), lock = fine > 1 ? lockAt(column >> 1) + lockAt((column + 1) >> 1) : lockAt(column);
	const height = (at[1] + (lock * 0.9) / plot.density - low) / (high - low);
	// The darkest zone is the lowest quarter, the last border lies a little above the middle.
	for (let k = fade; k > 0; k--) if (height < 0.58 - (0.36 * (k - 1)) / Math.max(1, fade - 1)) return k;
	return 0;
}

type Write = (at: number, color: Rgba) => void;
/** Eyes, sockets and gems have a light of their own. */
const isAccent = (colors: Colors, color: Rgba) => {
	const shade = colors.shadeOf(color);
	return !shade || colors.ramp(shade.ramp).length < 4;
};
/** Every pixel once, also where cubes share them. `only`: leave the others as they are. */
export function lightFace(surface: Surface, plot: Plot, edges: Edges, { form, colors, bitmap }: Pick<OpContext, 'form' | 'colors' | 'bitmap'>, done: Set<number>, write: Write, only?: ReadonlyMap<number, Maker>): void {
	let steps: ReturnType<typeof lightOn> | undefined, contact: typeof steps;
	for (let y = 0; y < surface.height; y++) {
		for (let x = 0; x < surface.width; x++) {
			const at = surface.at(x, y);
			if (at < 0 || done.has(at) || (only && !only.has(at)) || only?.get(at) === 'lit') continue;
			done.add(at);
			const now = readPixel(bitmap, at);
			if (now[3] === 0 || isAccent(colors, now)) continue;
			steps ??= lightOn(form(), plot, edges);
			// What a hand chose keeps its order: it only falls into the shadow of another part, by one shade.
			const by = only?.get(at) === 'hand' ? Math.max(-1, Math.min(0, (contact ??= lightOn(form(), plot, 'contact'))(x, y))) : steps(x, y);
			const next = by && colors.step(now, by, by > 0);
			if (next && !sameColor(next, now)) write(at, next);
		}
	}
}

/** Slivers between overlapping parts take the shade that looks like the face beside them, although the game lights them differently. */
export function closeSeams(cube: Cube, { face, plot, form, colors, bitmap }: Pick<OpContext, 'face' | 'plot' | 'form' | 'colors' | 'bitmap'>, write: Write): void {
	const sides = (['north', 'east', 'south', 'west', 'up', 'down'] as const).flatMap((name) => {
		const surface = face(cube, name), at = surface && plot(surface);
		return surface && at ? [{ surface, plot: at }] : [];
	});
	for (const { surface, plot: own } of sides) {
		const narrow = form().sliver(own);
		for (let y = 0; y < surface.height; y++) for (let x = 0; x < surface.width; x++) {
			const at = surface.at(x, y), now = readPixel(bitmap, at), mine = colors.shadeOf(now);
			if (at < 0 || !now[3] || !mine || !narrow(x, y)) continue;
			const next = form().beside(own, x, y, sides.map((side) => side.plot));
			const source = next && sides.find((side) => side.plot === next.plot)!;
			const color = source && readPixel(bitmap, source.surface.at(next.x, next.y));
			// Beside an eye or a line of another material it stays what it is.
			if (!color?.[3] || colors.shadeOf(color)?.ramp !== mine.ramp) continue;
			const ratio = dayOn(next!.plot.out) / dayOn(own.out);
			const closest = (shades: readonly Shade[]) => shades.reduce((a, b) => (unlike(b.color, color, ratio) < unlike(a.color, color, ratio) ? b : a));
			let best = closest(colors.ramp(mine.ramp));
			// Only where the ramp ends before it is dark enough: a dark shade of another material looks more alike than its own darkest.
			if (best.step === 1) {
				const other = closest(colors.shades);
				if (unlike(other.color, color, ratio) < unlike(best.color, color, ratio) * 0.35 && colors.ramp(other.ramp).length > 3) best = other;
			}
			if (!sameColor(best.color, now)) write(at, best.color);
		}
	}
}
const unlike = (shade: Rgba, color: Rgba, ratio: number) => [2, 4, 3].reduce((sum, weight, i) => sum + weight * (shade[i] - color[i] * ratio) ** 2, 0);

/** Tufts 2 or 3 pixels wide, no two neighbours of the same length. */
const TUFTS = [0, 2, 3, 1, -1, -1, 1, 4, 5, 3, 0, -2, -1, 2, 2, 0, -1, 1, 3, 1, -2, -2, 0, 2];
/** Tears the lower edge of a shell, darkens the tips and throws their shadow on what lies below. */
function hangingEdge(surface: Surface, plot: Plot, length: number, shift: number, ctx: OpContext, write: Write): void {
	const { colors, bitmap } = ctx, form = ctx.form(), fine = fineness(plot);
	const start = Math.round((plot.across.sign > 0 ? plot.cube.from[plot.across.axis] : -plot.cube.to[plot.across.axis]) * plot.density) + { north: 0, east: 7, south: 13, west: 19, up: 0, down: 0 }[plot.face] + shift * 5;
	const darker = (at: number, by: number) => {
		const now = readPixel(bitmap, at), next = at >= 0 && now[3] ? colors.step(now, by) : null;
		if (next) write(at, next);
	};
	for (let x = 0; x < surface.width; x++) {
		// Twice as fine: tufts keep their size and come to a point.
		const tuft = fine > 1 ? pick(TUFTS, (start + x) >> 1) + pick(TUFTS, (start + x + 1) >> 1) : pick(TUFTS, start + x);
		const depth = Math.max(1, length + tuft * (length > 3 ? 1 : 0.5) | 0);
		for (let y = depth; y < surface.height; y++) write(surface.at(x, y), CLEAR);
		// Nothing hangs here: no shadow either.
		if (depth > surface.height || !readPixel(bitmap, surface.at(x, depth - 1))[3]) continue;
		darker(surface.at(x, depth - 1), -2);
		for (let y = Math.max(1, depth - 1 - fine); y < depth - 1; y++) darker(surface.at(x, y), -1);
		for (let y = depth; y < Math.min(depth + 2 * fine, surface.height + 1); y++) {
			const hit = form.behind(plot.world(x, y), plot.out, 3, plot.cube.uuid);
			const below = hit && ctx.face(hit.cube, hit.face);
			if (below) darker(below.at(Math.floor(hit.s * below.width), Math.floor(hit.t * below.height)), y < depth + fine ? -2 : -1);
		}
	}
}

function extentOf(plots: (Plot | undefined)[]) {
	const cubes = plots.flatMap((plot) => plot?.cube ?? []);
	const side = (pick: (...values: number[]) => number, end: 'from' | 'to') => [0, 1, 2].map((axis) => pick(...cubes.map((cube) => cube[end][axis]))) as [number, number, number];
	return { from: side(Math.min, 'from'), to: side(Math.max, 'to') };
}

type Point = readonly [number, number];
/** Straight pieces, or a curve through all points (Catmull and Rom), `round` back to the first one. */
/** Every pixel of a surface with its exact place on the picture. */
const fieldOf = (surface: Surface): readonly Placed[] => surface.field ?? Array.from({ length: surface.width * surface.height }, (_, i) => ({ at: surface.at(i % surface.width, Math.floor(i / surface.width)), x: (i % surface.width) + 0.5, y: Math.floor(i / surface.width) + 0.5, off: false }));
function encloses(outline: readonly Point[], x: number, y: number): boolean {
	let inside = false;
	for (let i = 0, k = outline.length - 1; i < outline.length; k = i++) {
		const [a, b] = [outline[i], outline[k]];
		if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
	}
	return inside;
}
function strokePath(points: readonly Point[], curve: boolean, round = false): Point[] {
	if (!curve || points.length < 3) return [...points];
	const n = points.length, at = (i: number) => points[round ? (i + n) % n : Math.max(0, Math.min(n - 1, i))], out: Point[] = [points[0]];
	for (let i = 0; i < (round ? n : n - 1); i++) {
		const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)], steps = Math.max(2, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) * 2));
		for (let k = 1; k <= steps; k++) {
			const t = k / steps, one = (n: 0 | 1) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3);
			out.push([one(0), one(1)]);
		}
	}
	return out;
}
/** Is this pixel on the stroke, or on its lit edge to the lower right? */
function strokeHit(path: readonly Point[], pixel: Placed, width: number, taper: boolean, loop: number): 'line' | 'lip' | null {
	let best: 'line' | 'lip' | null = null, done = 0;
	const total = path.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0), 0) || 1;
	for (let i = 1; i < path.length; i++) {
		const [a, b] = [path[i - 1], path[i]], d: Point = [b[0] - a[0], b[1] - a[1]], length = Math.hypot(...d) || 1e-6;
		for (const turn of loop ? [-loop, 0, loop] : [0]) {
			const p: Point = [pixel.x + turn - a[0], pixel.y - a[1]], t = Math.max(0, Math.min(1, (p[0] * d[0] + p[1] * d[1]) / length ** 2));
			const away: Point = [p[0] - d[0] * t, p[1] - d[1] * t];
			const half = (taper ? Math.max(0.35, width * (1 - 0.75 * ((done + t * length) / total))) : width) / 2;
			// On the raster itself one pixel per step along the longer side, like any line. Turned pixels are taken a little generously.
			const flat = Math.abs(d[0]) >= Math.abs(d[1]), ends = t > 0 && t < 1;
			const off = !pixel.off && width === 1 && ends ? Math.abs(flat ? p[1] - (p[0] * d[1]) / (d[0] || 1e-6) : p[0] - (p[1] * d[0]) / (d[1] || 1e-6)) + 1e-6 : Math.hypot(...away) - (pixel.off ? 0.1 : 0);
			if (off <= half + 1e-5) return 'line';
			if (off <= half + 1 && away[0] + away[1] > 0) best = 'lip';
		}
		done += length;
	}
	return best;
}

/** One pixel per step along the longer axis: no doubled corners. */
export function linePixels([x0, y0]: [number, number], [x1, y1]: [number, number]): [number, number][] {
	const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
	if (!steps) return [[x0, y0]];
	return Array.from({ length: steps + 1 }, (_, i) => [Math.round(x0 + ((x1 - x0) * i) / steps), Math.round(y0 + ((y1 - y0) * i) / steps)]);
}
