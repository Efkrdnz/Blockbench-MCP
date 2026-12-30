import type { Vec2 } from '@bbmcp/contract';

export type Dice = () => number;
/** The same number always gives the same drawing. */
export function dice(seed: string): Dice {
	let a = 2166136261;
	for (const char of seed) a = Math.imul(a ^ char.charCodeAt(0), 16777619);
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** One frame: 0 is empty, 1 the outer edge, 3 the core. The brighter one wins, so the order of strokes does not matter. */
export class Layer {
	readonly data: Uint8Array;
	readonly w: number;
	readonly h: number;
	readonly #block: Uint8Array;
	constructor(w: number, h: number, block: Uint8Array) {
		[this.w, this.h, this.#block] = [w, h, block];
		this.data = new Uint8Array(w * h);
	}
	put(x: number, y: number, level: number): void {
		[x, y] = [Math.floor(x), Math.floor(y)];
		if (x < 0 || y < 0 || x >= this.w || y >= this.h || this.#block[y * this.w + x]) return;
		const i = y * this.w + x;
		if (level > this.data[i]) this.data[i] = level;
	}
	get(x: number, y: number): number {
		return x < 0 || y < 0 || x >= this.w || y >= this.h ? 0 : this.data[y * this.w + x];
	}
	/** Pixels without a neighbour are dust, unless they are meant. */
	sweep(): void {
		const old = this.data.slice();
		for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
			if (!old[y * this.w + x]) continue;
			let near = 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && x + dx >= 0 && x + dx < this.w && y + dy >= 0 && y + dy < this.h && old[(y + dy) * this.w + x + dx]) near++;
			if (!near) this.data[y * this.w + x] = 0;
		}
	}
}

/** Kinks between the points: each half is thrown aside, by less every time. */
export function jagged(points: readonly Vec2[], rough: number, shortest: number, roll: Dice): Vec2[] {
	let line = points.map((p): Vec2 => [...p]);
	for (let round = 0; round < 8; round++) {
		const next: Vec2[] = [line[0]];
		let split = false;
		for (let i = 0; i + 1 < line.length; i++) {
			const [a, b] = [line[i], line[i + 1]], long = Math.hypot(b[0] - a[0], b[1] - a[1]);
			if (long > shortest * 1.5) {
				split = true;
				const t = 0.35 + roll() * 0.3, aside = (roll() < 0.5 ? -1 : 1) * (0.45 + roll() * 0.55) * rough * long;
				next.push([a[0] + (b[0] - a[0]) * t - ((b[1] - a[1]) / long) * aside, a[1] + (b[1] - a[1]) * t + ((b[0] - a[0]) / long) * aside]);
			}
			next.push(b);
		}
		line = next;
		if (!split) break;
	}
	return line;
}

/** Pixels of a line one after the other, corner to corner, each with its place 0..1 along it. */
export function trace(points: readonly Vec2[]): { x: number; y: number; t: number }[] {
	const out: { x: number; y: number; t: number }[] = [];
	const total = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0) || 1;
	let done = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const [a, b] = [points[i], points[i + 1]], long = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.ceil(long * 4));
		for (let k = 0; k <= steps; k++) {
			const [x, y] = [Math.floor(a[0] + ((b[0] - a[0]) * k) / steps), Math.floor(a[1] + ((b[1] - a[1]) * k) / steps)];
			const last = out[out.length - 1], before = out[out.length - 2];
			if (last?.x === x && last.y === y) continue;
			// Corner pixels make a line look like stairs.
			if (before && Math.abs(before.x - x) === 1 && Math.abs(before.y - y) === 1) out.pop();
			out.push({ x, y, t: (done + (long * k) / steps) / total });
		}
		done += long;
	}
	return out;
}
