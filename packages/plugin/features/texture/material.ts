import type { Cube, Vec3 } from '@bbmcp/contract';
import { FINE_TILES } from './fine.ts';
import { fineness, pick, strokeAt, type Plot } from './form.ts';
import { bladeMarks, hornMarks, type Limb } from './limb.ts';
import type { Run } from './run.ts';
import { TILES, type Tile, type TileName } from './tiles.ts';

export const MATERIALS = ['wood', 'bark', 'stone', 'boulder', 'cobble', 'bricks', 'metal', 'blade', 'fitting', 'bone', 'horn', 'fur', 'coat', 'feathers', 'scales', 'skin', 'leather', 'cloth', 'wrap', 'moss', 'leaves'] as const;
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
	/** These cubes are one surface: every drawing runs along it. */
	run?: Run;
	/** Axis from head to tail of the whole model. */
	length: 0 | 2;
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
	const amount = Math.min(plot.width, plot.height) < 4 * fineness(plot) ? 'calm' : options.amount;
	const tile: Tile = (fineness(plot) > 1 ? FINE_TILES : TILES)[name], at = place(plot), rows = tile.rows;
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
	const size = sizeOf(plot.cube), fine = fineness(plot);
	const least = Math.min(...size);
	// A chest or a crate: every side is boarded on its own and shows no end grain.
	const crate = !options.along && least * plot.density >= 6 * fine;
	const flat = plot.down.axis === 1 ? plot.across.axis : size[plot.across.axis] >= size[plot.down.axis] ? plot.across.axis : plot.down.axis;
	const flow = crate ? flat : options.along ? axisIndex(options.along) : longest(size);
	const others = [0, 1, 2].filter((axis) => axis !== flow).sort((a, b) => size[b] - size[a]);
	const broad = crate ? 3 - flow - plot.through : others[0], thin = crate ? plot.through : others[1];
	const px = size.map((v) => Math.max(1, Math.round(v * plot.density)));
	const board = options.size ?? 4 * fine;
	const boards = px[broad] >= board * 1.5 ? Math.max(1, Math.round(px[broad] / board)) : 1;
	/** Board boundaries in pixels from the cube's lower side. */
	const cuts = Array.from({ length: boards + 1 }, (_, i) => Math.round((i * px[broad]) / boards));
	const thickness = plot.across.axis === flow ? plot.height : plot.width;
	const grain = tiled(plot.through !== flow && thickness < 10 * fine || boards > 1 ? 'streak' : 'grain', plot, options, flow);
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
			return Math.floor(Math.hypot(b - middle, t)) % (3 * fine) === 0 ? -1 : 0;
		}
		if (plot.through !== broad && px[flow] >= 16 * fine && boards > 1) {
			const joint = Math.round(px[flow] * pick([0.62, 0.3, 0.8, 0.45], index + seed));
			if (p[flow] === joint) return -3;
			// The nails that hold both ends.
			if (fine === 1 && tall > 3 && row === Math.floor((tall - 1) / 2) && Math.abs(p[flow] - joint) === 2) return -2;
			if (fine > 1) {
				const off = p[flow] - joint, side = off < 0 ? off + 5 : off - 4, from = Math.floor(tall / 2) - 2;
				// Nail heads of 2 x 2 px, lit at the upper left.
				if ((side === 0 || side === 1) && (row === from || row === from + 1)) return side === 0 && row === from ? 0 : -2;
				if (off === 1 && row > 0) return 1;
				if (off === -1 && strokeAt(row * 3 + index)) return -1;
			}
		}
		if (!sign || boards === 1) return grain(x, y);
		if (row === 0 && strokeAt(lane)) return 1;
		if (tall > 3 && row === tall - (last ? 2 : 1) && (fine > 1 ? strokeAt(lane) : !strokeAt(lane * 3))) return -1;
		if (fine > 1 && row === 1 && !strokeAt(lane * 5 + 3)) return 1;
		// Boards from different trees.
		const tone = pick([0, 0, -1, 0, 0, 0, -1], index * 2 + seed + SIDE[plot.face]);
		return (grain(x + index * 11, y + index * 11) ?? 0) + tone;
	};
}

function bricks(plot: Plot, options: MaterialOptions): Marks {
	const at = place(plot), fine = fineness(plot), tall = options.size ?? 4 * fine, long = tall * 2;
	return (x, y) => {
		const [px, py] = at(x, y);
		const row = Math.floor(py / tall), shifted = px + (row % 2 ? tall : 0) + options.shift;
		const inRow = wrap(py, tall), inBrick = wrap(shifted, long), brick = Math.floor(shifted / long);
		if (inRow === tall - 1 || inBrick === long - 1) return -2;
		const tone = pick([0, 0, 1, 0, -1, 0, 0, 0, -1, 1, 0], brick * 3 + row * 5 + SIDE[plot.face]);
		if (fine > 1) {
			// A corner has broken off here and there, and the stone is lit where the break faces up.
			const chip = pick([0, 3, 0, 0, 2, 0, 4], brick + row * 3), corner = inBrick + inRow;
			if (chip && corner < chip) return corner === chip - 1 ? 1 : -2;
			if (inBrick === 0 && inRow < tall - 3) return tone + 1;
			if (inBrick === long - 2 || (inRow === tall - 2 && strokeAt(shifted))) return tone - 1;
			if (inRow > 1 && inRow < tall - 3 && pick([0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0], shifted * 5 + row * 7 + inRow * 3) && strokeAt(shifted + inRow * 11)) return tone - Number(!strokeAt(shifted * 3 + inRow));
		}
		if (inRow === 0 && strokeAt(shifted + row * 5)) return tone + 1;
		if (inRow === tall - 2 && inBrick > long - 5) return tone - 1;
		return tone;
	};
}

/** How a break wanders sideways, row by row: runs of different length, never one pixel per row. */
const BREAKS = [[0, 0, 1, 3, 3, 3, 4, 4, 6, 7, 7, 7, 8, 10, 10, 11, 11, 11, 13, 14, 14, 16], [0, 1, 1, 1, 2, 4, 4, 5, 5, 5, 7, 7, 8, 8, 10, 11, 11, 12, 12, 14, 15, 15], [0, 0, 0, 1, 1, 2, 2, 4, 4, 4, 5, 6, 6, 6, 8, 8, 9, 9, 11, 11, 11, 12]];
/** Raw rock: two or three planes that meet in a chipped, lit ridge. No spots. */
function boulder(plot: Plot, options: MaterialOptions): Marks {
	const fine = fineness(plot);
	if (Math.min(plot.width, plot.height) < 6 * fine) return () => 0;
	const seed = options.shift + SIDE[plot.face] + Math.round(Math.abs(plot.cube.from[0]) + plot.cube.from[1] * 3 + Math.abs(plot.cube.from[2]) * 5);
	// Some planes part upright, some lie on each other: no two faces in a row show the same break.
	const lying = seed % 3 === 1, [width, height] = lying ? [plot.height, plot.width] : [plot.width, plot.height];
	const mirrored = !lying && seed % 2 === 1, line = pick(BREAKS, seed), slope = pick([1, 0.7, 1.3], seed >> 1);
	const start = Math.round(width * pick([0.45, 0.62, 0.3, 0.55], seed)), low = Math.round(height * pick([0.68, 0.8, 0.74], seed));
	const at = (y: number) => line[Math.max(0, Math.min(line.length - 1, Math.floor(y / fine)))] * fine;
	const border = (y: number) => start - Math.round((at(y) - at(height >> 1)) * slope);
	return (px, py) => {
		const [x0, y] = lying ? [py, px] : [px, py];
		const x = mirrored ? width - 1 - x0 : x0, gap = x - border(y);
		// The third plane: a chip out of the foot, on the lighter side.
		const chip = low + Math.floor(at(x + 2 * fine) / 3);
		if (options.amount !== 'calm' && gap < -fine && y >= chip) return y === chip ? 1 : -1;
		// Twice as fine: the ridge is lit over two pixels and a broken groove runs below it.
		if (fine > 1 && gap === 0 && strokeAt((y >> 1) + seed)) return -2;
		if (fine > 1 && gap === -2 && strokeAt((y >> 1) * 5 + seed)) return 1;
		if (gap >= 0) return options.amount === 'rich' && gap > width * 0.35 && y > height * 0.6 ? -2 : -1;
		return gap === -1 && (fine > 1 ? strokeAt((y >> 1) + seed) : strokeAt(y * 2 + seed)) ? 1 : 0;
	};
}

/** Where, as a share of the face, and how long in pixels. A dark line with its lit lip. */
const SCRATCHES = [[0.12, 0.62, 7], [0.55, 0.3, 4], [0.7, 0.7, 5]] as const;
/** Smooth: one glint across and long quiet areas. */
function metal(plot: Plot, options: MaterialOptions): Marks {
	const { width, height } = plot, fine = fineness(plot);
	const span = width + height, start = Math.round(span * 0.28) + (options.shift % 3);
	return (x, y) => {
		if (width < 4 * fine || height < 4 * fine) return 0;
		const k = x + y - start;
		// The glint breaks off once: polished, but used.
		if (k >= 0 && k < Math.max(2, Math.round(span / 12))) return options.amount !== 'calm' && y === Math.round(height * 0.45) ? 0 : 1;
		// A second, thin glint beside the broad one, and a few scratches across.
		if (fine > 1 && k === Math.round(span / 12) + 2) return strokeAt((y >> 2) + options.shift) ? 1 : 0;
		if (x + y > span * 0.78) return -1;
		if (fine > 1 && options.amount !== 'calm') {
			for (const [sx, sy, long] of SCRATCHES) {
				const u = x - Math.round(width * wrap(sx + options.shift * 0.23, 1)), v = y - Math.round(height * sy);
				if (u >= 0 && u < long && (v === u >> 1 || v === (u >> 1) + 1)) return v === u >> 1 ? -1 : 1;
			}
		}
		return 0;
	};
}

/** Cracks run along the whole bone, even when it is made of several cubes. */
function bone(plot: Plot, options: MaterialOptions): Marks {
	const reach = options.to.map((v, i) => v - options.from[i]);
	const flow = options.along ? axisIndex(options.along) : longest(reach);
	// Large quiet planes, as on a skull. Cracks are for the hand.
	if (options.amount === 'calm') return () => 0;
	// A tooth made of slices: marks on each of them would cut it apart. Its form is drawn by hand.
	if (Math.min(plot.width, plot.height) < 5 * fineness(plot)) return () => 0;
	return tiled('bone', plot, options, flow);
}

/** Cord or leather strip wound around the part, each turn a little slanted. */
function wound(plot: Plot, options: MaterialOptions): Marks {
	const flow = axisIndex(options.along ?? 'y');
	const at = place(plot), fine = fineness(plot), band = options.size ?? fine > 1 ? 4 : 3;
	// Too narrow to show a slant, which would become a checkerboard: level turns.
	const size = sizeOf(plot.cube), narrow = Math.min(...[0, 1, 2].filter((axis) => axis !== flow).map((axis) => size[axis])) * plot.density < 6 * fine;
	if (plot.through === flow) return () => 0;
	const sideways = plot.across.axis === flow;
	// A lashing of one or two turns: the row that turns away is the lower one, wherever the part sits.
	const long = sideways ? plot.width : plot.height;
	if (long <= band + 1) return (x, y) => {
		const row = sideways ? x : y;
		return long > 1 && row === long - 1 ? -2 : long > 3 && row === long - 2 ? -1 : long > 3 && row === 0 ? 1 : 0;
	};
	return (x, y) => {
		const [px, py] = at(x, y);
		const [v, u] = sideways ? [px, py] : [py, px];
		const k = wrap(v + (narrow ? 0 : Math.floor(wrap(u, plot.width) / (3 * fine))) + options.shift, band);
		if (fine > 1 && band > 3) {
			// A round strip: lit shoulder, dark underside. `rich` is a twisted cord, its strands lie slantwise.
			if (k === band - 1) return -2;
			if (k === band - 2) return -1;
			if (options.amount === 'rich') return wrap(u + k * 2, 5) === 0 ? -1 : wrap(u + k * 2, 5) === 1 && k < band - 2 ? 1 : 0;
			if (k === 0) return strokeAt(u + v) ? 1 : 0;
			return 0;
		}
		return k === band - 1 ? (band > 2 ? -2 : -1) : k === 0 && band > 2 && strokeAt(u + v) ? 1 : 0;
	};
}

/** Caps, guards, pommels, buckles: small parts that somebody forged or carved. Lit rim, facets, a boss in the middle when there is room. */
function fitting(plot: Plot, options: MaterialOptions): Marks {
	const { width, height } = plot, fine = fineness(plot), steep = Math.abs(plot.out[1]) < 0.6;
	const least = Math.min(width, height);
	const boss = least >= 4 * fine && options.amount !== 'calm' ? Math.max(2, Math.round(least / 2) - (fine - 1)) : 0;
	const [bx, by] = [Math.floor((width - boss) / 2), Math.floor((height - boss) / 2)];
	const third = Math.max(1, Math.round(width / (width > 5 * fine ? 3 : 4)));
	return (x, y) => {
		if (least < 2) return 0;
		if (boss) {
			const u = x - bx, v = y - by, corner = (u === 0 || u === boss - 1) && (v === 0 || v === boss - 1) && boss > 2;
			if (u >= 0 && v >= 0 && u < boss && v < boss && !corner) return u + v < boss * 0.5 ? 2 : u + v < boss ? 1 : u + v > boss * 1.45 ? -1 : 0;
			// Its shadow lies on the plate to the lower right.
			if (u >= 0 && v >= 0 && u <= boss && v <= boss) return fine > 1 ? -2 : -1;
		}
		const deep = fine > 1 && least > 5;
		if (y === 0) return x === 0 || x === width - 1 ? 0 : 1;
		if (y === height - 1) return steep && height > 2 * fine ? -2 : -1;
		if (deep && y === height - 2) return -1;
		if (boss || !steep) return x === width - 1 ? -1 : x === 0 && y < height / 2 ? 1 : 0;
		// Three facets with sharp borders: the left one lit, the middle one towards you and lightest, the right one turned away.
		if (deep && y === 1) return x >= third && x < width - third ? 2 : x < third ? 1 : 0;
		return x < third ? 0 : x < width - third ? 1 : -1;
	};
}

/**
 * Short hair that lies flat: otter, seal, horse, cow, cat, wolf. No locks, only where the coat parts a little: flecks that run from the
 * head to the tail and sink on the way, two or three together, with calm coat between the groups. [along, down, length, shade].
 */
const FLECKS: readonly [number, number, number, number][] = [
	[1, 1, 5, -1], [4, 3, 5, -1], [15, 0, 4, 1], [18, 7, 6, -1], [21, 9, 4, -1], [8, 10, 4, 1], [27, 4, 3, 1], [9, 13, 5, -1],
];
const COAT = [30, 15] as const;
function coat(plot: Plot, options: MaterialOptions): Marks {
	const fine = fineness(plot), at = place(plot), flow = options.along ? axisIndex(options.along) : options.length, least = Math.min(plot.width, plot.height);
	const [wide, high] = COAT.map((v) => v * fine), marks = new Int8Array(wide * high);
	const flecks = options.amount === 'calm' ? FLECKS.filter((_, i) => i % 2 === 0) : FLECKS;
	for (const [u, v, long, step] of flecks) for (let i = 0; i < long * fine; i++) {
		const t = i / (long * fine), row = v * fine + (t < 0.4 ? 0 : fine > 1 && t < 0.7 ? 1 : fine);
		for (let k = 0; k < (fine > 1 && t > 0.2 && t < 0.8 ? 2 : 1); k++) marks[wrap(row + k, high) * wide + wrap(u * fine + i, wide)] = step;
	}
	const sideways = plot.across.axis === flow, shift = options.shift * 7 + SIDE[plot.face] + Math.round(cubeTurn(plot.cube));
	// Chest and rump, and legs too thin for a group: the shade of the zone is enough.
	if (plot.through === flow || least < 3 * fine) return () => 0;
	return (x, y) => {
		const [px, py] = at(x, y);
		// Towards the tail on both sides of the body.
		const [u, v] = sideways ? [px * plot.across.sign, py] : [py * plot.down.sign, px];
		return marks[wrap(v + shift * 3, high) * wide + wrap(u + shift, wide)];
	};
}

/** On a run: the same drawings, but their places are measured along the bend and across it, over all cubes. */
const RUN_TILE: Partial<Record<MaterialName, TileName>> = { wood: 'grain', bark: 'bark', stone: 'stone', cobble: 'cobble', fur: 'fur', coat: 'fur', feathers: 'feathers', scales: 'scales', skin: 'skin', leather: 'leather', cloth: 'cloth', moss: 'moss', leaves: 'leaves' };
function runMarks(plot: Plot, options: MaterialOptions, run: Run): Marks {
	const at = run.on(plot), fine = fineness(plot), { density } = plot, name = RUN_TILE[options.kind];
	const thin = run.width * density < 4 * fine;
	if (options.kind === 'blade') return (x, y) => {
		const spot = at(x, y), [edge, back] = [spot.out * density, spot.in * density], width = edge + back;
		if (spot.on !== 'front') return spot.on === 'outer' ? 2 : -1;
		const bevel = Math.max(1, width * 0.28);
		if (edge < fine) return 2;
		if (width > 3 * fine && back < fine) return -1;
		return edge < bevel ? 1 : edge < bevel + 1 && width > 4 * fine && strokeAt(Math.floor(spot.u * density * 0.7) + options.shift) ? -1 : 0;
	};
	if (options.kind === 'wrap') {
		const band = options.size ?? (fine > 1 ? 4 : 3);
		return (x, y) => {
			const { u, v } = at(x, y), k = wrap(Math.floor(u * density + (thin ? 0 : v * density * 0.35)) + options.shift, band);
			return k === band - 1 ? -2 : k === 0 && band > 2 ? 1 : k === band - 2 && band > 3 ? -1 : 0;
		};
	}
	if (options.kind === 'bricks') {
		const tall = options.size ?? 4 * fine, long = tall * 2;
		return (x, y) => {
			const { u, out } = at(x, y), row = Math.floor((out * density) / tall), along = Math.floor(u * density) + (row % 2 ? tall : 0) + options.shift, inRow = wrap(Math.floor(out * density), tall);
			if (inRow === tall - 1 || wrap(along, long) === long - 1) return -2;
			return inRow === 0 && strokeAt(along + row * 5) ? 1 : pick([0, 0, 1, 0, -1, 0, 0, 0, -1, 1, 0], Math.floor(along / long) * 3 + row * 5);
		};
	}
	if (options.kind === 'horn') return (x, y) => {
		// Growth lines follow the bend and end at different heights. The root is stained, the tip light.
		const { u, s, out } = at(x, y), t = u / run.length, root = u * density - strokeRow(out * density, options.shift) * 2;
		const dark = t < 0.5 && root < 2 * fine ? -2 : t < 0.5 && root < 4 * fine ? -1 : 0;
		if (options.amount === 'calm' || thin || dark) return dark;
		const lane = Math.floor(((1 - s) / 2) * run.width * density), first = Math.round(run.width * density * 0.4), second = Math.round(run.width * density * 0.68);
		return (lane === first && t > 0.12 && t < 0.72) || (lane === second && t > 0.3 && t < 0.55) ? -1 : 0;
	};
	// Metal and fittings live from the light alone.
	if (!name) return () => 0;
	const tile = (fine > 1 ? FINE_TILES : TILES)[name === 'grain' && thin ? 'streak' : name], { rows } = tile, amount = thin ? 'calm' : options.amount;
	return (x, y) => {
		const { u, out, on, deep } = at(x, y), long = Math.floor(u * density + 1e-4) + options.shift * 5;
		// Around the corner the drawing goes on over the rim.
		const down = on === 'outer' ? -1 - Math.floor(deep * density + 1e-4) : Math.floor(out * density + 1e-4) + (on === 'inner' ? 1 + Math.floor(deep * density + 1e-4) : 0);
		const [a, b] = tile.run === 'across' ? [down, long] : [long, down];
		return mark(rows[wrap(a + options.shift * 3, rows.length)][wrap(b, rows[0].length)], amount);
	};
}
const strokeRow = (at: number, shift: number) => pick([0, 1, 1, 2, 0, 1, 0, 0, 2, 1], Math.floor(at) + shift);

export function marksOf(plot: Plot, options: MaterialOptions): Marks {
	if (options.run) return runMarks(plot, options, options.run);
	const flow = options.along && axisIndex(options.along);
	switch (options.kind) {
		case 'wood': return wood(plot, options);
		case 'bricks': return bricks(plot, options);
		case 'boulder': return boulder(plot, options);
		case 'metal': return metal(plot, options);
		case 'fitting': return fitting(plot, options);
		case 'bone': return bone(plot, options);
		case 'wrap': return wound(plot, options);
		case 'horn':
		case 'blade': {
			const place = options.limb().on(plot, options.kind === 'blade'), marks = options.kind === 'horn' ? hornMarks : bladeMarks;
			return (x, y) => marks(place(x, y), options.shift * 7, options.amount === 'calm' || (options.kind === 'blade' && options.limb().pieces > 4));
		}
		case 'coat': return coat(plot, options);
		case 'bark': return tiled('bark', plot, options, flow ?? longest(sizeOf(plot.cube)));
		case 'fur':
		case 'cloth':
		case 'feathers': {
			// Hair hangs down the sides and lies along the back, from the front to the tail.
			return tiled(options.kind, plot, options, flow ?? (plot.through === 1 ? options.length : 1));
		}
		default: return tiled(options.kind, plot, options, flow);
	}
}
