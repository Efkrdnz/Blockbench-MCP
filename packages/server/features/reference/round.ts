import type { Point, Raster, Slab } from './smooth.ts';

export interface Round {
	at: Point;
	r: number;
	/** Radius of the hole of a ring. */
	hole?: number;
}

/** Whether a part is a disc or a ring. Drawn by hand none is perfect, so a tenth may be off. */
export function roundOf(own: ArrayLike<number>, { w, s, x0, y0 }: Pick<Raster, 'w' | 's' | 'x0' | 'y0'>): Round | undefined {
	let [x1, x2, y1, y2, area] = [Infinity, -Infinity, Infinity, -Infinity, 0];
	for (let k = 0; k < own.length; k++) if (own[k]) ([x1, x2, y1, y2] = [Math.min(x1, k % w), Math.max(x2, k % w), Math.min(y1, Math.floor(k / w)), Math.max(y2, Math.floor(k / w))]), area++;
	const wide = (x2 - x1 + 1) / s, high = (y2 - y1 + 1) / s, r = (wide + high) / 4, at: Point = [x0 + (x1 + x2 + 1) / 2 / s, y0 + (y1 + y2 + 1) / 2 / s];
	if (!area || r < 1.6 || Math.abs(wide - high) > Math.max(0.6, r * 0.22)) return undefined;
	// The hole that leaves as much as there is.
	const heart = own[Math.floor((at[1] - y0) * s) * w + Math.floor((at[0] - x0) * s)], rest = r * r - area / s / s / Math.PI, hole = !heart && rest > r * r * 0.12 ? Math.sqrt(rest) : 0;
	let [both, either] = [0, 0];
	for (let k = 0; k < own.length; k++) {
		const d = Math.hypot(x0 + ((k % w) + 0.5) / s - at[0], y0 + (Math.floor(k / w) + 0.5) / s - at[1]), on = d <= r && d >= hole;
		both += Number(on && own[k] > 0);
		either += Number(on || own[k] > 0);
	}
	return both / either > (hole ? 0.86 : 0.9) ? { at, r, ...(hole ? { hole } : {}) } : undefined;
}

/** A disc as turned boxes that all go through its middle, a ring as one box per side: 8 sides, or 16 on a large one. What is `raised` on a small one has 8: fewer bars that cross, a calmer face. Both fit the angles of a Java model. */
export function ring({ at: [x, y], r, hole }: Round, raised = false): Slab[] {
	const sides = r < 4.5 || (raised && r < 9) ? 8 : 16, half = Math.PI / sides, out = (r * (1 + Math.cos(half))) / 2 / Math.cos(half), side = 2 * out * Math.tan(half), apothem = out;
	if (!hole) return Array.from({ length: sides / 2 }, (_, i) => ({ x, y, ...upright((i * 360) / sides, 2 * apothem, side), gain: 2 * apothem * side }));
	// A little over what fills it, so that no slit opens.
	const deep = Math.max(1, apothem - hole * Math.cos(half) + 0.3);
	return Array.from({ length: sides }, (_, i) => { const a = (i * 2 * Math.PI) / sides, mid = apothem - deep / 2; return { x: x + mid * Math.cos(a), y: y + mid * Math.sin(a), ...upright((i * 360) / sides, deep, side), gain: deep * side, out: [Math.cos(a), Math.sin(a)] }; });
}
/** A board in a frame: upright planks side by side, each as long as the circle is there. Their corners lie under the frame, so `reach` is as far as it covers them, and `edge` where it begins. The drawing on them stays straight. */
export function boards({ at: [x, y], r }: Round, reach: number, edge: number): Slab[] {
	const half = Math.min(reach, Math.max(r, edge) + 0.3), out: Slab[] = [], tall = (from: number) => Math.sqrt(Math.max(0, half * half - from * from)), wide = (h: number) => Math.min(half, Math.sqrt(Math.max(0, reach * reach - h * h)));
	const first = Math.max(1, wide(half));
	out.push({ x, y, w: 2 * first, h: 2 * half, angle: 0, gain: 4 * first * half });
	for (let from = first; from < half - 0.2; ) {
		// No slivers: the last plank takes what would be left of it.
		const h = tall(from), to = Math.max(from + 1, wide(h)), w = (half - to < 1.5 ? half : to) - from;
		for (const side of [-1, 1]) out.push({ x: x + side * (from + w / 2), y, w, h: 2 * Math.max(0.5, h), angle: 0, gain: 2 * w * h });
		from += w;
	}
	return out;
}
/** The same box with an angle between -45 and 45. */
export function upright(angle: number, w: number, h: number): Pick<Slab, 'w' | 'h' | 'angle'> {
	const turns = Math.round(angle / 90), rest = angle - turns * 90;
	return turns % 2 ? { w: h, h: w, angle: rest } : { w, h, angle: rest };
}
