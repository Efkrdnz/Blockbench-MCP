import type { Vec2 } from '@bbmcp/contract';
import { dice, jagged, Layer, tongue, trace, type Dice } from './brush.ts';
import type { EffectKind, Strength } from './schema.ts';
import type { Plane } from './sheets.ts';

export interface Style {
	kind: EffectKind;
	strength: Strength;
	frames: number;
	/** Plane pixels. */
	reach: number;
	/** On this plane, y down. */
	flow: Vec2;
	/** Bolts that were asked for, in plane pixels. */
	courses: { points: Vec2[]; branches: number }[];
	seed: string;
}
interface Edge {
	x: number;
	y: number;
	/** Away from the body. */
	nx: number;
	ny: number;
	/** Model pixels between the plane and the part of the body whose outline this is. */
	far: number;
}
/** An outline further away than this belongs to another plane. */
const NEAR = 5;
const BY: Record<Strength, number> = { calm: 0.55, normal: 1, wild: 1.8 };
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
const between = (roll: Dice, low: number, high: number) => low + (high - low) * roll();

/** Every frame of an effect on one plane. */
export function animate(plane: Plane, style: Style): Uint8Array[] {
	const { w, h, role } = plane;
	const closed = plane.block.map((v, i) => Number(v || ((role === 'rim' || role === 'spine') && plane.shape[i])));
	const layers = Array.from({ length: style.frames }, () => new Layer(w, h, closed));
	const roll = dice(style.seed);
	const edges = role === 'free' || role === 'skin' ? [] : outline(plane);
	const scene: Scene = { plane, style, layers, roll, edges };
	if (style.kind === 'electric') electric(scene);
	else if (style.kind === 'aura' || style.kind === 'flame') edges.length ? tongues(scene) : fire(scene);
	else if (style.kind === 'sparks') sparks(scene);
	else if (style.kind === 'smoke') smoke(scene);
	else slash(scene);
	if (style.kind !== 'sparks') for (const layer of layers) layer.sweep();
	return layers.map(({ data }) => data);
}
interface Scene {
	plane: Plane;
	style: Style;
	layers: Layer[];
	roll: Dice;
	edges: Edge[];
}

/** Pixels right outside the body, and the way out from each. */
function outline({ w, h, shape, block, depth }: Plane): Edge[] {
	const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && shape[y * w + x];
	const out: Edge[] = [];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		if (at(x, y) || block[y * w + x] || !(at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1))) continue;
		let [nx, ny, far] = [0, 0, depth ? 99 : 0];
		for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (at(x + dx, y + dy)) [nx, ny, far] = [nx - dx, ny - dy, Math.min(far, depth?.[(y + dy) * w + x + dx] ?? 0)];
		const long = Math.hypot(nx, ny);
		if (long > 0.5) out.push({ x: x + 0.5, y: y + 0.5, nx: nx / long, ny: ny / long, far });
	}
	const near = out.filter(({ far }) => far <= NEAR);
	return near.length > out.length * 0.15 ? near : out;
}

/** Runs `draw` for lives that start one after the other, so that every frame has some of each age. `age` 0..1. */
function lives({ style, layers }: Scene, slots: number, length: number, draw: (slot: number, life: number) => (layer: Layer, age: number, step: number) => void): void {
	const each = Math.max(1, Math.round(style.frames / length)), span = style.frames / each;
	for (let slot = 0; slot < slots; slot++) for (let life = 0; life < each; life++) {
		const start = Math.round((slot / slots) * span + life * span), paint = draw(slot, life);
		for (let step = 0; step < Math.round(span); step++) paint(layers[(start + step) % style.frames], step / span, step);
	}
}

/* ---------- electric ---------- */

/** One discharge: strikes bright, writhes, breaks up. The shape between its ends is another one in every frame. */
function bolt(layer: Layer, points: readonly Vec2[], step: number, thick: boolean, roll: Dice, fine: number): Vec2[] {
	const line = jagged(points, fine > 1 ? 0.5 : 0.36, fine > 1 ? 1.5 * fine : 2.3, roll), pixels = trace(line);
	let gap = 0;
	const side = roll() < 0.5 ? -1 : 1;
	for (const { x, y, t } of pixels) {
		if (step >= 2) {
			// What is left of it: pieces.
			if (gap <= 0 && roll() < 0.16) gap = 2 + Math.floor(roll() * 3);
			if (--gap >= 0) continue;
			layer.put(x, y, t > 0.15 && t < 0.6 ? 2 : 1);
			continue;
		}
		const core = thick ? (step ? t > 0.08 && t < 0.72 : t < 0.88) : t > 0.15 && t < 0.55;
		layer.put(x, y, core ? 3 : 2);
	}
	// The strike itself is wider: its bright side fills the corners of the line, and nothing dark stands beside the core.
	if (step === 0 && thick) pixels.forEach(({ x, y, t }, i) => {
		const next = pixels[i + 1];
		if (t > 0.94) return;
		if (next && next.x !== x && next.y !== y) layer.put(next.x, y, 2);
		else if (next && next.x === x) layer.put(x + side, y, t < 0.7 ? 2 : 1);
		else layer.put(x, y + side, t < 0.7 ? 2 : 1);
	});
	return line;
}
function electric(scene: Scene): void {
	const { plane: { role, fine, w, h, shape }, style, roll, edges } = scene, by = BY[style.strength];
	const forked = (points: Vec2[], branches: number, long: number) => (layer: Layer, _age: number, step: number) => {
		if (step > 2) return;
		const line = bolt(layer, points, step, true, roll, fine);
		for (let i = 0; i < branches && step < 2; i++) {
			const k = 1 + Math.floor(roll() * Math.max(1, line.length - 2)), a = line[Math.min(k, line.length - 1)], b = line[Math.max(0, k - 1)];
			const lean = Math.atan2(a[1] - b[1], a[0] - b[0]) + (roll() < 0.5 ? -1 : 1) * between(roll, 0.6, 1.2), reach = long * between(roll, 0.6, 1.3);
			bolt(layer, [a, [a[0] + Math.cos(lean) * reach, a[1] + Math.sin(lean) * reach]], step + 1 > 1 ? 1 : 0, false, roll, fine);
		}
	};
	if (style.courses.length) {
		for (const { points, branches } of style.courses) {
			// Two that take turns: one strikes while the other breaks up.
			lives(scene, 2, 4, () => forked(points.map((p): Vec2 => [...p]), branches, style.reach));
		}
		if (role === 'free' || role === 'skin') return;
	}
	if (role === 'skin') {
		const line = middle(shape, w, h);
		if (!line) return;
		// On a small side two at once would be a knot.
		const small = line.long < 22 * fine;
		lives(scene, small ? clamp(Math.round(by), 1, 2) : clamp(Math.round(2 * by), 1, 4), 4, () => {
			const long = between(roll, small ? 0.8 : 0.55, 1), from = between(roll, 0, 1 - long), points: Vec2[] = [];
			const count = clamp(Math.round((line.long * long) / (7 * fine)), 2, 7);
			let lane = between(roll, -0.5, 0.5);
			for (let i = 0; i <= count; i++) {
				const { x, y, half, ax, ay } = line.at(from + (long * i) / count), aside = lane * half;
				lane = clamp(lane + between(roll, -0.55, 0.55), -0.75, 0.75);
				points.push([x + ax * aside, y + ay * aside]);
			}
			return forked(points, small ? 1 : Math.round(2 * by), Math.min(9 * fine, line.wide * 0.7 + style.reach * 0.4));
		});
		return;
	}
	if (!edges.length) return;
	const arcs = clamp(Math.round((edges.length / fine / (role === 'rim' ? 24 : 30)) * by), 2, 14);
	lives(scene, arcs, 4, () => {
		const points = arc(scene) ?? tendril(scene), thick = roll() < 0.55;
		return (layer, _age, step) => {
			if (step > 2) return;
			const line = bolt(layer, points, step, thick, roll, fine), from = line[Math.floor(line.length * between(roll, 0.3, 0.7))];
			if (!thick || step > 1) return;
			// A spike that did not find its way back.
			const near = edges.reduce((best, e) => (Math.hypot(e.x - from[0], e.y - from[1]) < Math.hypot(best.x - from[0], best.y - from[1]) ? e : best)), lean = Math.atan2(near.ny, near.nx) + between(roll, -0.9, 0.9), long = style.reach * between(roll, 0.35, 0.7);
			bolt(layer, [from, [from[0] + Math.cos(lean) * long, from[1] + Math.sin(lean) * long]], 1, false, roll, fine);
		};
	});
}
/** Leaves the outline and comes back to it further on. */
function arc({ plane: { fine, w, h, shape }, style: { reach }, roll, edges }: Scene): Vec2[] | null {
	for (let turn = 0; turn < 20; turn++) {
		const a = edges[Math.floor(roll() * edges.length)], wide = between(roll, 5, 14) * fine;
		const near = edges.filter((e) => Math.abs(Math.hypot(e.x - a.x, e.y - a.y) - wide) < 1.5 * fine && e.nx * a.nx + e.ny * a.ny > 0.1);
		if (!near.length) continue;
		const b = near[Math.floor(roll() * near.length)], high = reach * between(roll, 0.4, 1), skew = between(roll, 0.25, 0.75);
		const [nx, ny] = [(a.nx + b.nx) / 2, (a.ny + b.ny) / 2], base = (t: number): Vec2 => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
		// Not a bow: up steeply at one end, along, and down again.
		const line = [[skew * 0.45, 0.7], [skew, 1], [skew + (1 - skew) * 0.6, between(roll, 0.45, 0.85)]].map(([t, up]): Vec2 => [base(t)[0] + nx * high * up, base(t)[1] + ny * high * up]);
		if (line.some(([x, y]) => x < 0 || y < 0 || x >= w || y >= h || shape[Math.floor(y) * w + Math.floor(x)])) continue;
		return [[a.x, a.y], ...line, [b.x, b.y]];
	}
	return null;
}
/** Leaves the outline and ends in the air. */
function tendril({ style: { reach }, roll, edges }: Scene): Vec2[] {
	const a = edges[Math.floor(roll() * edges.length)], lean = Math.atan2(a.ny, a.nx) + between(roll, -0.6, 0.6), long = reach * between(roll, 0.7, 1.1);
	return [[a.x, a.y], [a.x + Math.cos(lean) * long, a.y + Math.sin(lean) * long]];
}

interface Middle {
	long: number;
	wide: number;
	at(t: number): { x: number; y: number; half: number; ax: number; ay: number };
}
/** The line through the middle of a shape, along its longer direction. */
function middle(shape: Uint8Array, w: number, h: number): Middle | null {
	const cells: Vec2[] = [];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (shape[y * w + x]) cells.push([x + 0.5, y + 0.5]);
	if (cells.length < 6) return null;
	const [mx, my] = [0, 1].map((k) => cells.reduce((sum, c) => sum + c[k], 0) / cells.length);
	const [xx, xy, yy] = cells.reduce(([a, b, c], [x, y]) => [a + (x - mx) ** 2, b + (x - mx) * (y - my), c + (y - my) ** 2], [0, 0, 0]);
	const lean = Math.atan2(2 * xy, xx - yy) / 2, [cos, sin] = [Math.cos(lean), Math.sin(lean)];
	const all = cells.map(([x, y]) => [(x - mx) * cos + (y - my) * sin, (y - my) * cos - (x - mx) * sin]);
	const [low, high] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))], count = Math.max(2, Math.round((high - low) / 3));
	const bins = Array.from({ length: count }, () => [Infinity, -Infinity]);
	for (const [t, a] of all) {
		const bin = bins[Math.min(count - 1, Math.floor(((t - low) / (high - low)) * count))];
		[bin[0], bin[1]] = [Math.min(bin[0], a), Math.max(bin[1], a)];
	}
	const good = bins.map((bin, i) => (bin[0] <= bin[1] ? { t: (i + 0.5) / count, mid: (bin[0] + bin[1]) / 2, half: (bin[1] - bin[0]) / 2 } : null)).filter((v) => v !== null);
	return {
		long: high - low, wide: (2 * good.reduce((sum, bin) => sum + bin.half, 0)) / good.length,
		at(t) {
			const { mid, half } = good.reduce((best, bin) => (Math.abs(bin.t - t) < Math.abs(best.t - t) ? bin : best)), along = low + t * (high - low);
			return { x: mx + along * cos - mid * sin, y: my + along * sin + mid * cos, half, ax: -sin, ay: cos };
		},
	};
}

/* ---------- tongues ---------- */

/** Energy that licks off an outline: tongues grow, lean with the flow, tear off and shrink. A broken rim holds them together. */
function tongues(scene: Scene): void {
	const { plane: { role, fine, w, h, shape, grounded }, style, layers, roll, edges } = scene, by = BY[style.strength], hot = style.kind === 'flame';
	const [fx, fy] = style.flow, flows = Math.hypot(fx, fy);
	// Nothing starts on the lee side: it would have to go through the body.
	const roots = edges.filter(({ nx, ny }) => nx * fx + ny * fy > (hot ? 0.1 : -0.45) * Math.max(0.2, flows));
	if (!roots.length) return;
	const wide = clamp(style.reach * (hot ? 0.95 : 0.62), 2 * fine, 7 * fine), slots = clamp(Math.round((roots.length / wide) * 0.62 * by), 2, 40);
	const order = Array.from({ length: slots }, (_, i) => (i * 7) % slots);
	lives(scene, slots, style.frames, (slot) => {
		// Spread over the outline, never evenly.
		const own = order[slot] ?? slot, root = roots[Math.floor((((own + between(roll, 0.1, 0.9)) / slots) * roots.length) % roots.length)];
		let [dx, dy] = [root.nx * 0.55 + fx * 1.1, root.ny * 0.55 + fy * 1.1];
		const long = Math.hypot(dx, dy) || 1, high = style.reach * between(roll, 0.65, 1.35), thick = wide * between(roll, 0.7, 1.2), sway = between(roll, -0.5, 0.5);
		[dx, dy] = [dx / long, dy / long];
		return (layer, age) => {
			const grown = Math.min(1, age / 0.4), gone = Math.max(0, (age - 0.55) / 0.45);
			const from = high * (gone * 0.75) - fine, to = high * (0.3 + 0.7 * grown + gone * 0.35), bend = sway * high * (0.4 + age);
			const point = (s: number): Vec2 => [root.x + dx * (from + (to - from) * s) - dy * bend * s * s, root.y + dy * (from + (to - from) * s) + dx * bend * s * s];
			const size = thick * (0.45 + 0.55 * grown) * (1 - gone * 0.75);
			tongue(layer, [0, 0.33, 0.66, 1].map(point), gone > 0 ? [size * 0.4, size, size * 0.55, 0.1] : [size, size * 0.85, size * 0.5, 0.1], (hot ? 0.62 : 0.8) * fine);
		};
	});
	// The rim: next to the body, with gaps that wander along it. On a plane across the body it would be a stripe over the flat side.
	if (role === 'spine') return;
	const near = (x: number, y: number, r: number) => { for (let k = 1; k <= r; k++) for (const [a, b] of [[k, 0], [-k, 0], [0, k], [0, -k]]) if (x + a >= 0 && y + b >= 0 && x + a < w && y + b < h && shape[(y + b) * w + x + a]) return true; return false; };
	const [p1, p2, p3] = [roll() * 6.28, roll() * 6.28, roll() * 6.28];
	layers.forEach((layer, f) => {
		const turn = (f / layers.length) * Math.PI * 2;
		for (const { x, y, nx, ny } of edges) {
			const wave = Math.sin((x * 0.42) / fine + p1 + turn) + Math.sin((y * 0.37) / fine + p2 - turn) + Math.sin(((x + y) * 0.23) / fine + p3 + turn * 2);
			const lee = nx * fx + ny * fy < -0.45 * Math.max(0.2, flows);
			if (wave < (lee ? (grounded ? 9 : 1) : -0.7) - (by - 1) * 0.4) continue;
			for (let k = 0; k < fine; k++) layer.put(x + nx * k, y + ny * k, wave > 0.7 || hot ? 2 : 1);
			if (wave > 1.3 && near(Math.floor(x), Math.floor(y), 1)) layer.put(x + nx * fine, y + ny * fine, 1);
		}
	});
}

/** Fire that stands by itself: a few tongues that never leave, and licks that tear off. */
function fire(scene: Scene): void {
	const { plane: { fine, w, h, origin }, style, layers, roll } = scene, by = BY[style.strength];
	const foot = Math.min(h, origin[1]), wide = w * 0.8, high = foot * 0.92;
	const count = clamp(Math.round(3 * (0.7 + by * 0.3)) + (w > 14 * fine ? 1 : 0), 2, 6), two = Math.PI * 2;
	const own = Array.from({ length: count }, (_, i) => {
		const x = ((i + 0.5) / count - 0.5) * wide * 0.72 + between(roll, -0.06, 0.06) * w;
		return { x, high: high * (1 - Math.abs(x / wide) * 1.25) * between(roll, 0.72, 0.95), thick: (wide / count) * between(roll, 1.5, 2), a: roll() * two, b: roll() * two, turns: roll() < 0.5 ? 1 : 2 };
	});
	layers.forEach((layer, f) => {
		const turn = (f / layers.length) * two;
		for (const { x, high, thick, a, b, turns } of own) {
			const tall = high * (0.84 + 0.16 * Math.sin(turn * turns + a)), sway = w * 0.11;
			const point = (s: number): Vec2 => [origin[0] + x * (1 - s * 0.35) + Math.sin(turn + b - s * 3.2) * sway * s, foot - tall * s];
			tongue(layer, [0, 0.25, 0.5, 0.75, 1].map(point), [thick * 0.9, thick * 1.15, thick * 0.95, thick * 0.5, 0.2], Math.max(fine * 0.8, thick * 0.13));
		}
	});
	lives(scene, clamp(Math.round(2 * by), 1, 4), style.frames / 2, () => {
		const x = origin[0] + between(roll, -0.3, 0.3) * w, from = between(roll, 0.55, 0.75) * high, lean = between(roll, -0.25, 0.25);
		return (layer, age) => {
			const y = foot - from - age * high * 0.35, size = Math.max(1.2 * fine, w * 0.17 * (1 - age));
			tongue(layer, [[x + lean * age * w * 0.5, y], [x + lean * (age + 0.3) * w * 0.5, y - size * 1.6]], [size, 0.3], Math.max(1, size * 0.4));
		};
	});
}

/* ---------- small things ---------- */

function sparks(scene: Scene): void {
	const { plane: { fine, w, h, origin }, style, roll, edges } = scene, by = BY[style.strength];
	const slots = clamp(Math.round((edges.length ? edges.length / fine / 11 : 6) * by), 2, 24);
	lives(scene, slots, Math.min(style.frames, 6), () => {
		const root = edges.length ? edges[Math.floor(roll() * edges.length)] : { x: origin[0] + between(roll, -0.1, 0.1) * w, y: Math.min(h - 1, origin[1] - 1), nx: between(roll, -0.6, 0.6), ny: -1 };
		const fast = (edges.length ? style.reach : h * 0.8) * between(roll, 0.8, 1.6), lean = Math.atan2(root.ny, root.nx) + between(roll, -0.7, 0.7), falls = (edges.length ? style.reach : h * 0.5) * 0.9;
		const at = (age: number): Vec2 => [root.x + Math.cos(lean) * fast * age, root.y + Math.sin(lean) * fast * age + falls * age * age];
		return (layer, age) => {
			const [x, y] = at(age), [px, py] = at(Math.max(0, age - 0.12));
			if (age < 0.6) layer.put(px, py, age < 0.35 ? 2 : 1);
			layer.put(x, y, age < 0.45 ? 3 : age < 0.75 ? 2 : 1);
		};
	});
}
function smoke(scene: Scene): void {
	const { plane: { fine, w, h, origin }, style, roll, edges } = scene, by = BY[style.strength], [fx, fy] = style.flow;
	const roots = edges.filter(({ nx, ny }) => nx * fx + ny * fy > 0.3), high = edges.length ? style.reach * 1.6 : h * 0.8;
	const big = clamp(high * 0.17, 1.4 * fine, 3.5 * fine), slots = clamp(Math.round((roots.length ? roots.length / big / 2.4 : 4) * by), 2, 16);
	lives(scene, slots, style.frames, () => {
		const root = roots.length ? roots[Math.floor(roll() * roots.length)] : { x: origin[0] + between(roll, -0.18, 0.18) * w, y: Math.min(h, origin[1]) - big };
		const size = big * between(roll, 0.75, 1.2), drift = between(roll, -0.35, 0.35) * high, bite = between(roll, 0, 6.28);
		return (layer, age) => {
			const r = size * (0.55 + 0.75 * Math.min(1, age / 0.6)), x = root.x + fx * high * age + drift * age * age, y = root.y + fy * high * age;
			// It is eaten from one side until a sickle is left.
			const eaten = Math.max(0, (age - 0.45) / 0.55) * 1.9, [ex, ey] = [x + Math.cos(bite) * r * (1.7 - eaten), y + Math.sin(bite) * r * (1.7 - eaten)];
			for (let py = Math.floor(y - r); py <= y + r; py++) for (let px = Math.floor(x - r); px <= x + r; px++) {
				const [dx, dy] = [px + 0.5 - x, py + 0.5 - y];
				if (Math.hypot(dx, dy) > r || (eaten && Math.hypot(px + 0.5 - ex, py + 0.5 - ey) < r)) continue;
				const light = (-dx * 0.55 - dy * 0.835) / r;
				layer.put(px, py, light > 0.35 ? 3 : light < -0.35 ? 1 : 2);
			}
		};
	});
}
/** A crescent that sweeps once around its centre: the head is bright, the tail falls apart into streaks. */
function slash({ plane: { w, h, origin }, style, layers, roll }: Scene): void {
	const [cx, cy] = origin, outer = Math.min(w, h) / 2 - 0.5, thick = outer * 0.42 * (0.8 + BY[style.strength] * 0.2), sweep = 3.6, start = -2.6;
	const streak = Array.from({ length: Math.ceil(outer) + 1 }, () => between(roll, 0.55, 1.15));
	layers.forEach((layer, f) => {
		const age = f / (layers.length - 1), head = start + sweep * Math.min(1, ((f + 0.8) / (layers.length - 1)) * 1.9) ** 0.8, tail = start + sweep * Math.max(0, (age - 0.22) / 0.78) ** 0.9;
		if (f === layers.length - 1) return;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const [dx, dy] = [x + 0.5 - cx, y + 0.5 - cy], r = Math.hypot(dx, dy);
			let a = Math.atan2(dy, dx);
			while (a < start) a += Math.PI * 2;
			if (r > outer || a > head) continue;
			const back = tail + (1 - streak[Math.floor(r)]) * 0.9 * age * 2;
			if (a < back) continue;
			// Widest behind the head, pointed at both ends.
			const t = (a - start) / Math.max(0.2, head - start), wide = thick * Math.sin(Math.PI * clamp(t, 0, 1) ** 1.5) * (1 - age * 0.55), deep = r - (outer - wide);
			if (deep < 0) continue;
			const rim = outer - r;
			layer.put(x, y, rim < Math.max(1, wide * 0.3) && age < 0.7 ? 3 : deep > wide * 0.35 && age < 0.85 ? 2 : 1);
		}
	});
}
