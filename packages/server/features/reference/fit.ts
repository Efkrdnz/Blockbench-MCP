import type { Point, Raster, Slab } from './smooth.ts';

export type Box = Omit<Slab, 'gain'>;
export interface Settle {
	/** Points in the middle of the part that neighbours in a chain share, one more than there are boxes. */
	joints?: readonly Point[];
	/** No side gets thinner than this. */
	thin: number;
	/** Angles come in such steps, if set. */
	step?: number;
	/** Boxes that stay where they are. */
	fixed?: readonly Box[];
}
/** STRAIGHT: what it is worth, in pixels, that a box is not turned by a degree or two for nothing. */
const JOINT = 3, STRAIGHT = 0.6;

/** Lays boxes on a drawn shape as a hand would: each may stick out a little where it lacks a little elsewhere. `worth` is what a cell adds once it is covered, below zero outside the shape. */
export function fitting({ w, h, s, x0, y0 }: Pick<Raster, 'w' | 'h' | 's' | 'x0' | 'y0'>, worth: (k: number) => number) {
	const count = new Uint8Array(w * h), cell = 1 / (s * s);
	const each = (box: Box, see: (k: number) => void) => {
		const a = (box.angle * Math.PI) / 180, c = Math.cos(a), n = Math.sin(a), [hw, hh] = [box.w / 2, box.h / 2], rx = Math.abs(hw * c) + Math.abs(hh * n), ry = Math.abs(hw * n) + Math.abs(hh * c);
		for (let j = Math.max(0, Math.floor((box.y - ry - y0) * s)); j <= Math.min(h - 1, Math.floor((box.y + ry - y0) * s)); j++) for (let i = Math.max(0, Math.floor((box.x - rx - x0) * s)); i <= Math.min(w - 1, Math.floor((box.x + rx - x0) * s)); i++) {
			const dx = x0 + (i + 0.5) / s - box.x, dy = y0 + (j + 0.5) / s - box.y;
			if (Math.abs(dx * c + dy * n) <= hw && Math.abs(dy * c - dx * n) <= hh) see(j * w + i);
		}
	};
	const adds = (box: Box, ends: Point[]) => { let sum = 0; each(box, (k) => count[k] || (sum += worth(k))); return sum * cell - 0.01 * box.w * box.h + (box.angle % 90 ? 0 : STRAIGHT) - JOINT * ends.reduce((all, end) => all + outside(box, end), 0); };
	const put = (box: Box, by: number) => each(box, (k) => (count[k] += by));
	/** Moves, turns and resizes the boxes until none can do better, and says what they are worth together. */
	const settle = (boxes: Box[], { joints = [], thin, step, fixed = [] }: Settle): number => {
		for (const box of [...boxes, ...fixed]) put(box, 1);
		for (const [move, turn] of [[1, 14], [0.5, 7], [0.5, 4], [0.25, 3], [0.12, 1.5]]) for (let round = 0, moved = true; moved && round < 6; round++) {
			moved = false;
			for (const [i, box] of boxes.entries()) {
				const ends = joints.length ? joints.slice(i, i + 2) : [];
				put(box, -1);
				let best = adds(box, ends);
				for (const wish of around(box, move, step ?? turn)) {
					if (Math.min(wish.w, wish.h) < Math.min(thin, box.w, box.h)) continue;
					const now = adds(wish, ends);
					if (now > best + 1e-6) (best = now), Object.assign(box, wish), (moved = true);
				}
				put(box, 1);
			}
		}
		let sum = 0;
		each({ x: x0 + w / s / 2, y: y0 + h / s / 2, w: w / s, h: h / s, angle: 0 }, (k) => count[k] && (sum += worth(k)));
		for (const box of [...boxes, ...fixed]) put(box, -1);
		return sum * cell;
	};
	/** Takes out, one by one, what adds less than `least`, and lets the others close up. */
	const thinOut = (boxes: Box[], least: (box: Box) => number, how: Settle): Box[] => {
		let list = boxes;
		for (let round = 0; round < 12; round++) {
			settle(list, how);
			for (const box of [...list, ...(how.fixed ?? [])]) put(box, 1);
			const weak = list.map((box) => { put(box, -1); const add = adds(box, []); put(box, 1); return add - least(box); }), worst = weak.indexOf(Math.min(...weak));
			for (const box of [...list, ...(how.fixed ?? [])]) put(box, -1);
			if (!list.length || weak[worst] >= 0) break;
			// Weak ones that are far from each other can go together.
			const gone = new Set([worst]);
			weak.forEach((v, i) => v < 0 && [...gone].every((j) => Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y) > (Math.hypot(list[i].w, list[i].h) + Math.hypot(list[j].w, list[j].h)) / 2) && gone.add(i));
			list = list.filter((_, i) => !gone.has(i));
		}
		return list;
	};
	return { settle, thinOut };
}

/** How far a point lies outside a box that is a little smaller. */
function outside({ x, y, w, h, angle }: Box, [px, py]: Point): number {
	const a = (angle * Math.PI) / 180, [dx, dy] = [px - x, py - y], u = Math.abs(dx * Math.cos(a) + dy * Math.sin(a)), v = Math.abs(dy * Math.cos(a) - dx * Math.sin(a));
	return Math.hypot(Math.max(0, u - Math.max(0, w / 2 - 0.2)), Math.max(0, v - Math.max(0, h / 2 - 0.2)));
}

/** The same box with one side moved, moved as a whole, or turned around its middle or one of its ends. */
function around(box: Box, by: number, turn: number): Box[] {
	const a = (box.angle * Math.PI) / 180, [c, n] = [Math.cos(a), Math.sin(a)], out: Box[] = [], shift = (u: number, v: number, more: Partial<Box> = {}): Box => ({ ...box, x: box.x + u * c - v * n, y: box.y + u * n + v * c, ...more });
	for (const d of [by, -by]) {
		for (const side of [1, -1]) out.push(shift((side * d) / 2, 0, { w: box.w + d }), shift(0, (side * d) / 2, { h: box.h + d }));
		out.push(shift(d, 0), shift(0, d));
	}
	for (const d of [turn, -turn]) for (const end of [0, 1, -1]) {
		const angle = box.angle + d, r = (angle * Math.PI) / 180, long = box.w >= box.h, reach = ((long ? box.w : box.h) / 2) * end, [ux, uy] = long ? [c, n] : [-n, c], [vx, vy] = long ? [Math.cos(r), Math.sin(r)] : [-Math.sin(r), Math.cos(r)];
		out.push({ ...box, angle, x: box.x + reach * (ux - vx), y: box.y + reach * (uy - vy) });
	}
	return out;
}
