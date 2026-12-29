import type { Cutout, Spot } from './cutout.ts';
import { chroma, depthInside, groups, Sums, type Lab } from './picture.ts';

/** A thin line of light: lightning, a glowing crack, a rune. */
export interface Streak {
	id: string;
	/** Its course in picture pixels, longest way first, then branches. */
	paths: Spot[][];
	/** Picture pixels it covers. */
	pixels: number[];
	width: number;
	color: Lab;
	/** Share that lies on the thing; the rest is in the air. */
	on: number;
	length: number;
}

/** Finds lines that are clearly lighter than what is on both sides of them. */
export function streaks(cut: Cutout): Streak[] {
	const { source: { w, h }, lab, solid, glow, glowColor } = cut;
	const size = Math.max(w, h), near = Math.max(2, Math.round(size / 80)), light = new Sums(w, h, (i) => (solid[i] ? lab[i * 3] : 0)), full = new Sums(w, h, (i) => solid[i]);
	const shine = new Sums(w, h, (i) => glow[i]);
	// The shine is strongest right around the thing. That is its rim, not a line.
	const air = depthInside(w, h, Uint8Array.from(solid, (on) => 1 - on), false);
	const at = (i: number): Lab => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
	const lit = (i: number): boolean => {
		const x = i % w, y = (i - x) / w;
		if (solid[i]) {
			const share = full.mean(x, y, near);
			if (share < 0.35) return false;
			const color = at(i), rest = light.mean(x, y, near) / share;
			if (color[0] < 0.62 || color[0] - rest < 0.1) return false;
			// Without a shine anywhere only what is nearly white and stands out hard can be light. The rest is how the thing is drawn.
			if (!glowColor && (color[0] < 0.88 || color[0] - rest < 0.2)) return false;
			// White hot, or in the colour of the shine. A pale highlight on bone or steel is neither.
			return !glowColor || chroma(glowColor) < 0.02 || hueApart(color, glowColor) < 0.7 && chroma(color) > 0.035;
		}
		return air[i] > near * 0.8 && glow[i] > 0.3 && glow[i] - shine.mean(x, y, near) > 0.1;
	};
	const map = Uint8Array.from({ length: w * h }, (_, i) => Number(lit(i)));
	const out: Streak[] = [];
	const deep = depthInside(w, h, solid);
	for (const list of groups(w, h, (i) => map[i] === 1)) {
		if (list.length < size / 14) break;
		// A light edge all along the outline is how the drawing is lit.
		if (list.filter((i) => solid[i] && deep[i] < near * 0.8).length > list.length * 0.5) continue;
		const paths = courses(list, w, h, size / 25), length = paths.reduce((sum, path) => sum + long(path), 0);
		const width = list.length / Math.max(1, length);
		if (length < size / 22 || width > near * 1.6) continue;
		const color = [0, 1, 2].map((k) => list.reduce((sum, i) => sum + lab[i * 3 + k], 0) / list.length) as unknown as Lab;
		out.push({ id: `streak_${out.length + 1}`, paths, pixels: list, width, color, length, on: list.filter((i) => solid[i]).length / list.length });
	}
	return out;
}
const hueApart = (a: Lab, b: Lab) => Math.abs(Math.atan2(Math.sin(hue(a) - hue(b)), Math.cos(hue(a) - hue(b))));
const hue = ([, a, b]: Lab) => Math.atan2(b, a);
const long = (path: Spot[]) => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);

/** The longest way through a group of pixels, then what branches off from it. */
function courses(list: number[], w: number, h: number, least: number): Spot[][] {
	const own = new Set(list), out: Spot[][] = [];
	const walk = (from: number[]) => {
		const back = new Map<number, number>(from.map((i) => [i, -1])), steps = new Map(from.map((i) => [i, 0])), queue = [...from];
		for (const i of queue) {
			const x = i % w, y = (i - x) / w;
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
				const next = (y + dy) * w + x + dx;
				if (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h || !own.has(next) || back.has(next)) continue;
				back.set(next, i);
				steps.set(next, steps.get(i)! + 1);
				queue.push(next);
			}
		}
		return { back, far: queue[queue.length - 1], steps };
	};
	const trace = (back: Map<number, number>, end: number) => {
		const way: number[] = [];
		for (let i = end; i >= 0; i = back.get(i)!) way.push(i);
		return way;
	};
	const first = walk([walk([list[0]]).far]);
	const known = trace(first.back, first.far);
	out.push(simplify(known.map((i): Spot => [i % w, Math.floor(i / w)])));
	for (let n = 0; n < 5; n++) {
		const more = walk(known), way = trace(more.back, more.far);
		if (more.steps.get(more.far)! < least) break;
		out.push(simplify(way.map((i): Spot => [i % w, Math.floor(i / w)])));
		known.push(...way);
	}
	return out;
}
/** Leaves out points that lie on the way between their neighbours. */
export function simplify(path: Spot[], off = 2.2): Spot[] {
	if (path.length < 3) return path;
	const [a, b] = [path[0], path[path.length - 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
	let [far, at] = [0, 0];
	path.forEach((p, i) => {
		const d = Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l;
		if (d > far) [far, at] = [d, i];
	});
	return far <= off ? [a, b] : [...simplify(path.slice(0, at + 1), off).slice(0, -1), ...simplify(path.slice(at), off)];
}
