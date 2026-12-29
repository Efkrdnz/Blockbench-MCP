import type { Cube, Vec3 } from '@bbmcp/contract';
import { fineness, pick, strokeAt, toothAt, type Form, type Plot } from './form.ts';
import type { Side } from './side.ts';
import type { Placed, Surface } from './surface.ts';

/**
 * A run: cubes that together are ONE surface, such as the pieces of a ring, a horn, a curved blade, a rim or a trunk. Everything in
 * here is measured along the run and across it, never per cube, so light, grain and drawing pass over the borders between the cubes.
 */
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: Vec3, d: Vec3, k: number): Vec3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (v: Vec3) => Math.hypot(...v);
const unit = (v: Vec3): Vec3 => {
	const length = size(v) || 1;
	return [v[0] / length, v[1] / length, v[2] / length];
};
const mean = (list: readonly Vec3[]): Vec3 => [0, 1, 2].map((i) => list.reduce((sum, p) => sum + p[i], 0) / list.length) as Vec3;
const wrap = (v: number, n: number) => ((v % n) + n) % n;
const AXES: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const TOWARDS: Record<Side, Vec3> = { front: [0, 0, -1], back: [0, 0, 1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0] };

/** Directions in which the points spread least and most (Jacobi). */
function spread(points: readonly Vec3[]): { value: number; axis: Vec3 }[] {
	const m = mean(points), a = [0, 1, 2].map((i) => [0, 1, 2].map((j) => points.reduce((sum, p) => sum + (p[i] - m[i]) * (p[j] - m[j]), 0) / points.length));
	const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
	for (let round = 0; round < 24; round++) {
		const [p, q] = ([[0, 1], [0, 2], [1, 2]] as const).reduce((best, at) => (Math.abs(a[at[0]][at[1]]) > Math.abs(a[best[0]][best[1]]) ? at : best));
		if (Math.abs(a[p][q]) < 1e-9) break;
		const angle = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), [c, s] = [Math.cos(angle), Math.sin(angle)];
		for (let k = 0; k < 3; k++) [a[k][p], a[k][q]] = [c * a[k][p] - s * a[k][q], s * a[k][p] + c * a[k][q]];
		for (let k = 0; k < 3; k++) [a[p][k], a[q][k]] = [c * a[p][k] - s * a[q][k], s * a[p][k] + c * a[q][k]];
		for (let k = 0; k < 3; k++) [v[k][p], v[k][q]] = [c * v[k][p] - s * v[k][q], s * v[k][p] + c * v[k][q]];
	}
	return [0, 1, 2].map((i) => ({ value: Math.max(0, a[i][i]), axis: [v[0][i], v[1][i], v[2][i]] as Vec3 })).sort((x, y) => x.value - y.value);
}

/** Points in every cube, its corners and edges included. */
function samples(form: Form, cubes: readonly Cube[]): Vec3[] {
	return cubes.flatMap((cube) => {
		const c = form.corners(cube), edges = [4, 2, 1].map((i) => sub(c[i], c[0]));
		const n = edges.map((edge) => Math.min(24, Math.max(1, Math.ceil(size(edge) / 0.7))));
		const out: Vec3[] = [];
		for (let i = 0; i <= n[0]; i++) for (let j = 0; j <= n[1]; j++) for (let k = 0; k <= n[2]; k++) out.push(plus(plus(plus(c[0], edges[0], i / n[0]), edges[1], j / n[1]), edges[2], k / n[2]));
		return out;
	});
}

/** Where a pixel lies on the run. */
export interface Spot {
	/** Model units from the start, along the bend. */
	u: number;
	/** Across, towards the outer or upper border, from the middle line. */
	v: number;
	/** -1 at the inner or lower border, 1 at the outer or upper one. */
	s: number;
	/** Model units to the nearer of front and back, 0 on them. */
	deep: number;
	/** Model units to the outer and to the inner border. */
	out: number;
	in: number;
	on: 'front' | 'outer' | 'inner';
	/** Direction to the outer border here. */
	across: Vec3;
}

export class Run {
	readonly members: ReadonlySet<string>;
	/** A ring: the end runs on into the start. */
	readonly closed: boolean;
	/** Model units. */
	readonly length: number;
	/** Broadest place and half the depth, model units. */
	readonly width: number;
	readonly depth: number;
	/** Out of its front. */
	readonly front: Vec3;
	readonly #line: Vec3[] = [];
	readonly #start: number[] = [];
	/** Per model unit along the run: outer border, inner border, front, back. */
	readonly #rims: [number, number, number, number][];
	readonly #outward: 1 | -1;

	constructor(form: Form, cubes: readonly Cube[], edge?: Side) {
		cubes = [...new Set(cubes)];
		this.members = new Set(cubes.map((cube) => cube.uuid));
		const points = samples(form, cubes), axes = spread(points);
		this.front = facing(axes, hinge(form, cubes));
		const flat = points.map((p) => plus(p, this.front, -dot(sub(p, points[0]), this.front)));
		const hole = holeOf(flat, this.front);
		this.closed = !!hole;
		if (hole) this.#line = circle(hole.middle, hole.radius, this.front);
		else {
			this.#line = middleLine(form, cubes, flat, axes);
			if (startsAtEnd(form, this.members, this.#line)) this.#line.reverse();
		}
		let sum = 0;
		this.#line.forEach((p, i) => this.#start.push((sum += i ? size(sub(p, this.#line[i - 1])) : 0)));
		this.length = sum;
		// The outer border: away from the middle of a bend, else up, else to the viewer's left. `edge` decides where the maker knows better.
		const [first, last] = [this.#line[0], this.#line[this.#line.length - 1]], half = this.#line.length > 2 ? this.#line[this.#line.length >> 1] : mean([first, last]);
		const along = unit(sub(half, first)), side = cross(along, this.front), bend = sub(half, mean([first, last]));
		const want = hole ? sub(half, hole.middle) : edge ? TOWARDS[edge] : size(bend) > sum * 0.08 ? bend : Math.abs(along[1]) > 0.8 ? cross([0, 1, 0], this.front) : ([0, 1, 0] as Vec3);
		this.#outward = dot(hole ? cross(unit(sub(this.#line[(this.#line.length >> 1) + 1], half)), this.front) : side, want) < 0 ? -1 : 1;
		const count = Math.max(1, Math.ceil(sum)), rims = Array.from({ length: count }, (): [number, number, number, number] => [-Infinity, Infinity, -Infinity, Infinity]);
		this.#rims = rims;
		for (const p of points) {
			const { u, v, w } = this.#at(p), bin = rims[Math.max(0, Math.min(count - 1, Math.floor(u)))];
			bin[0] = Math.max(bin[0], v);
			bin[1] = Math.min(bin[1], v);
			bin[2] = Math.max(bin[2], w);
			bin[3] = Math.min(bin[3], w);
		}
		rims.forEach((bin, i) => {
			if (Number.isFinite(bin[0])) return;
			const near = rims.map((b, k) => ({ b, d: Math.abs(k - i) })).filter(({ b }) => Number.isFinite(b[0])).sort((a, b) => a.d - b.d)[0];
			if (near) rims[i] = [...near.b];
		});
		// Corners of turned cubes stick out like the teeth of a saw. The form behind them is smooth.
		for (let round = 0; round < 2; round++) {
			const before = rims.map((bin) => [...bin]);
			const at = (i: number) => before[this.closed ? wrap(i, count) : Math.max(0, Math.min(count - 1, i))];
			rims.forEach((bin, i) => bin.forEach((_, k) => (bin[k] = (at(i - 1)[k] + 2 * at(i)[k] + at(i + 1)[k]) / 4)));
		}
		this.width = Math.max(...rims.map((bin) => bin[0] - bin[1]));
		this.depth = Math.max(...rims.map((bin) => bin[2] - bin[3])) / 2;
	}
	/** Nearest place on the middle line, and the distances from there. */
	#at(point: Vec3): { u: number; v: number; w: number; across: Vec3; end: number } {
		let best = Infinity, u = 0, foot = point, along: Vec3 = [1, 0, 0], end = 0;
		const line = this.#line, last = line.length - 2;
		for (let i = 0; i <= last; i++) {
			const step = sub(line[i + 1], line[i]), length = size(step) || 1, d = sub(point, line[i]);
			const raw = dot(d, step) / length ** 2;
			// Beyond a free end the line goes on straight.
			const t = Math.max(!this.closed && i === 0 ? -Infinity : 0, Math.min(!this.closed && i === last ? Infinity : 1, raw));
			const at = plus(line[i], step, t), away = size(sub(sub(point, at), [this.front[0] * dot(sub(point, at), this.front), this.front[1] * dot(sub(point, at), this.front), this.front[2] * dot(sub(point, at), this.front)]));
			if (away >= best - 1e-9) continue;
			[best, u, foot, along, end] = [away, this.#start[i] + t * length, at, unit(step), t < 0 ? -1 : t > 1 ? 1 : 0];
			// The direction turns between two pieces of the line instead of jumping.
			const before = i ? sub(line[i], line[i - 1]) : this.closed ? sub(line[0], line[last]) : step, after = i < last ? sub(line[i + 2], line[i + 1]) : this.closed ? sub(line[1], line[0]) : step;
			const k = Math.max(0, Math.min(1, t)), a = unit(plus(before, step, 1)), b = unit(plus(step, after, 1));
			along = unit([0, 1, 2].map((n) => a[n] * (1 - k) + b[n] * k) as Vec3);
		}
		const across = unit(cross(along, this.front)).map((v) => v * this.#outward) as Vec3, d = sub(point, foot);
		return { u, v: dot(d, across), w: dot(d, this.front), across, end };
	}
	/** For one face of a member. */
	on(plot: Plot): (x: number, y: number) => Spot {
		return (x, y) => {
			const at = plot.world(x, y), { u, v, w, across } = this.#at(at);
			const place = Math.max(0, Math.min(this.length - 1e-6, u)) - 0.5, count = this.#rims.length, i = Math.floor(place), t = place - i;
			const bin = (k: number) => this.#rims[this.closed ? wrap(k, count) : Math.max(0, Math.min(count - 1, k))];
			const [outer, inner, near, far] = [0, 1, 2, 3].map((k) => bin(i)[k] * (1 - t) + bin(i + 1)[k] * t);
			const half = Math.max(0.25, (outer - inner) / 2), s = Math.max(-1, Math.min(1, (v - (outer + inner) / 2) / half));
			const [face, side] = [Math.abs(dot(plot.out, this.front)), dot(plot.out, across)];
			// The cut at a free end belongs to the front: it carries on what is drawn beside it.
			return { u, v, s, out: Math.max(0, outer - v), in: Math.max(0, v - inner), deep: Math.max(0, Math.min(near - w, w - far)), on: face > 0.5 || Math.abs(side) < 0.35 ? 'front' : side > 0 ? 'outer' : 'inner', across };
		};
	}
}

/**
 * Cubes of one step that somebody laid end to end around a bend: a ring, a tail, a root, a curved rim. They get one drawing even when
 * the step does not say so, because a drawing that starts again on each of them shows the cubes. Boxes that stand alike share the
 * model's own grid already, and plates that fan out over each other are no chain.
 */
export function chainsOf(form: Form, cubes: readonly Cube[]): Run[] {
	const list = [...new Set(cubes)].filter((cube) => cube.to.every((v, i) => v - cube.from[i] + 2 * cube.inflate > 0.2) && cube.inflate <= 0.3);
	if (list.length < 4 || list.length > 400) return [];
	const own = list.map((cube) => {
		const points = samples(form, [cube]), middle = mean(points), c = form.corners(cube), edges = [4, 2, 1].map((i) => sub(c[i], c[0]));
		return { cube, points, middle, reach: Math.max(...c.map((p) => size(sub(p, middle)))), edges: edges.map(unit), long: Math.max(...edges.map(size)), volume: edges.reduce((v, edge) => v * size(edge), 1) };
	});
	const links = own.map(() => [] as { to: number; turned: boolean }[]);
	for (let i = 0; i < own.length; i++) for (let k = i + 1; k < own.length; k++) {
		const [a, b] = [own[i], own[k]], share = a.volume / b.volume;
		if (share > 6 || share < 1 / 6 || size(sub(a.middle, b.middle)) > a.reach + b.reach + 0.5) continue;
		if (!form.touch(a.cube, b.points) && !form.touch(b.cube, a.points)) continue;
		const turned = a.edges.some((edge) => Math.max(...b.edges.map((other) => Math.abs(dot(edge, other)))) < 0.996);
		links[i].push({ to: k, turned });
		links[k].push({ to: i, turned });
	}
	const out: Run[] = [];
	/** Whatever hangs together among these and is one chain. */
	const collect = (from: readonly number[], split: boolean) => {
		const open = new Set(from);
		for (const start of from) {
			if (!open.delete(start)) continue;
			const group = [start];
			for (const i of group) for (const { to } of links[i]) if (open.delete(to)) group.push(to);
			if (group.length < 4) continue;
			const inside = new Set(group), joints = group.map((i) => links[i].filter(({ to }) => inside.has(to))), all = joints.flat();
			const run = joints.every((list) => list.length <= 3) && all.filter(({ turned }) => turned).length >= all.length / 2 ? new Run(form, group.map((i) => own[i].cube)) : undefined;
			if (run && run.length > run.width * 3) out.push(run);
			else if (split) {
				// A ring that touches the grip and the blade: its maker gave the pieces one name and numbers.
				const byName = new Map<string, number[]>();
				for (const i of group) {
					const name = own[i].cube.name.replace(/[_\s-]*\d+$/, '');
					byName.set(name, [...(byName.get(name) ?? []), i]);
				}
				if (byName.size > 1) for (const list of byName.values()) collect(list, false);
			}
		}
	};
	collect(own.map((_, i) => i), true);
	return out;
}

/** The axis that pieces of a bend turn around. The bend is seen along it, also when a claw is deeper than it is high. */
function hinge(form: Form, cubes: readonly Cube[]): Vec3 | undefined {
	const edges = cubes.map((cube) => {
		const c = form.corners(cube);
		return [4, 2, 1].map((i) => unit(sub(c[i], c[0])));
	});
	const shared = edges[0].filter((edge) => edges.every((other) => other.some((e) => Math.abs(dot(e, edge)) > 0.996)));
	return shared.length === 1 ? shared[0] : undefined;
}
/** The front looks at the player if it can. A pole is as deep as wide, so any side would do. */
function facing(axes: ReturnType<typeof spread>, hinge?: Vec3): Vec3 {
	const [least, middle, most] = axes, round = !hinge && least.value > middle.value * 0.55;
	let front = hinge ?? least.axis;
	if (round) front = AXES.filter((axis) => Math.abs(dot(axis, most.axis)) < 0.7).sort((a, b) => b[2] - a[2])[0] ?? least.axis;
	if (round) front = unit(plus(front, most.axis, -dot(front, most.axis)));
	const near = AXES.find((axis) => Math.abs(dot(axis, front)) > 0.985);
	if (near) front = near;
	const main = [2, 0, 1].find((i) => Math.abs(front[i]) > 0.4) ?? 2;
	return (main === 1 ? front[1] < 0 : front[main] > 0) ? (front.map((v) => -v) as Vec3) : front;
}

/** A ring: something all around a middle that is empty. */
function holeOf(points: readonly Vec3[], front: Vec3): { middle: Vec3; radius: number } | null {
	const a = unit(Math.abs(front[1]) > 0.9 ? [1, 0, 0] : cross([0, 1, 0], front)), b = cross(front, a), o = mean(points);
	const flat = points.map((p) => [dot(sub(p, o), a), dot(sub(p, o), b)] as const);
	const [xs, ys] = [flat.map((p) => p[0]), flat.map((p) => p[1])];
	const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
	const away = flat.map(([x, y]) => Math.hypot(x - cx, y - cy)), middle = (Math.min(...away) + Math.max(...away)) / 2;
	const seen = new Set(flat.map(([x, y]) => Math.floor(((Math.atan2(y - cy, x - cx) / Math.PI + 1) / 2) * 23.999)));
	if (seen.size < 24 || Math.min(...away) < middle * 0.3) return null;
	return { middle: plus(plus(o, a, cx), b, cy), radius: middle };
}
/** From the lowest place, clockwise for somebody who looks at the front. */
function circle(middle: Vec3, radius: number, front: Vec3): Vec3[] {
	const down = unit(Math.abs(front[1]) > 0.9 ? [0, 0, 1] : plus([0, -1, 0], front, front[1])), right = cross(front, down);
	const n = Math.max(16, Math.round(radius * 2.5) * 2);
	return Array.from({ length: n + 1 }, (_, i) => plus(plus(middle, down, Math.cos((i / n) * 2 * Math.PI) * radius), right, -Math.sin((i / n) * 2 * Math.PI) * radius));
}

/** The line through the middle of something long, however it bends. */
function middleLine(form: Form, cubes: readonly Cube[], points: readonly Vec3[], axes: ReturnType<typeof spread>): Vec3[] {
	const straight = () => {
		// Cubes that stand alike share their own axis, to the pixel.
		const c = form.corners(cubes[0]), own = [4, 2, 1].map((i) => unit(sub(c[i], c[0]))), axis = [...own, ...AXES].find((a) => Math.abs(dot(a, axes[2].axis)) > 0.96) ?? axes[2].axis;
		const o = mean(points), at = points.map((p) => dot(sub(p, o), axis));
		return [plus(o, axis, Math.min(...at)), plus(o, axis, Math.max(...at))];
	};
	if (cubes.length < 2) return straight();
	// How far it is through the thing itself from one end, cell by cell.
	const key = (p: Vec3) => p.map((v) => Math.round(v)).join(), cells = new Map<string, { at: Vec3; list: Vec3[] }>();
	for (const p of points) {
		const cell = cells.get(key(p));
		if (cell) cell.list.push(p);
		else cells.set(key(p), { at: p.map((v) => Math.round(v)) as Vec3, list: [p] });
	}
	const list = [...cells.values()], index = new Map(list.map((cell, i) => [cell.at.join(), i]));
	const near: number[][] = list.map(({ at }) => {
		const out: number[] = [];
		for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
			const i = x || y || z ? index.get([at[0] + x, at[1] + y, at[2] + z].join()) : undefined;
			if (i !== undefined) out.push(i);
		}
		return out;
	});
	const walk = (from: number) => {
		const far = new Array<number>(list.length).fill(Infinity), open = new Set([from]);
		far[from] = 0;
		for (;;) {
			while (open.size) {
				let next = -1;
				for (const i of open) if (next < 0 || far[i] < far[next]) next = i;
				open.delete(next);
				for (const i of near[next]) {
					const d = far[next] + size(sub(list[i].at, list[next].at));
					if (d < far[i] - 1e-9) (far[i] = d), open.add(i);
				}
			}
			// Pieces with a gap between them: over the narrowest place.
			let jump: { i: number; d: number; away: number } | undefined;
			far.forEach((d, i) => {
				if (Number.isFinite(d)) return;
				far.forEach((reached, k) => {
					const away = Number.isFinite(reached) ? size(sub(list[i].at, list[k].at)) : Infinity;
					if (away < (jump?.away ?? Infinity)) jump = { i, d: reached + away, away };
				});
			});
			if (!jump) return far;
			far[jump.i] = jump.d;
			open.add(jump.i);
		}
	};
	const end = (far: number[]) => far.reduce((best, d, i) => (d > far[best] ? i : best), 0);
	const far = walk(end(walk(0))), total = Math.max(...far), count = Math.max(3, Math.round(total / 1.5));
	const bins: Vec3[][] = Array.from({ length: count }, () => []);
	list.forEach((cell, i) => bins[Math.min(count - 1, Math.floor((far[i] / total) * count))].push(...cell.list));
	let line = bins.filter((bin) => bin.length).map(mean);
	// As broad as long: a plate, not something that runs along a bend.
	const wide = bins.filter((bin) => bin.length).map((bin) => Math.max(...bin.map((p) => size(sub(p, mean(bin)))))).sort((a, b) => a - b);
	if (total < wide[wide.length >> 1] * 3) return straight();
	// The walk starts and ends in a corner, so the outermost places lie beside the middle and do not count.
	const chord = sub(line[line.length - 1], line[0]), way = unit(chord), inner = line.length > 4 ? line.slice(1, -1) : line;
	const beside = (from: Vec3, axis: Vec3) => Math.max(...inner.map((p) => size(cross(sub(p, from), axis))));
	if (Math.min(beside(line[0], way), beside(mean(points), axes[2].axis)) < Math.max(0.6, size(chord) * 0.05)) return straight();
	for (let round = 0; round < 3; round++) line = line.map((p, i) => (i && i < line.length - 1 ? ([0, 1, 2].map((k) => (line[i - 1][k] + 2 * p[k] + line[i + 1][k]) / 4) as Vec3) : p));
	// The outermost cells are cut off by their own middle. The line goes on to the ends of the thing.
	const reach = (from: Vec3, to: Vec3) => {
		const d = unit(sub(to, from)), more = Math.max(0, ...points.filter((p) => size(sub(p, to)) < 6).map((p) => dot(sub(p, to), d)));
		return plus(to, d, more);
	};
	const [head, tail] = [reach(line[1], line[0]), reach(line[line.length - 2], line[line.length - 1])];
	return [head, ...line.slice(1, -1), tail];
}
/** It starts where it grows out of something else. Free or held on both ends: the lower one. */
function startsAtEnd(form: Form, members: ReadonlySet<string>, line: readonly Vec3[]): boolean {
	const [a, b] = [line[0], line[line.length - 1]].map((end) => form.others(members).reduce((best, cube) => Math.min(best, ...form.corners(cube).map((p) => size(sub(p, end))), size(sub(mean(form.corners(cube)), end))), Infinity));
	return Math.abs(a - b) > 2.5 ? b < a : line[line.length - 1][1] < line[0][1] - 0.5;
}

/** The section of the surface: how it is rounded. The light follows from that alone. */
export const PROFILES = ['round', 'bevel', 'ridge', 'flat', 'hollow'] as const;
export type Profile = (typeof PROFILES)[number];
/** Tilt in degrees towards the border, by place between the middle (0) and the border (1). */
const TILT: Record<Profile, (s: number) => number> = {
	round: (s) => s * 78,
	bevel: (s) => (Math.abs(s) > 0.58 ? Math.sign(s) * 52 : 0),
	ridge: (s) => Math.sign(s) * 38,
	flat: () => 0,
	hollow: (s) => -s * 60,
};

export interface FormLight {
	profile: Profile;
	/** How many shades light and dark lie apart. */
	strength: number;
	/** Polished: a glint in the lightest zone and light thrown back into the darkest border. */
	shiny: boolean;
	shift: number;
}
/** One light over the whole run, from the upper left in front, in clear zones that follow the bend. The back mirrors the front. */
export function runLight(run: Run, plot: Plot, { profile, strength, shiny, shift }: FormLight): (x: number, y: number) => number {
	const at = run.on(plot), fine = fineness(plot), { front } = run;
	const up: Vec3 = Math.abs(front[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0], left = unit(cross(front, up));
	const lamp = unit([0, 1, 2].map((i) => front[i] * 0.5 + up[i] * 0.72 + left[i] * 0.46) as Vec3), base = dot(front, lamp);
	return (x, y) => {
		const { u, s, on, across } = at(x, y), step = Math.floor((u * plot.density) / fine);
		const tilt = ((on === 'front' ? TILT[profile](s) : on === 'outer' ? 84 : -84) * Math.PI) / 180;
		const lit = Math.cos(tilt) * base + Math.sin(tilt) * dot(across, lamp);
		// Borders of the zones wander a little, as a hand draws them.
		const zone = (lit - base) * strength + (toothAt(step + shift) - 0.6) * 0.16;
		let out = Math.max(-2, Math.min(1, Math.round(zone)));
		if (shiny && on === 'front' && zone > strength * 0.3 && Math.abs(Math.abs(s) - 0.5) < 0.34 && glint(step + shift * 3)) out += 1;
		if (shiny && on === 'front' && out === -2 && Math.abs(s) > 0.8 && strokeAt(step + shift)) out += 1;
		return out;
	};
}
/** Long, gap, short: a glint is never a ruled line. */
const GLINT = '000111111101100000000111100000';
const glint = (at: number) => pick(GLINT, at) === '1';

/**
 * The run rolled out: along it to the right, across it downwards. The outer rim comes first, then the front, then the inner rim. The back
 * gets the same drawing. On narrow places several rows fall on one pixel.
 */
export function runSurface(run: Run, parts: readonly { surface: Surface; plot: Plot }[], name: string): Surface | null {
	if (!parts.length) return null;
	const votes = new Map<number, number>();
	for (const { plot } of parts) votes.set(Math.max(1, Math.round(plot.density)), (votes.get(Math.max(1, Math.round(plot.density))) ?? 0) + plot.width * plot.height);
	const density = [...votes].sort((a, b) => b[1] - a[1])[0][0];
	const width = Math.max(1, Math.round(run.length * density)), high = Math.max(1, Math.round(run.width * density)), rim = Math.max(1, Math.round(run.depth * density));
	const height = high + 2 * rim, own = new Map<number, number[]>(), field: Placed[] = [];
	for (const { surface, plot } of parts) {
		const spot = run.on(plot);
		for (let y = 0; y < surface.height; y++) for (let x = 0; x < surface.width; x++) {
			const at = surface.at(x, y);
			if (at < 0) continue;
			const { u, s, deep, on } = spot(x, y), across = Math.floor(u * density + 1e-4), column = run.closed ? wrap(across, width) : Math.max(0, Math.min(width - 1, across));
			const down = Math.min(rim - 1, Math.floor(deep * density + 1e-4));
			const row = on === 'front' ? rim + Math.max(0, Math.min(high - 1, Math.floor(((1 - s) / 2) * high + 1e-4))) : on === 'outer' ? rim - 1 - down : rim + high + down;
			const exact = on === 'front' ? rim + ((1 - s) / 2) * high : on === 'outer' ? rim - deep * density : rim + high + deep * density;
			field.push({ at, x: run.closed ? wrap(u * density, width) : u * density, y: exact, off: true });
			const key = row * width + column, list = own.get(key);
			if (list) list.push(at);
			else own.set(key, [at]);
		}
	}
	const zone = (y: number) => (y < rim ? 0 : y < rim + high ? 1 : 2);
	const place = (x: number, y: number) => y * width + (run.closed ? wrap(x, width) : x);
	const exact = (x: number, y: number) => (y < 0 || y >= height || (!run.closed && (x < 0 || x >= width)) ? [] : (own.get(place(x, y)) ?? []));
	/** Where the run is narrow or bends, a place can stay empty. The next pixel in the same zone stands for it. */
	const near = (x: number, y: number): readonly number[] => {
		for (let d = 0; d < high; d++) for (const [dx, dy] of [[0, d], [0, -d], [1, d], [-1, d], [1, -d], [-1, -d]]) {
			const list = zone(y + dy) === zone(y) ? exact(x + dx, y + dy) : [];
			if (list.length) return list;
		}
		return [];
	};
	return { label: name, width, height, at: (x, y) => near(x, y)[0] ?? -1, spots: exact, field, faces: [...new Set(parts.map(({ surface }) => surface.label))], loop: run.closed, zones: [rim, high] };
}
