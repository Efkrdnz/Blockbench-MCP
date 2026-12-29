import type { Cube, Vec3 } from '@bbmcp/contract';
import { pick, strokeAt, type Plot } from './form.ts';
import { bladeMarks, hornMarks, type Limb } from './limb.ts';
import { TILES, type Tile, type TileName } from './tiles.ts';

export const MATERIALS = ['wood', 'bark', 'stone', 'boulder', 'cobble', 'bricks', 'metal', 'blade', 'bone', 'horn', 'fur', 'feathers', 'scales', 'skin', 'leather', 'cloth', 'wrap', 'moss', 'leaves'] as const;
export type MaterialName = (typeof MATERIALS)[number];
export type Amount = 'calm' | 'normal' | 'rich';
export interface MaterialOptions {
	kind: MaterialName;
	amount: Amount;
	/** Editor axis the grain, the folds or the rows of plates follow. Default: down for soft materials, the longest side for wood and bone. */
	along?: 'x' | 'y' | 'z';
	/** Board, brick or band width in pixels. */
	size?: number;
	/** Moves the drawing, so that two parts do not show the same marks. */
	shift: number;
	/** All cubes of this step as one long part, for `horn` and `blade`. */
	limb: () => Limb;
	/** Extent of everything painted in this step, in editor coordinates: a tusk made of four cubes is one bone. */
	from: Vec3;
	to: Vec3;
}
/** Steps along the ramp away from the base shade, or null for a gap to look through. */
export type Marks = (x: number, y: number) => number | null;

const STEPS: Record<string, number> = { D: -2, d: -1, ',': -1, "'": 1, l: 1, L: 2 };
const SIDE = { north: 0, east: 5, south: 9, west: 3, up: 7, down: 12 } as const;
const wrap = (v: number, n: number) => ((v % n) + n) % n;
const axisIndex = (axis: 'x' | 'y' | 'z') => 'xyz'.indexOf(axis);
const sizeOf = (cube: Cube) => cube.to.map((v, i) => v - cube.from[i]) as Vec3;
/** Upright when nothing is longer. */
const longest = (size: readonly number[]) => (size[1] >= Math.max(size[0], size[2]) ? 1 : size[0] >= size[2] ? 0 : 2);

const cubeTurn = ({ rotation: [x, y, z] }: Cube) => Math.abs(x) + 2 * Math.abs(y) + 3 * Math.abs(z);

function mark(char: string, amount: Amount): number | null {
	if (amount === 'calm' && (char === ',' || char === "'")) return 0;
	if (char === '_') return null;
	const step = STEPS[char] ?? 0;
	if (amount === 'calm' && Math.abs(step) === 2) return Math.sign(step);
	return step;
}

/** Place of a pixel on the model's own grid. The same for all parts that lie in one plane, so drawings run on. */
function place(plot: Plot) {
	const { cube, across, down, density } = plot;
	const start = (side: Plot['across']) => Math.round((side.sign > 0 ? cube.from[side.axis] : -cube.to[side.axis]) * density);
	const [ox, oy] = [start(across), start(down)];
	return (x: number, y: number): [number, number] => [ox + x, oy + y];
}

/** `flow`: the axis strokes follow; a face that looks along it takes its longer side instead. Without it the drawing stands upright. */
function tiled(name: TileName, plot: Plot, options: MaterialOptions, flow?: number): Marks {
	// On a strip a few pixels wide small marks turn into camouflage.
	const amount = Math.min(plot.width, plot.height) < 4 ? 'calm' : options.amount;
	const tile: Tile = TILES[name], at = place(plot), rows = tile.rows;
	const turned = plot.through === flow ? plot.width > plot.height : plot.across.axis === flow;
	const flip = flow !== undefined && (tile.run === 'across') !== turned;
	const [height, width] = [rows.length, rows[0].length];
	// Turned parts do not lie in one plane with others. They get their own piece of the drawing.
	const shift = options.shift * 5 + SIDE[plot.face] + Math.round(cubeTurn(plot.cube));
	return (x, y) => {
		const [px, py] = at(x, y);
		const [u, v] = flip ? [py, px] : [px, py];
		return mark(rows[wrap(v + shift * 3, height)][wrap(u + shift, width)], amount);
	};
}

/** Boards with seams, butt joints and end grain. Narrow parts are one piece of wood. */
function wood(plot: Plot, options: MaterialOptions): Marks {
	const size = sizeOf(plot.cube);
	const least = Math.min(...size);
	// A chest or a crate: every side is boarded on its own and shows no end grain.
	const crate = !options.along && least * plot.density >= 6;
	const flat = plot.down.axis === 1 ? plot.across.axis : size[plot.across.axis] >= size[plot.down.axis] ? plot.across.axis : plot.down.axis;
	const flow = crate ? flat : options.along ? axisIndex(options.along) : longest(size);
	const others = [0, 1, 2].filter((axis) => axis !== flow).sort((a, b) => size[b] - size[a]);
	const broad = crate ? 3 - flow - plot.through : others[0], thin = crate ? plot.through : others[1];
	const px = size.map((v) => Math.max(1, Math.round(v * plot.density)));
	const board = options.size ?? 4;
	const boards = px[broad] >= board * 1.5 ? Math.max(1, Math.round(px[broad] / board)) : 1;
	/** Board boundaries in pixels from the cube's lower side. */
	const cuts = Array.from({ length: boards + 1 }, (_, i) => Math.round((i * px[broad]) / boards));
	const thickness = plot.across.axis === flow ? plot.height : plot.width;
	const grain = tiled(plot.through !== flow && thickness < 10 || boards > 1 ? 'streak' : 'grain', plot, options, flow);
	const pixel = (x: number, y: number) => {
		const out: Vec3 = [0, 0, 0];
		out[plot.across.axis] = plot.across.sign > 0 ? x : px[plot.across.axis] - 1 - x;
		out[plot.down.axis] = plot.down.sign > 0 ? y : px[plot.down.axis] - 1 - y;
		return out;
	};
	const sign = plot.across.axis === broad ? plot.across.sign : plot.down.axis === broad ? plot.down.sign : 0;
	const seed = options.shift * 3 + Math.round(plot.cube.from[thin] + plot.cube.from[broad]);
	return (x, y) => {
		const p = pixel(x, y);
		const b = p[broad];
		const index = Math.max(0, cuts.findIndex((cut) => b < cut) - 1);
		const [low, high] = [cuts[index], cuts[index + 1]];
		// Rows of a board as seen: a lit edge, the board, its lower side turning away, the gap to the next one.
		const tall = high - low, row = sign > 0 ? b - low : high - 1 - b, last = sign > 0 ? index < boards - 1 : index > 0;
		const lane = p[flow] + index * 7 + seed;
		if (sign && boards > 1 && last && row === tall - 1) return -3;
		if (plot.through === flow) {
			// Year rings around a heart that lies outside the board.
			const middle = (low + high - 1) / 2 + pick([1.5, -2, 0.5], index + seed), t = p[thin] + pick([4, 6, 5], index);
			return Math.floor(Math.hypot(b - middle, t)) % 3 === 0 ? -1 : 0;
		}
		if (plot.through !== broad && px[flow] >= 16 && boards > 1) {
			const joint = Math.round(px[flow] * pick([0.62, 0.3, 0.8, 0.45], index + seed));
			if (p[flow] === joint) return -3;
			// The nails that hold both ends.
			if (tall > 3 && row === Math.floor((tall - 1) / 2) && Math.abs(p[flow] - joint) === 2) return -2;
		}
		if (!sign || boards === 1) return grain(x, y);
		if (row === 0 && strokeAt(lane)) return 1;
		if (tall > 3 && row === tall - (last ? 2 : 1) && !strokeAt(lane * 3)) return -1;
		// Boards from different trees.
		const tone = pick([0, 0, -1, 0, 0, 0, -1], index * 2 + seed + SIDE[plot.face]);
		return (grain(x + index * 11, y + index * 11) ?? 0) + tone;
	};
}

function bricks(plot: Plot, options: MaterialOptions): Marks {
	const at = place(plot), tall = options.size ?? 4, long = tall * 2;
	return (x, y) => {
		const [px, py] = at(x, y);
		const row = Math.floor(py / tall), shifted = px + (row % 2 ? tall : 0) + options.shift;
		const inRow = wrap(py, tall), inBrick = wrap(shifted, long), brick = Math.floor(shifted / long);
		if (inRow === tall - 1 || inBrick === long - 1) return -2;
		const tone = pick([0, 0, 1, 0, -1, 0, 0, 0, -1, 1, 0], brick * 3 + row * 5 + SIDE[plot.face]);
		if (inRow === 0 && strokeAt(shifted + row * 5)) return tone + 1;
		if (inRow === tall - 2 && inBrick > long - 5) return tone - 1;
		return tone;
	};
}

/** How a break wanders sideways, row by row: runs of different length, never one pixel per row. */
const BREAKS = [[0, 0, 1, 3, 3, 3, 4, 4, 6, 7, 7, 7, 8, 10, 10, 11, 11, 11, 13, 14, 14, 16], [0, 1, 1, 1, 2, 4, 4, 5, 5, 5, 7, 7, 8, 8, 10, 11, 11, 12, 12, 14, 15, 15], [0, 0, 0, 1, 1, 2, 2, 4, 4, 4, 5, 6, 6, 6, 8, 8, 9, 9, 11, 11, 11, 12]];
/** Raw rock: two or three planes that meet in a chipped, lit ridge. No spots. */
function boulder(plot: Plot, options: MaterialOptions): Marks {
	if (Math.min(plot.width, plot.height) < 6) return () => 0;
	const seed = options.shift + SIDE[plot.face] + Math.round(Math.abs(plot.cube.from[0]) + plot.cube.from[1] * 3 + Math.abs(plot.cube.from[2]) * 5);
	// Some planes part upright, some lie on each other: no two faces in a row show the same break.
	const lying = seed % 3 === 1, [width, height] = lying ? [plot.height, plot.width] : [plot.width, plot.height];
	const mirrored = !lying && seed % 2 === 1, line = pick(BREAKS, seed), slope = pick([1, 0.7, 1.3], seed >> 1);
	const start = Math.round(width * pick([0.45, 0.62, 0.3, 0.55], seed)), low = Math.round(height * pick([0.68, 0.8, 0.74], seed));
	const border = (y: number) => start - Math.round((line[Math.min(line.length - 1, y)] - line[Math.min(line.length - 1, height >> 1)]) * slope);
	return (px, py) => {
		const [x0, y] = lying ? [py, px] : [px, py];
		const x = mirrored ? width - 1 - x0 : x0, gap = x - border(y);
		// The third plane: a chip out of the foot, on the lighter side.
		if (options.amount !== 'calm' && gap < -1 && y >= low + Math.floor(line[Math.min(line.length - 1, x + 2)] / 3)) return y === low + Math.floor(line[Math.min(line.length - 1, x + 2)] / 3) ? 1 : -1;
		if (gap >= 0) return options.amount === 'rich' && gap > width * 0.35 && y > height * 0.6 ? -2 : -1;
		return gap === -1 && strokeAt(y * 2 + seed) ? 1 : 0;
	};
}

/** Smooth: one glint across and long quiet areas. */
function metal(plot: Plot, options: MaterialOptions): Marks {
	const { width, height } = plot;
	const span = width + height, start = Math.round(span * 0.28) + (options.shift % 3);
	return (x, y) => {
		if (width < 4 || height < 4) return 0;
		const k = x + y - start;
		// The glint breaks off once: polished, but used.
		if (k >= 0 && k < Math.max(2, Math.round(span / 12))) return options.amount !== 'calm' && y === Math.round(height * 0.45) ? 0 : 1;
		if (x + y > span * 0.78) return -1;
		return 0;
	};
}

/** Cracks run along the whole bone, even when it is made of several cubes. */
function bone(plot: Plot, options: MaterialOptions): Marks {
	const reach = options.to.map((v, i) => v - options.from[i]);
	const flow = options.along ? axisIndex(options.along) : longest(reach);
	// A tooth made of slices: marks on each of them would cut it apart. Its form is drawn by hand.
	if (Math.min(plot.width, plot.height) < 5) return () => 0;
	return tiled('bone', plot, options, flow);
}

/** Cord or leather strip wound around the part, each turn a little slanted. */
function wound(plot: Plot, options: MaterialOptions): Marks {
	const flow = axisIndex(options.along ?? 'y');
	const at = place(plot), band = options.size ?? 3;
	// Too narrow to show a slant, which would become a checkerboard: level turns.
	const size = sizeOf(plot.cube), narrow = Math.min(...[0, 1, 2].filter((axis) => axis !== flow).map((axis) => size[axis])) * plot.density < 6;
	if (plot.through === flow) return () => 0;
	const sideways = plot.across.axis === flow;
	// A lashing of one or two turns: the row that turns away is the lower one, wherever the part sits.
	const long = sideways ? plot.width : plot.height;
	if (long <= band + 1) return (x, y) => (long > 1 && (sideways ? x : y) === long - 1 ? -2 : 0);
	return (x, y) => {
		const [px, py] = at(x, y);
		const [v, u] = sideways ? [px, py] : [py, px];
		const k = wrap(v + (narrow ? 0 : Math.floor(wrap(u, plot.width) / 3)) + options.shift, band);
		return k === band - 1 ? (band > 2 ? -2 : -1) : k === 0 && band > 2 && strokeAt(u + v) ? 1 : 0;
	};
}

export function marksOf(plot: Plot, options: MaterialOptions): Marks {
	const flow = options.along && axisIndex(options.along);
	switch (options.kind) {
		case 'wood': return wood(plot, options);
		case 'bricks': return bricks(plot, options);
		case 'boulder': return boulder(plot, options);
		case 'metal': return metal(plot, options);
		case 'bone': return bone(plot, options);
		case 'wrap': return wound(plot, options);
		case 'horn':
		case 'blade': {
			const place = options.limb().on(plot), marks = options.kind === 'horn' ? hornMarks : bladeMarks;
			return (x, y) => marks(place(x, y), options.shift * 7, options.amount === 'calm');
		}
		case 'bark': return tiled('bark', plot, options, flow ?? longest(sizeOf(plot.cube)));
		case 'fur':
		case 'cloth':
		case 'feathers': {
			// Hair hangs down the sides and lies along the back, from the front to the tail.
			const back = options.to[0] - options.from[0] > options.to[2] - options.from[2] ? 0 : 2;
			return tiled(options.kind, plot, options, flow ?? (plot.through === 1 ? back : 1));
		}
		default: return tiled(options.kind, plot, options, flow);
	}
}
