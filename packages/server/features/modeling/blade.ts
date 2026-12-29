/**
 * A blade is wider than thick: fang, claw, sickle, tusk. One bent row of boxes that gets narrower leaves a step on the
 * inner side at every joint. Two rows do not: the back runs along the outer line, the edge along the inner one, and the
 * edge bends one step later. While it lags the lines run together, so the blade tapers although every box is square.
 */
export interface BladeShape {
	/** Along the back, whole pixels. */
	length: number;
	/** Across the root. */
	width: number;
	thickness: number;
	tip: number;
	/** Where every part of the back points, in degrees against the direction it grows in. They only go up. */
	angles: number[];
}
/** A box in the plane of the curve, before it is turned: it starts at `at`, runs `length` along `angle` and reaches from `low` to `high` towards the edge. */
export interface BladeBox {
	row: 'back' | 'edge';
	at: Flat;
	angle: number;
	length: number;
	low: number;
	high: number;
	thickness: number;
	/** Sideways, so that no two faces share a plane. */
	shift: number;
}
/** Along the direction it grows in, and towards the side it bends to. */
export type Flat = [number, number];
export interface Rect extends Pick<BladeBox, 'at' | 'angle' | 'length' | 'low' | 'high'> {}

export const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180), sin = (degrees: number) => Math.sin((degrees * Math.PI) / 180);
export const go = ([u, v]: Flat, degrees: number, along: number, across = 0): Flat => [u + cos(degrees) * along - sin(degrees) * across, v + sin(degrees) * along + cos(degrees) * across];
/** Where a point lies seen from a box: along it, and across it. */
export const seen = ({ at, angle }: Pick<Rect, 'at' | 'angle'>, [u, v]: Flat): Flat => [(u - at[0]) * cos(angle) + (v - at[1]) * sin(angle), (v - at[1]) * cos(angle) - (u - at[0]) * sin(angle)];
/** Tells whether a point lies in a box. */
export const holds = ({ at, angle, length, low, high }: Rect, grow = 0) => {
	const c = cos(angle), s = sin(angle);
	return ([u, v]: Flat) => {
		const along = (u - at[0]) * c + (v - at[1]) * s, across = (v - at[1]) * c - (u - at[0]) * s;
		return along > -grow && along < length + grow && across > low - grow && across < high + grow;
	};
};
const outside = (points: Flat[], box: Rect) => {
	const inside = holds(box, 0.015);
	return points.filter((point) => !inside(point));
};
export const cornersOf = (box: Rect): Flat[] => [go(box.at, box.angle, 0, box.low), go(box.at, box.angle, 0, box.high), go(box.at, box.angle, box.length, box.high), go(box.at, box.angle, box.length, box.low)];

interface Line {
	points: Flat[];
	angles: number[];
	lengths: number[];
}
interface Outline {
	back: Line;
	edge: Line;
	width: number;
	/** The whole outline, once around. */
	ring: Flat[];
	cost: number;
}

/** The boxes, or null where no whole-pixel boxes give both lines. */
export function planBlade(shape: BladeShape): BladeBox[] | null {
	let best: Part[] | null = null;
	outlines(shape).slice(0, 16).some((outline) => {
		const boxes = fill(outline, shape);
		if (boxes && (!best || boxes.length < best.length)) best = boxes;
		return boxes?.length === outline.back.lengths.length + outline.edge.lengths.length;
	});
	return best && layers(best, shape);
}

const line = (start: Flat, angles: number[], lengths: number[]): Line => {
	const points = [start];
	lengths.forEach((length, i) => points.push(go(points[i], angles[i], length)));
	return { points, angles, lengths };
};

/** Every pair of lines that starts `width` apart and ends in a point `tip` wide, the most even ones first. */
function outlines({ length, width, tip, angles }: BladeShape): Outline[] {
	const bends = angles.length - 1, mean = length / angles.length;
	const out: Outline[] = [];
	const backs: number[][] = [];
	const split = (rest: number, done: number[]) => {
		if (done.length === bends) return void (rest >= tip + 1 && Math.abs(rest - mean) <= 2.5 && backs.push([...done, rest]));
		for (let l = Math.max(2, Math.ceil(mean - 2)); l <= Math.floor(mean + 2) && l < rest; l++) split(rest - l, [...done, l]);
	};
	split(length, []);
	for (const lengths of backs) {
		const back = line([0, -width / 2], angles, lengths), last = angles[bends], start = back.points[bends];
		// The edge may stop turning one or two bends early. The more it lags, the faster the blade narrows.
		for (let stop = Math.max(0, bends - 2); stop < bends; stop++) for (let lag = 0; lag <= mean * 1.5; lag += 0.5) for (const pace of [0.8, 1, 1.2]) {
			const own = angles.slice(0, stop + 1), short = lengths.slice(0, stop).map((l, i) => (i ? l * pace : l + lag));
			const edge = line([0, width / 2], own, short), at = edge.points[stop];
			const end = (seen({ at: start, angle: last }, at)[1] - tip) / sin(last - own[stop]);
			const point = lengths[bends] - seen({ at: start, angle: last }, go(at, own[stop], end))[0];
			if (end < 1 || point < Math.min(1, tip) || point > lengths[bends]) continue;
			const full = line([0, width / 2], own, [...short, end]);
			const uneven = (list: number[]) => { const m = list.reduce((a, b) => a + b, 0) / list.length; return list.reduce((sum, l) => sum + (l - m) ** 2, 0) / list.length; };
			const cost = uneven(lengths) + uneven(full.lengths) * 0.5 + Math.abs(point - tip - 1) * 2 + (bends - 1 - stop) * 3;
			out.push({ back, edge: full, width, cost, ring: [...back.points, go(back.points[bends + 1], last, 0, tip), ...[...full.points].reverse()] });
		}
	}
	return out.sort((a, b) => a.cost - b.cost);
}

/** Inside the outline. Below the root, where the blade sits in something, only its width counts. */
function within({ ring, width }: Outline, [u, v]: Flat, grow = 0.01): boolean {
	if (u < 0.01) return Math.abs(v) < width / 2 + 0.01;
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [a, b] = [ring[i], ring[j]], along = Math.max(0, Math.min(1, ((u - a[0]) * (b[0] - a[0]) + (v - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)));
		if ((a[0] + (b[0] - a[0]) * along - u) ** 2 + (a[1] + (b[1] - a[1]) * along - v) ** 2 < grow ** 2) return grow > 0;
		if (a[1] > v !== b[1] > v && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
	}
	return inside;
}
const fits = (outline: Outline, box: Rect) => cornersOf(box).every((corner) => within(outline, corner)) && !outline.ring.some(holds(box, -0.01));

type Part = Rect & Pick<BladeBox, 'row'> & { part: number };

/** Boxes of whole pixels that fill the outline and stay inside it: one along every line, and as few as possible behind them. */
function fill(outline: Outline, { tip, angles: [lean] }: BladeShape): Part[] | null {
	const { back, edge } = outline, last = back.lengths.length - 1;
	let samples: Flat[] | undefined, fewest: Part[] | null = null;
	for (const share of [0.8, 0.65, 1]) {
		const boxes: Part[] = [];
		for (let i = 0; i <= last; i++) {
			const box = (width: number): Part => {
				// Leaning back opens a wedge under the root.
				const down = i || lean >= 0 ? 0 : Math.ceil(width * Math.tan((-lean * Math.PI) / 180) - 0.01);
				return { row: 'back', part: i, at: go(back.points[i], back.angles[i], -down), angle: back.angles[i], length: back.lengths[i] + down, low: 0, high: width };
			};
			let widest = i === last ? tip : Math.ceil(outline.width);
			while (widest && !fits(outline, box(widest))) widest--;
			if (widest) boxes.push(box(i === last ? tip : Math.max(1, Math.round(widest * share))));
		}
		if (boxes.length <= last) continue;
		let open = boxes.reduce(outside, (samples ??= grid(outline)));
		const take = (pool: Part[]): boolean => {
			let most = 0, choice: Part | undefined, left = open;
			for (const box of pool) {
				const rest = outside(open, box), gain = open.length - rest.length;
				if (rest.length === open.length || (choice && gain <= most) || !fits(outline, box) || boxes.some((other) => flush(box, other))) continue;
				[most, choice, left] = [gain, box, rest];
			}
			if (choice) [open] = [left, boxes.push(choice)];
			return !!choice;
		};
		const lined = edge.lengths.every((need, j) => {
			const pool: Part[] = [], angle = edge.angles[j];
			for (let width = Math.ceil(outline.width * 0.7); width >= 1; width--) for (const more of [0, 1]) for (const behind of j ? [0, 0.25, 0.5, 0.75, 1] : [0.5, 0.25, 0.75, 0.1, 0]) {
				const length = Math.ceil(need + 0.1) + more;
				pool.push({ row: 'edge', part: j, at: go(edge.points[j], angle, (need - length) * behind), angle, length, low: -width, high: 0 });
			}
			return take(pool);
		});
		if (!lined) continue;
		// What is still open lies in the middle. A box behind both rows closes it, half a pixel away from the lines.
		for (let more = 0; more < 2 && open.length && open.length < 400; more++) {
			const pool: Part[] = [];
			for (const [{ points, angles, lengths }, side] of [[back, 1], [edge, -1]] as const) lengths.forEach((l, i) => {
				for (let start = 0.25; start < l; start += 0.5) for (let length = 1; length <= l - start + 1; length++) for (let width = 1; width <= outline.width - 1; width++) {
					const [low, high] = side > 0 ? [0.5, 0.5 + width] : [-0.5 - width, -0.5];
					const box: Part = { row: 'back', part: Math.min(i + (side < 0 ? 1 : 0), last), at: go(points[i], angles[i], start), angle: angles[i], length, low, high };
					if (holds(box)(open[0])) pool.push(box);
				}
			});
			if (!take(pool)) break;
		}
		if (open.length || slits(outline, boxes)) continue;
		// Whatever lies hidden only costs room on the texture.
		boxes.forEach((box, i) => {
			const rest = boxes.reduce((points, other) => (other === box ? points : outside(points, other)), samples!);
			while (i > last && box.high - box.low > 1) {
				box.low++;
				if (!outside(rest, box).length && !slits(outline, boxes)) continue;
				box.low--;
				break;
			}
		});
		if (!fewest || boxes.length < fewest.length) fewest = boxes;
		if (fewest?.length === last + 1 + edge.lengths.length) break;
	}
	return fewest;
}

/** Do two parallel boxes show sides or ends in one plane? The edge also keeps clear of the back, or a hair of it would stand out. */
function flush(box: Part, other: Part): boolean {
	if (box.angle !== other.angle) return false;
	const [along, across] = seen(other, box.at), near = (a: number, b: number, by = 0.04) => Math.abs(a - b) < by;
	if (along > other.length || along + box.length < 0 || across + box.low > other.high || across + box.high < other.low) return false;
	return near(along, 0) || near(along + box.length, other.length) || near(across + box.low, other.low) || near(across + box.high, other.high, box.row === other.row ? 0.04 : 0.3);
}

/** A hole between boxes has its corners where their sides cross. So a look around every crossing finds them all, however small. */
function slits(outline: Outline, boxes: Part[]): boolean {
	const covers = boxes.map((box) => holds(box, 1e-3)), sides = boxes.flatMap((box) => cornersOf(box).map((corner, i, all): [Flat, Flat] => [corner, all[(i + 1) % 4]]));
	return sides.some(([a, b], i) => sides.slice(i + 1).some(([c, d]) => {
		const [x, y, z, w] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]], turn = x * w - y * z;
		if (Math.abs(turn) < 1e-6) return false;
		const s = ((c[0] - a[0]) * w - (c[1] - a[1]) * z) / turn, t = ((c[0] - a[0]) * y - (c[1] - a[1]) * x) / turn;
		if (s < -1e-3 || s > 1.001 || t < -1e-3 || t > 1.001) return false;
		return Array.from({ length: 16 }, (_, k) => go([a[0] + x * s, a[1] + y * s], k * 22.5 + 11, 0.05)).some((point) => point[0] > 0 && !covers.some((cover) => cover(point)) && within(outline, point, -0.02));
	}));
}

/** Points that have to be covered: all over the shape, and close along both lines where a slit would open. */
function grid(outline: Outline): Flat[] {
	const out: Flat[] = [], { ring } = outline;
	const us = ring.map(([u]) => u), vs = ring.map(([, v]) => v);
	// Every row starts a little further, so that no thin slit runs between the points.
	for (let i = 0, u = 0.1; u < Math.max(...us); u += 0.23, i++) for (let v = Math.min(...vs) + ((i * 0.618) % 1) * 0.23; v < Math.max(...vs); v += 0.23) if (within(outline, [u, v])) out.push([u, v]);
	for (const [{ points, angles, lengths }, side] of [[outline.back, 1], [outline.edge, -1]] as const) lengths.forEach((length, i) => {
		for (let along = 0.02; along < length; along += 0.1) for (const deep of [0.03, 0.12]) {
			const point = go(points[i], angles[i], along, deep * side);
			if (point[0] > 0.02) out.push(point);
		}
	});
	return out;
}

/** One flat side from the root on. Only the free end of the point is a step thinner, with a cube of its own. */
function layers(boxes: Part[], { thickness, angles }: BladeShape): BladeBox[] {
	const out: BladeBox[] = [], last = boxes.findIndex(({ row, part }) => row === 'back' && part === angles.length - 1), point = boxes[last];
	const free = Math.ceil(Math.max(...boxes.filter((box) => box !== point).flatMap((box) => cornersOf(box).map((corner) => seen(point, corner)[0]))) - 0.05);
	const thin = Math.max(1, thickness - Math.max(1, Math.floor(thickness / 3))), split = thin < thickness && free < point.length;
	const all = split ? [...boxes.slice(0, last), { ...point, length: free }, { ...point, at: go(point.at, point.angle, free), length: point.length - free }, ...boxes.slice(last + 1)] : boxes;
	for (const [i, { part, ...box }] of all.entries()) {
		const own = split && i === last + 1 ? thin : thickness;
		const meets = out.filter((other) => overlap(box, other));
		// Where two of them lie on each other neither side may share a plane. Moving one by a hair keeps its size whole.
		const shift = [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2].find((by) => meets.every((other) => [-0.5, 0.5].every((side) => Math.abs(own * side + by - other.thickness * side - other.shift) > 0.04))) ?? 0.25;
		out.push({ ...box, thickness: own, shift });
	}
	return out;
}
export function overlap(a: Rect, b: Rect): boolean {
	return [a.angle, a.angle + 90, b.angle, b.angle + 90].every((angle) => {
		const reach = (box: Rect) => cornersOf(box).map((point) => seen({ at: [0, 0], angle }, point)[0]);
		const [p, q] = [reach(a), reach(b)];
		return Math.min(...p) < Math.max(...q) - 0.001 && Math.min(...q) < Math.max(...p) - 0.001;
	});
}
