import { cornersOf, cos, go, holds, overlap, seen, sin, type BladeBox, type Flat, type Rect } from './blade.ts';

/**
 * A sword is long and nearly straight, so nothing about it may look like a stack of boxes. Two layers: a thick back and a
 * thin edge that starts inside it. Each follows its own outline in as few pieces as possible: where cubes turn in steps
 * of 22.5 degrees one or two clean joints, never a staircase, and where angles are free a joint every few pixels.
 */
export interface SwordShape {
	/** From the root to the point, along the start of the blade. */
	length: number;
	width: number;
	/** Width further up: the belly of a scimitar, or less for a blade that narrows. */
	upper: number;
	thickness: number;
	/** How far the point lies behind the root, away from the edge. */
	curve: number;
	/** Pixels of the width that are thin, on every side that cuts. */
	ground: number;
	double: boolean;
	groove: boolean;
	/** Where along the root, how long and how deep. */
	chips: { at: number; length: number; depth: number }[];
	tip: 'slant' | 'point' | 'clip';
	/** Angles come in steps of this, 0 for free. */
	step: number;
	/** With such steps a bend is one corner. Fine: quarter pixels before and behind it make an arc of the two halves. */
	fine: boolean;
}
export type SwordBox = Omit<BladeBox, 'row'> & { row: 'back' | 'edge' | 'tip' };
type Part = Rect & Pick<SwordBox, 'row'>;
interface Piece {
	angle: number;
	length: number;
}
/** A line in whole-pixel pieces. What a box hides inside its neighbours at a bend is in `back` and `ahead`. */
interface Line {
	pieces: (Piece & { back: number; ahead: number })[];
	points: Flat[];
	/** The same with both corners of every step aside. */
	outline: Flat[];
}
type Curve = (u: number) => number;
interface Fit {
	/** Reach of the boxes from the line. */
	low: number;
	high: number;
	until: number;
	/** Shortest last piece. */
	last: number;
	root?: number;
	/** The angle of the last piece. */
	end?: number;
	/** May it swing out and back? */
	belly?: boolean;
	/** What else speaks against a line that ends there. */
	against?: (at: Flat) => number;
}
/** In whole pixels nothing ends exactly where it should. Under a hair of this nobody sees it. */
const HAIR = 0.05;
/** A step aside: seen at arm's length it is less than a pixel of the screen, where half a pixel already reads as a saw. */
const ASIDE = 0.25;
/** Whole lengths miss the outline by this much at most, so what is open there is no hole. */
const EDGE = 0.14;

/** Joins pieces that reach from `low` to `high` across the line, so that no bend opens: both reach on until their outer corners meet. */
function join(start: Flat, pieces: Piece[], low: number, high: number): Line {
	const line: Line = { pieces: pieces.map((piece) => ({ ...piece, back: 0, ahead: 0 })), points: [start], outline: [start] };
	line.pieces.forEach((piece, i) => {
		const next = line.pieces[i + 1];
		if (next) piece.ahead = next.back = ((next.angle > piece.angle ? -low : high) * sin(Math.abs(next.angle - piece.angle) / 2)) / cos(Math.abs(next.angle - piece.angle) / 2);
		line.points.push(go(line.points[i], piece.angle, piece.length - piece.back - piece.ahead));
	});
	line.outline = line.points;
	return line;
}
const samples = (until: number, count: number) => Array.from({ length: count }, (_, i) => (until * (i + 1)) / count);
/** The curve as an arc: turned as rarely as the angles allow, and in between a quarter of a pixel aside wherever it drifts off. */
function arc(curve: Curve, { low, high, until, last, end, root = 0, against }: Fit, step: number): Line {
	interface Way { cost: number; at: Flat; angle: number; back: number; turns: number; line: Line }
	const start: Flat = [root, curve(0)], most = Math.max(last, 12);
	let ways: Way[] = [{ cost: 0, at: start, angle: 0, back: 0, turns: 0, line: { pieces: [], points: [start], outline: [start] } }], best: Way | undefined;
	const way = Math.sign(curve(until) - curve(0));
	// Where the curve has turned half as far, a corner needs the fewest steps.
	const corner = samples(until, 40).find((u) => Math.abs(curve(u + 0.5) - curve(u - 0.5)) > sin(step / 2) / cos(step / 2)) ?? until;
	while (ways.length) {
		const next = new Map<string, Way>();
		for (const { cost, at, angle, back, turns, line } of ways) for (const move of ['aside', 'turn', 'end'] as const) for (let length = move === 'end' ? last : 1; length <= (move === 'end' ? until : most); length++) {
			const turned = angle + way * step, half = step / 2;
			if (move === 'turn' && (Math.abs(turned) > 45 || turns)) break;
			const ahead = move === 'turn' ? ((way > 0 ? -low : high) * sin(half)) / cos(half) : 0, shown = length - back - ahead;
			if (shown < 0.7) continue;
			const to = go(at, angle, shown);
			if (to[0] > until + 0.6) break;
			if (move === 'end' ? to[0] < until - 0.6 || (end !== undefined && end !== angle) : to[0] > until - last * 0.8) continue;
			let off = 0;
			for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) off += (at[1] + (to[1] - at[1]) * t - curve(at[0] + (to[0] - at[0]) * t)) ** 2;
			const point = move === 'aside' ? go(to, angle, 0, turns ? -way * ASIDE : way * ASIDE) : to;
			const sum = cost + (off * shown) / 5 + 0.03 + (move === 'turn' ? Math.abs(to[0] - corner) * 0.03 : 0) + (move === 'end' ? (to[0] - until) ** 2 * 0.1 + (against?.(to) ?? 0) : 0);
			const grown: Way = {
				cost: sum, at: point, angle: move === 'turn' ? turned : angle, back: ahead, turns: turns + Number(move === 'turn'),
				line: { pieces: [...line.pieces, { angle, length, back, ahead }], points: [...line.points, point], outline: [...line.outline, ...(point === to ? [to] : [to, point])] },
			};
			if (move === 'end') {
				if (!best || sum < best.cost) best = grown;
				continue;
			}
			const key = `${Math.round(point[0] * 4)} ${Math.round((point[1] - curve(point[0])) * 8)} ${grown.angle} ${ahead ? 1 : 0}`, other = next.get(key);
			if (!other || sum < other.cost) next.set(key, grown);
		}
		ways = [...next.values()].filter(({ cost }) => !best || cost < best.cost).sort((a, b) => a.cost - b.cost).slice(0, 40);
	}
	return best?.line ?? trace(curve, { low, high, until, last, end, root, against }, step);
}
/** Whole-pixel pieces that follow a curve. */
function trace(curve: Curve, fit: Fit, step: number, fine = false): Line {
	const { low, high, until, last, end, root = 0, belly, against } = fit, start: Flat = [root, curve(0)], pieces: Piece[] = [];
	const at = samples(until, 16), wanted = at.map(curve);
	const straight = join(start, [{ angle: 0, length: Math.round(until - root) }], low, high);
	if (wanted.every((v) => Math.abs(v - start[1]) < HAIR)) return straight;
	if (step && fine) return arc(curve, fit, step);
	if (!step) {
		// Every piece aims at the curve where it will end, about 5 px further on.
		for (let line = join(start, [], low, high); until - line.points.at(-1)![0] > 1.5; line = join(start, pieces, low, high)) {
			const [u, v] = line.points.at(-1)!, rest = until - u, length = Math.max(2, Math.round(rest / Math.max(1, Math.round(rest / 5)))), to = Math.min(until, u + length);
			pieces.push({ length, angle: Math.round((Math.atan2(curve(to) - v, to - u) * 360) / Math.PI) / 2 });
		}
		return join(start, pieces, low, high);
	}
	let best = straight, least = Infinity;
	const rate = ({ points, pieces }: Line) => {
		let i = 1;
		const off = at.map((u, k) => {
			while (i < points.length - 1 && points[i][0] < u) i++;
			const [a, b] = [points[i - 1], points[i]];
			return a[1] + ((b[1] - a[1]) * (u - a[0])) / (b[0] - a[0]) - wanted[k];
		});
		return off.reduce((sum, v) => sum + v * v, 0) / 5 + off[15] ** 2 * 1.5 + (points.at(-1)![0] - until) ** 2 * 0.1 + pieces.length * 0.15 + (against?.(points.at(-1)!) ?? 0);
	};
	const grow = (done: Piece[], turn: number, turns: number) => {
		const line = join(start, done, low, high), rest = until - line.points.at(-1)![0], before = done.at(-1);
		for (const way of before ? [-1, 1] : [0]) {
			const angle = (before?.angle ?? 0) + way * step, back = turns + (turn && turn !== way ? 1 : 0);
			// A line that swings to and fro reads as a snake.
			if (Math.abs(angle) > 45 || back > (belly ? 1 : 0)) continue;
			if (end === undefined || angle === end) for (const more of [0, 1]) {
				const length = Math.floor(rest / cos(angle)) + more, full = join(start, [...done, { angle, length }], low, high), cost = rate(full);
				if (length >= last && full.points.at(-1)![0] < until + 0.6 && cost < least) [least, best] = [cost, full];
			}
			if (done.length < 3) for (let length = 3; length * cos(angle) < rest - last * 0.8; length++) grow([...done, { angle, length }], before ? way : 0, back);
		}
	};
	grow([], 0, 0);
	return best;
}

/** Is a point in the outline, and at least `inset` px from it? Negative: or that close to it. The root, the first side of the ring, does not count. */
function inside(ring: Flat[], [u, v]: Flat, inset = 0): boolean {
	let within = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [a, b] = [ring[i], ring[j]], along = Math.max(0, Math.min(1, ((u - a[0]) * (b[0] - a[0]) + (v - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1)));
		if ((i || inset < 0) && Math.hypot(a[0] + (b[0] - a[0]) * along - u, a[1] + (b[1] - a[1]) * along - v) < Math.abs(inset)) return inset < 0;
		if (a[1] > v !== b[1] > v && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0]) within = !within;
	}
	return within;
}

interface Point {
	/** Whole lengths of the slopes on the back and on the edge, and how far they turn against the blade. */
	back: number;
	edge: number;
	slope: number;
	/** The cap: a box turned by 45 degrees. Its upper corner is the point. */
	cap: number;
	across: number;
	/** By how much all this misses the width. */
	off: number;
}
/** Slopes and a cap that together are as wide as the blade is. */
function choosePoint(width: number, { tip, step, double }: SwordShape): Point {
	let best!: Point, least = Infinity;
	const slant = tip === 'slant';
	for (let across = 1; across <= (slant ? 1 : 3); across++) for (let cap = across; cap <= (slant ? Math.max(2, Math.round(width * 0.6)) : across); cap++) for (let edge = 0; edge <= 12; edge++) {
		for (const back of slant ? [0] : tip === 'point' ? (double ? [edge] : [edge, edge + 1]) : [edge + 2, edge + 3, edge + 4, edge + 5, edge + 6]) {
			const rest = width - Math.SQRT1_2 * (cap + across), sides = back + edge, slope = step || !sides ? 22.5 : (Math.asin(Math.max(0, Math.min(1, rest / sides))) * 180) / Math.PI;
			if (slope < 14 || slope > 32) continue;
			const off = Math.abs(rest - sin(slope) * sides), cost = off * 6 + Math.abs(rest / width - (slant ? 0.4 : 0.7)) * 4 + (tip === 'clip' ? Math.abs(edge - 1) * 0.3 : 0) + Math.abs(slope - 22.5) * 0.02;
			if (cost < least) [least, best] = [cost, { back, edge, slope, cap, across, off }];
		}
	}
	return best;
}

export interface Sword {
	boxes: SwordBox[];
	point: Flat;
	/** Points inside the outline that no box covers. */
	holes: number;
	/** By how much the back had to be thinner than asked. */
	thin: number;
	/** Chips that found no room in the edge. */
	lost: number;
}
/** Whole pixels fit one length better than the next, so a few are tried. Closed comes first, then a length close to the one asked for. */
export function planSword(shape: SwordShape): Sword {
	let best!: Sword, least = Infinity, short = 0;
	for (const more of [0, 0, 1, 0.5, -0.6, 1.5, 0.25, -0.3, 2, -1]) {
		const sword = drawSword(shape, shape.length + short + more), over = sword.point[0] - shape.length;
		const cost = (sword.holes ? 15 + sword.holes : 0) + sword.boxes.length + sword.thin * 4 + (over > 0.3 ? 20 : Math.abs(over) * 2);
		if (cost < least) [least, best] = [cost, sword];
		if (!sword.holes && !sword.thin && Math.abs(over + 0.35) < 0.65) break;
		// A strong bend takes from the height.
		if (!short) short = Math.max(0.1, -over - 0.3);
	}
	return best;
}
function drawSword(shape: SwordShape, length: number, thin = 0): Sword {
	const { width, upper, thickness, curve, ground, double, tip, step, fine } = shape, half = double ? 0.5 : 0, even = upper === width;
	const sway: Curve = (u) => -curve * (u / length) ** 2;
	const wide: Curve = (u) => {
		const t = upper < width ? u / length : Math.max(0, Math.min(1, (u / length - 0.1) / 0.6));
		return (width + (upper - width) * (upper < width ? t : t * t * (3 - 2 * t))) * Math.hypot(1, (2 * curve * u) / length ** 2);
	};
	const back: Curve = (u) => sway(u) - (double ? 0 : width / 2), edge: Curve = (u) => back(u) + wide(u) * (1 - half);
	const spine = Math.min(width, upper) - ground * (double ? 2 : 1) - thin, [low, high] = [-spine * half, spine * (1 - half)];
	const height = ({ edge, slope, cap }: Point) => edge * cos(slope) + cap * Math.SQRT1_2;

	const rough = height(choosePoint(upper, shape));
	const middle = trace(back, { low, high, until: length, last: Math.ceil(rough + 2) }, step, fine), end = middle.pieces.at(-1)!.angle, axis = { at: middle.points.at(-1)!, angle: end };
	/** From the middle line to the edge, at its end. */
	const offset = (at: Flat) => -seen({ at, angle: end }, axis.at)[1] / (1 - half);
	const until = length - rough * cos(end), belly = upper > width;
	// A double edge of one width is one row of boxes from side to side.
	const band = double && even ? trace(back, { low: -width / 2, high: width / 2, until, last: 2, root: -HAIR, end: step ? end : undefined, against: (at) => Math.abs(seen(axis, at)[1]) * 6 }, step) : undefined;
	const cut = band ?? trace(edge, { low: -ground - 1, high: 0, until, last: 2, root: -HAIR, end: step ? end : undefined, belly, against: (at) => (step ? Math.max(0, choosePoint(offset(at), shape).off - 0.08) * 3 : 0) }, step, fine && !belly);

	// The point grows from where the edge ends.
	const R = band ? go(cut.points.at(-1)!, end, 0, width / 2) : cut.points.at(-1)!, own = band ? width : offset(R), point = choosePoint(own, shape), { slope, cap, across } = point;
	const slip = double ? point.edge * sin(slope) + cap * Math.SQRT1_2 - own / 2 : 0, S = go(go(R, end - slope, point.edge), end, 0, slip), P = go(S, end - 45, cap), C = go(P, end - 45, 0, -across);
	const J = point.back ? go(C, end + slope, -point.back) : go(axis.at, end, seen(axis, C)[0]);
	const mirrored = (p: Flat): Flat => [p[0], -p[1]];
	const sides = band ? ([-1, 1] as const).map((side) => cut.points.map((p, i): Flat => {
		const a = cut.pieces[Math.max(0, i - 1)].angle, b = (cut.pieces[i] ?? cut.pieces[i - 1]).angle;
		return go(p, (a + b) / 2, 0, (side * width) / 2 / cos((a - b) / 2));
	})) : [double ? cut.outline.map(mirrored) : middle.outline, cut.outline];
	const below = (line: Flat[]) => line.filter((p, i) => !i || seen({ at: J, angle: end }, p)[0] < -0.3);
	const side = { at: sides[0].at(-1)!, angle: end };
	const ring: Flat[] = [...below(sides[0]), go(side.at, end, seen(side, J)[0]), J, C, P, S, ...sides[1].toReversed()];
	const fits = (box: Rect) => cornersOf(box).every((corner) => corner[0] < 0.1 || inside(ring, corner, -HAIR)) && !ring.some(holds(box, -HAIR));

	const boxes: Part[] = [], place = (line: Line, i: number) => ({ at: go(line.points[i], line.pieces[i].angle, -line.pieces[i].back), angle: line.pieces[i].angle, length: line.pieces[i].length });
	// The thick back ends early enough to leave a border of edge around it.
	const border = Math.min(1, ground * 0.35), clear = (box: Part) => inside(ring, cornersOf(box)[2], border) && inside(ring, cornersOf(box)[3], double ? border : -0.25);
	for (const i of middle.pieces.keys()) {
		const box: Part = { row: 'back', ...place(middle, i), low, high }, full = box.length;
		if (i === middle.pieces.length - 1) for (; ; box.length = full) {
			while (box.length > 1 && !clear(box)) box.length--;
			// Where the blade gets narrow a whole back would end early. With few pieces all of it gets thinner, or the joint shows a ledge.
			if (box.length > full * 0.4 || box.high - box.low < 2 || (fine && i)) break;
			if (step && i) return drawSword(shape, length, thin + 1);
			[box.low, box.high] = double ? [box.low + 0.5, box.high - 0.5] : [box.low, box.high - 1];
		}
		// A short last piece may lie in the point altogether.
		if (!i || clear(box) || i < middle.pieces.length - 1) boxes.push(box);
	}
	// Two rails with the thin layer between them, up to two thirds. Above it the back is whole.
	if (shape.groove) boxes.splice(0, boxes.length, ...boxes.flatMap((box) => {
		const want = Math.round(length * 0.65 - box.at[0]), rail = want < box.length - 2 ? want : box.length;
		if (rail < 3 || box.high - box.low < 3) return [box];
		return [{ ...box, length: rail, high: box.low + 1 }, { ...box, length: rail, low: box.high - 1 }, ...(rail < box.length ? [{ ...box, at: go(box.at, box.angle, rail), length: box.length - rail }] : [])];
	}));
	const thick = boxes.filter((box) => !shape.groove || box.low === low).map((box) => holds(box, -0.1));
	// The edge reaches from its own line just into the back.
	cut.pieces.forEach((_piece, i) => {
		const box: Part = { row: 'edge', ...place(cut, i), low: -width / 2, high: width / 2 };
		if (!band) {
			let need = ground;
			for (let along = 0.1; along < box.length; along += 0.3) for (let deep = 0.1; deep < Math.max(width, upper); deep += 0.1) if (thick.some((holds) => holds(go(box.at, box.angle, along, -deep)))) {
				need = Math.max(need, deep);
				break;
			}
			for ([box.low, box.high] = [-Math.ceil(need), 0]; box.low < -1 && (!fits(box) || (!double && boxes.some((other) => flush(box, other))));) box.low++;
		}
		boxes.push(box);
		if (double && !band) boxes.push({ ...box, at: mirrored(box.at), angle: -box.angle, low: 0, high: -box.low });
	});
	boxes.push({ row: 'tip', at: S, angle: end - 45, length: cap, low: -across, high: 0 });

	const rise = seen(side, J)[0] - Math.max(...boxes.filter(({ row }) => row === 'back').map((box) => seen(side, cornersOf(box)[3])[0]));
	const { filled, holes } = fill(boxes, ring, P[0], { upper: Math.max(width, upper), fits }, [
		...(point.edge ? [(wide: number): Part => ({ row: 'tip', at: R, angle: end - slope, length: point.edge, low: -wide, high: 0 })] : []),
		...(point.back ? [(wide: number): Part => ({ row: 'tip', at: J, angle: end + slope, length: point.back, low: 0, high: wide })] : []),
		// Behind the point the back goes on as part of the thin layer.
		...(!double && rise > 0.1 ? [(wide: number): Part => ({ row: 'tip', at: go(side.at, end, seen(side, J)[0] - Math.ceil(rise + 0.3) - HAIR, HAIR), angle: end, length: Math.ceil(rise + 0.3), low: 0, high: wide })] : []),
	], [...new Set([end, ...(double ? [] : [...cut.pieces.map(({ angle }) => angle), end - 45])])].map((angle) => ({ at: axis.at, angle })), double ? -Math.floor(upper / 2) - 0.5 : HAIR);
	return { boxes: layers(shape.chips.reduce(chip, filled), thickness), point: P, holes, thin, lost: shape.chips.filter((one) => chip(filled, one) === filled).length };
}

/** A hole between boxes has its corners where their sides cross. A look around every crossing finds the small ones. */
function gaps(boxes: Part[], ring: Flat[]): Flat[] {
	const covers = boxes.map((box) => holds(box, 1e-3)), sides = boxes.flatMap((box) => cornersOf(box).map((corner, i, all): [Flat, Flat] => [corner, all[(i + 1) % 4]]));
	return sides.flatMap(([a, b], i) => sides.slice(i + 1).flatMap(([c, d]) => {
		const [x, y, z, w] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]], turn = x * w - y * z;
		if (Math.abs(turn) < 1e-6) return [];
		const s = ((c[0] - a[0]) * w - (c[1] - a[1]) * z) / turn, t = ((c[0] - a[0]) * y - (c[1] - a[1]) * x) / turn;
		if (s < -1e-3 || s > 1.001 || t < -1e-3 || t > 1.001) return [];
		return Array.from({ length: 16 }, (_, k) => go([a[0] + x * s, a[1] + y * s], k * 22.5 + 11, 0.05)).filter((point) => point[0] > 0.05 && !covers.some((cover) => cover(point)) && inside(ring, point, EDGE));
	}));
}
/** Closes the point: its slopes as wide as it takes, and as few boxes as possible behind them. */
function fill(boxes: Part[], ring: Flat[], top: number, { upper, fits }: { upper: number; fits: (box: Rect) => boolean }, slopes: ((wide: number) => Part)[], frames: Pick<Rect, 'at' | 'angle'>[], first: number, across = 2): { filled: Part[]; holes: number } {
	const samples: Flat[] = [], vs = ring.map(([, v]) => v), grain = 0.2;
	for (let u = 0.1, i = 0; u < top; u += grain, i++) for (let v = Math.min(...vs) + ((i * 0.618) % 1) * grain; v < Math.max(...vs); v += grain) if (inside(ring, [u, v], EDGE)) samples.push([u, v]);
	const left = (points: Flat[], box: Rect) => { const has = holds(box, 1e-3); return points.filter((point) => !has(point)); };
	const open = [...boxes.reduce(left, samples), ...gaps(boxes, ring)], widths = Array.from({ length: Math.ceil(upper) }, (_, i) => i + 1);
	if (!open.length) return { filled: boxes, holes: 0 };
	// Columns along the pieces of the blade. Each reaches as far up as the outline lets it.
	const pool: { box: Part; has: (point: Flat) => boolean; slanted: boolean }[] = [];
	for (const { at, angle } of frames) {
		const from = open.map((p) => seen({ at, angle }, p)), [us, vs] = [0, 1].map((i) => from.map((p) => p[i]));
		const low = Math.min(...us) - 2, rows = Math.ceil((Math.max(...us) + 1 - low) * 10), side = first - Math.ceil(first - Math.min(...vs) + 1), columns = Math.ceil((Math.max(...vs) + 1 - side) * across);
		const free = Array.from({ length: columns * rows }, (_, k) => inside(ring, go(at, angle, low + (k % rows) * 0.1, side + Math.floor(k / rows) / across), 0.02));
		for (const wide of widths) for (let c = 0; c + wide * across < columns; c++) for (let r = 0, run = 0; r <= rows; r++) {
			let clear = r < rows;
			for (let k = c; clear && k <= c + wide * across; k++) clear = free[k * rows + r];
			if (clear) { run++; continue; }
			const top = low + (r - 1) * 0.1, most = Math.floor((run - 1) * 0.1 + 0.01), here = most > 0 ? from.filter(([u, v]) => u < top && u > top - run * 0.1 && v > side + c / across && v < side + c / across + wide) : [];
			run = 0;
			if (!here.length) continue;
			const length = Math.min(most, Math.ceil(top - Math.min(...here.map(([u]) => u)) + 0.05)), box: Part = { row: 'tip', at: go(at, angle, top - length, side + c / across), angle, length, low: 0, high: wide };
			pool.push({ box, has: holds(box, 1e-3), slanted: angle !== frames[0].angle });
		}
	}
	let best = { filled: boxes, holes: open.length }, least = Infinity;
	// Boxes along the blade look calmer than slanted ones, as long as they close it.
	for (const worth of [0.4, 1]) for (const wide of slopes.length ? widths : [0]) {
		if (worth === 1 && !best.holes) break;
		const added = slopes.map((slope) => { let most = wide; while (most > 1 && !fits(slope(most))) most--; return slope(most); });
		if (wide > 1 && added.every((box) => box.high - box.low < wide)) break;
		for (let rest = added.reduce(left, open); ; ) {
			if (!rest.length) rest = gaps([...boxes, ...added], ring);
			const holes = rest.length, cost = (holes && 20 + holes * 3) + added.length * 3 + added.reduce((sum, box) => sum + box.length * (box.high - box.low), 0) * 0.1;
			if (cost < least) [least, best] = [cost, { filled: [...boxes, ...added], holes }];
			if (!rest.length || added.length > slopes.length + 6) break;
			let choice: (typeof pool)[number] | undefined, most = 0;
			for (const one of pool) {
				let gain = -one.box.length * (one.box.high - one.box.low) * 0.02;
				for (const point of rest) if (one.has(point)) gain += one.slanted ? worth : 1;
				if (gain <= most) continue;
				// Where it would share a plane with another box it moves by a hair.
				const box = [[0, 0], [-0.07, 0], [-0.14, 0], [0, HAIR], [-0.07, HAIR]].map(([along, aside]) => ({ ...one.box, at: go(one.box.at, one.box.angle, along, aside) })).find((box) => ![...boxes, ...added].some((other) => flush(box, other)));
				if (box) [choice, most] = [{ ...one, box, has: holds(box, 1e-3) }, gain];
			}
			if (!choice) break;
			added.push(choice.box);
			rest = rest.filter((point) => !choice.has(point));
		}
	}
	const finer = best.holes && across === 2 ? fill(boxes, ring, top, { upper, fits }, slopes, frames, first, 4) : best;
	return finer.holes < best.holes ? finer : best;
}

/** Do two boxes that lie on each other show sides in one plane? */
function flush(a: Rect, b: Rect): boolean {
	if (Math.abs((a.angle - b.angle) % 90) > 0.01 || !overlap(a, b)) return false;
	const reach = (box: Rect, k: number) => { const all = cornersOf(box).map((p) => seen({ at: [0, 0], angle: a.angle }, p)[k]); return [Math.min(...all), Math.max(...all)]; };
	return [0, 1].some((k) => reach(a, k).some((v, i) => Math.abs(v - reach(b, k)[i]) < 0.04));
}

/** A piece out of the edge. What is left there is a box of its own. */
function chip(boxes: Part[], { at, length, depth }: SwordShape['chips'][number]): Part[] {
	const i = boxes.findIndex((box) => box.row === 'edge' && box.high >= 0 && at >= box.at[0] && at < go(box.at, box.angle, box.length)[0]), box = boxes[i];
	if (!box || box.length < length + 2) return boxes;
	const from = Math.max(1, Math.min(box.length - length - 1, Math.round((at - box.at[0]) / cos(box.angle) - length / 2)));
	const piece = (start: number, length: number, less = 0): Part => ({ ...box, at: go(box.at, box.angle, start), length, high: box.high - less });
	return [...boxes.slice(0, i), piece(0, from), ...(box.high - box.low > depth ? [piece(from, length, depth)] : []), piece(from + length, box.length - from - length), ...boxes.slice(i + 1)];
}

/** Two layers, both in the middle of the blade. Where boxes of one layer lie on each other neither side may share a plane. */
function layers(boxes: Part[], thickness: number): SwordBox[] {
	const out: SwordBox[] = [];
	for (const box of boxes) {
		const own = box.row === 'back' ? thickness : Math.max(1, Math.floor(thickness / 2)), meets = out.filter((other) => other.thickness === own && overlap(box, other));
		out.push({ ...box, thickness: own, shift: [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2].find((by) => meets.every(({ shift }) => Math.abs(by - shift) > 0.04)) ?? 0.25 });
	}
	return out;
}
