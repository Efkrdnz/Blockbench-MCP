import type { Cutout, Spot } from './cutout.ts';
import { apart, depthInside, groups, type Lab } from './picture.ts';

/** Where model pixels lie on the picture. Grid coordinates count model pixels, x to the right and y down, 0,0 is the top left corner. */
export interface Frame {
	/** Picture position of the corner 0,0. */
	at: Spot;
	/** Clockwise turn of the grid on the picture, degrees. */
	angle: number;
	/** Picture pixels per model pixel. */
	cell: number;
	w: number;
	h: number;
}
const turn = (degrees: number): [number, number] => [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
export function toPicture({ at, angle, cell }: Frame, [x, y]: Spot): [number, number] {
	const [c, s] = turn(angle);
	return [at[0] + (x * c - y * s) * cell, at[1] + (x * s + y * c) * cell];
}
export function toGrid({ at, angle, cell }: Frame, [px, py]: Spot): [number, number] {
	const [c, s] = turn(angle), [dx, dy] = [(px - at[0]) / cell, (py - at[1]) / cell];
	return [dx * c + dy * s, dy * c - dx * s];
}
/** The same picture and pixel size, laid over it at another angle. `about` stays where it is; both frames are in model pixels. */
export function turned(frame: Frame, about: Spot, degrees: number, box: { x: number; y: number; w: number; h: number }): Frame {
	const next: Frame = { ...frame, angle: frame.angle + degrees, w: box.w, h: box.h }, pivot = toPicture(frame, about);
	const [c, s] = turn(next.angle);
	next.at = [pivot[0] + (box.x * c - box.y * s) * frame.cell, pivot[1] + (box.x * s + box.y * c) * frame.cell];
	return next;
}

/** Angle of the long axis against upright, and how much longer than wide the thing is. */
export function longAxis({ source: { w }, solid }: Cutout): { angle: number; ratio: number } {
	let [n, mx, my, xx, yy, xy] = [0, 0, 0, 0, 0, 0];
	solid.forEach((on, i) => on && (n++, (mx += i % w), (my += Math.floor(i / w))));
	[mx, my] = [mx / n, my / n];
	solid.forEach((on, i) => {
		if (!on) return;
		const [x, y] = [(i % w) - mx, Math.floor(i / w) - my];
		[xx, yy, xy] = [xx + x * x, yy + y * y, xy + x * y];
	});
	const half = Math.atan2(2 * xy, xx - yy) / 2, spread = Math.hypot(xx - yy, 2 * xy);
	// Direction of the axis, pointing up in the picture.
	let [dx, dy] = [Math.cos(half), Math.sin(half)];
	if (dy > 0) [dx, dy] = [-dx, -dy];
	return { angle: (Math.atan2(dx, -dy) * 180) / Math.PI, ratio: Math.sqrt((xx + yy + spread) / Math.max(1e-6, xx + yy - spread)) };
}

/** A grid around the thing. `angle`: which way on the picture is up in the model, clockwise from the top. */
export function layGrid({ source: { w }, solid }: Cutout, angle: number, size: { height?: number; width?: number; cell?: number }): Frame {
	const [c, s] = turn(angle);
	let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
	solid.forEach((on, i) => {
		if (!on) return;
		const [px, py] = [(i % w) + 0.5, Math.floor(i / w) + 0.5], [x, y] = [px * c + py * s, py * c - px * s];
		[x1, y1, x2, y2] = [Math.min(x1, x - 0.5), Math.min(y1, y - 0.5), Math.max(x2, x + 0.5), Math.max(y2, y + 0.5)];
	});
	const cell = size.cell ?? (size.height ? (y2 - y1) / size.height : (x2 - x1) / size.width!);
	const [gw, gh] = [Math.max(1, Math.ceil((x2 - x1) / cell - 0.02)), Math.max(1, Math.ceil((y2 - y1) / cell - 0.02))];
	const [left, top] = [(x1 + x2) / 2 - (gw * cell) / 2, (y1 + y2) / 2 - (gh * cell) / 2];
	return { at: [left * c - top * s, left * s + top * c], angle, cell, w: gw, h: gh };
}

export interface Sampled {
	w: number;
	h: number;
	/** Share of every model pixel that the thing covers. */
	cover: Float32Array;
	/** Picture pixels that lie in it and belong to the thing. */
	inside: number[][];
	/** The shine, 0..1. */
	glow: Float32Array;
}
export function sample({ source: { w, h }, solid, glow }: Cutout, frame: Frame, keep?: (picture: number) => boolean): Sampled {
	const out: Sampled = { w: frame.w, h: frame.h, cover: new Float32Array(frame.w * frame.h), inside: [], glow: new Float32Array(frame.w * frame.h) };
	const n = Math.max(1, Math.ceil(frame.cell)), [c, s] = turn(frame.angle), step = frame.cell / n;
	for (let gy = 0; gy < frame.h; gy++) for (let gx = 0; gx < frame.w; gx++) {
		const list: number[] = [], [ox, oy] = toPicture(frame, [gx, gy]);
		let shine = 0;
		for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
			const [u, v] = [(i + 0.5) * step, (j + 0.5) * step], px = Math.floor(ox + u * c - v * s), py = Math.floor(oy + u * s + v * c);
			if (px < 0 || py < 0 || px >= w || py >= h) continue;
			const at = py * w + px;
			if (solid[at] && (!keep || keep(at))) list.push(at);
			else shine += glow[at];
		}
		const k = gy * frame.w + gx;
		out.cover[k] = list.length / (n * n);
		out.glow[k] = shine / (n * n);
		out.inside.push(list);
	}
	return out;
}

/**
 * Which model pixels are filled. Half covered or more, and beyond that what would otherwise be lost: tips and spikes narrower
 * than a pixel, which are what makes an outline recognisable.
 */
export function outline({ w, h, cover }: Sampled): Uint8Array {
	const out = Uint8Array.from(cover, (v) => Number(v >= 0.48));
	const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && out[y * w + x] === 1;
	const share = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : cover[y * w + x]);
	// A spike runs on in one direction and is empty on both sides of it.
	const more: number[] = [];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		if (on(x, y) || share(x, y) < 0.24) continue;
		for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
			if (!on(x + dx, y + dy)) continue;
			const sides = dx && dy ? [share(x - dx, y), share(x, y - dy)] : [share(x + dy, y + dx), share(x - dy, y - dx)];
			if (Math.max(...sides) < share(x, y) * 0.8 && share(x - dx, y - dy) < share(x, y)) {
				more.push(y * w + x);
				break;
			}
		}
	}
	for (const i of more) out[i] = 1;
	// Single empty pixels inside are holes in the drawing, not in the thing.
	for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (!on(x, y) && on(x - 1, y) && on(x + 1, y) && on(x, y - 1) && on(x, y + 1) && share(x, y) > 0.1) out[y * w + x] = 1;
	// A pixel that touches the rest with a corner only hangs in the air once it is a box. The fuller neighbour closes the gap.
	for (let round = 0; round < 12; round++) {
		const parts = groups(w, h, (i) => out[i] === 1, false);
		if (parts.length < 2) break;
		const main = new Set(parts[0]);
		let joined = false;
		for (const list of parts.slice(1)) {
			let best: [number, number] | null = null;
			for (const i of list) for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
				const x = i % w, y = (i - x) / w;
				if (x + dx < 0 || x + dx >= w || !main.has((y + dy) * w + x + dx)) continue;
				for (const k of [y * w + x + dx, (y + dy) * w + x]) if (!best || cover[k] > best[1]) best = [k, cover[k]];
			}
			if (best) (out[best[0]] = 1), (joined = true);
			else if (list.length < 2 && round === 0) out[list[0]] = 0;
		}
		if (!joined) break;
	}
	// One pixel that stands on a straight wall, or is missing in one, comes from where the grid happens to lie. Nobody would draw it.
	for (const [wx, wy] of [[1, 0], [0, 1]]) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const wall = (side: number) => [-2, -1, 1, 2].every((n) => on(x + wx * n + wy * side, y + wy * n + wx * side)), free = (side: number) => [-2, -1, 0, 1, 2].every((n) => !on(x + wx * n + wy * side, y + wy * n + wx * side));
		const row = [-2, -1, 1, 2].map((n) => on(x + wx * n, y + wy * n));
		for (const side of [1, -1]) {
			if (on(x, y) && row.every((v) => !v) && on(x + wy * side, y + wx * side) && wall(side) && share(x, y) < 0.85) out[y * w + x] = 0;
			if (!on(x, y) && row.every(Boolean) && on(x + wy * side, y + wx * side) && free(-side) && share(x, y) > 0.1) out[y * w + x] = 1;
		}
	}
	return out;
}

/** Width of the dark line that drawings have around them, in picture pixels. 0: there is none. */
export function inkWidth({ source: { w, h }, solid, lab }: Cutout): number {
	const deep = depthInside(w, h, solid, false), rings: number[][] = [];
	for (let i = 0; i < w * h; i++) if (solid[i] && deep[i] < 12) (rings[Math.floor(deep[i]) - 1] ??= []).push(lab[i * 3]);
	const light = Array.from(rings, (ring) => (ring?.length ? ring.sort((a, b) => a - b)[ring.length >> 1] : 1));
	const inner = light.slice(-3).reduce((a, b) => a + b, 0) / 3;
	const darkest = Math.min(...light.slice(0, 6));
	if (light.length < 8 || darkest > inner - 0.08) return 0;
	const from = light.indexOf(darkest);
	let to = from;
	while (to < 9 && light[to + 1] < (darkest + inner) / 2) to++;
	return to + 1;
}
export type { Lab };
export { apart };
