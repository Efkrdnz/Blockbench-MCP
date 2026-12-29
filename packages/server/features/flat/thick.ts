import { filled, type Picture } from './drawing.ts';

export interface Plate {
	x: number;
	y: number;
	w: number;
	h: number;
}
/** Cuts a drawing into few rectangles. Tries the largest first, rows and columns, and takes whichever needs the fewest. */
export function plates(picture: Picture): Plate[] {
	return [greedy(picture), runs(picture, false), runs(picture, true)].reduce((best, list) => (list.length < best.length ? list : best));
}
function greedy(picture: Picture): Plate[] {
	const { w, h } = picture, left = new Uint8Array(w * h);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) left[y * w + x] = Number(filled(picture, x, y));
	const out: Plate[] = [];
	for (;;) {
		let best: Plate | null = null;
		// Height of the free column above each cell, then the widest box under every such height.
		const high = new Int32Array(w);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) high[x] = left[y * w + x] ? high[x] + 1 : 0;
			for (let x = 0; x < w; x++) for (let end = x, low = Infinity; end < w && high[end]; end++) {
				low = Math.min(low, high[end]);
				if (!best || low * (end - x + 1) > best.w * best.h) best = { x, y: y - low + 1, w: end - x + 1, h: low };
			}
		}
		if (!best) return out;
		for (let y = best.y; y < best.y + best.h; y++) left.fill(0, y * w + best.x, y * w + best.x + best.w);
		out.push(best);
	}
}
/** Equal runs in neighbouring lines become one box. */
function runs(picture: Picture, down: boolean): Plate[] {
	const [lines, length] = down ? [picture.w, picture.h] : [picture.h, picture.w];
	const on = (line: number, i: number) => (down ? filled(picture, line, i) : filled(picture, i, line));
	const out: Plate[] = [];
	let open: Plate[] = [];
	for (let line = 0; line < lines; line++) {
		const next: Plate[] = [];
		for (let i = 0; i < length; i++) {
			if (!on(line, i)) continue;
			const start = i;
			while (i + 1 < length && on(line, i + 1)) i++;
			const same = open.find((box) => (down ? box.y === start && box.h === i - start + 1 : box.x === start && box.w === i - start + 1));
			if (same) {
				if (down) same.w++;
				else same.h++;
				next.push(same);
			} else {
				const box = down ? { x: line, y: start, w: 1, h: i - start + 1 } : { x: start, y: line, w: i - start + 1, h: 1 };
				out.push(box);
				next.push(box);
			}
		}
		open = next;
	}
	return out;
}
