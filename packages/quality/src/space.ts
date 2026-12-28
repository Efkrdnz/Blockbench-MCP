import { apply, type Matrix, type Vec2, type Vec3 } from './contract.ts';
import { cross, dot, unit, type CubeFacts, type FaceFacts } from './facts.ts';

/** How deep two boxes are pushed into each other, in pixels. Negative: the gap between them (a lower bound). */
export function overlapDepth(a: Box3, b: Box3): number {
	const axes: Vec3[] = [...a.axes, ...b.axes];
	for (const x of a.axes) for (const y of b.axes) {
		const c = cross(x, y);
		if (Math.hypot(...c) > 1e-4) axes.push(unit(c));
	}
	let least = Infinity;
	for (const axis of axes) {
		const reach = (box: Box3) => box.half.reduce((sum, half, i) => sum + half * Math.abs(dot(box.axes[i], axis)), 0);
		const depth = reach(a) + reach(b) - Math.abs(dot(axis, [b.centre[0] - a.centre[0], b.centre[1] - a.centre[1], b.centre[2] - a.centre[2]]));
		if (depth < least) least = depth;
	}
	return least;
}
export interface Box3 {
	centre: Vec3;
	/** Unit vectors. */
	axes: [Vec3, Vec3, Vec3];
	half: Vec3;
}
export function boxOf(cube: CubeFacts, matrix: Matrix = cube.matrix): Box3 {
	const { from, to, inflate } = cube.cube;
	const half = cube.size.map((side) => side / 2 + inflate) as Vec3;
	const column = (i: number): Vec3 => [matrix[i], matrix[4 + i], matrix[8 + i]];
	const axes = [0, 1, 2].map((i) => {
		const axis = column(i);
		half[i] = Math.max(0, half[i]) * Math.hypot(...axis);
		return unit(axis);
	}) as [Vec3, Vec3, Vec3];
	return { centre: apply(matrix, from.map((v, i) => (v + to[i]) / 2) as Vec3), axes, half };
}

/** Views for the outline test: front, side, top and two slanted ones. Opposite directions give the same outline. */
const VIEWS: { name: string; right: Vec3; up: Vec3 }[] = [
	{ name: 'front', right: [-1, 0, 0], up: [0, 1, 0] },
	{ name: 'side', right: [0, 0, 1], up: [0, 1, 0] },
	{ name: 'top', right: [1, 0, 0], up: [0, 0, -1] },
	...[45, -45].map((yaw) => {
		const a = (yaw * Math.PI) / 180, b = Math.PI / 6;
		return { name: `corner ${yaw}`, right: [Math.cos(a), 0, Math.sin(a)] as Vec3, up: [Math.sin(a) * Math.sin(b), Math.cos(b), -Math.cos(a) * Math.sin(b)] as Vec3 };
	}),
];
export interface Outline {
	view: string;
	/** Model pixels squared. */
	total: number;
	/** Per cube: the part of the outline that only this cube fills. */
	alone: Map<CubeFacts, number>;
}
/** Draws the outline from several sides and finds out what each cube adds to it. */
export function outlines(cubes: CubeFacts[], min: Vec3, max: Vec3): Outline[] {
	const extent = Math.max(1, ...max.map((v, i) => v - min[i]));
	const scale = Math.min(4, 160 / extent);
	return VIEWS.map(({ name, right, up }) => {
		const shapes = cubes.map((cube) => hull(cube.corners.map((c): Vec2 => [dot(c, right) * scale, -dot(c, up) * scale])));
		const all = shapes.flat();
		const x0 = Math.floor(Math.min(...all.map((p) => p[0]))), y0 = Math.floor(Math.min(...all.map((p) => p[1])));
		const w = Math.ceil(Math.max(...all.map((p) => p[0]))) - x0 + 1, h = Math.ceil(Math.max(...all.map((p) => p[1]))) - y0 + 1;
		// Per cell: 0 empty, n + 1 for cube n alone, -1 for several.
		const cells = new Int32Array(w * h);
		shapes.forEach((shape, n) => fill(shape, x0, y0, w, h, (i) => (cells[i] = cells[i] === 0 ? n + 1 : -1)));
		const alone = new Map<CubeFacts, number>(cubes.map((cube) => [cube, 0]));
		let total = 0;
		const unitArea = 1 / (scale * scale);
		for (const value of cells) {
			if (!value) continue;
			total += unitArea;
			if (value > 0) alone.set(cubes[value - 1], alone.get(cubes[value - 1])! + unitArea);
		}
		return { view: name, total, alone };
	});
}
/** Filled cells of one model pixel, seen from the front, the side and above. */
export function cellsOf(cubes: CubeFacts[]): Set<string>[] {
	return VIEWS.slice(0, 3).map(({ right, up }) => {
		const shapes = cubes.map((cube) => hull(cube.corners.map((c): Vec2 => [dot(c, right), -dot(c, up)])));
		const all = shapes.flat();
		const x0 = Math.floor(Math.min(...all.map((p) => p[0]))), y0 = Math.floor(Math.min(...all.map((p) => p[1])));
		const w = Math.ceil(Math.max(...all.map((p) => p[0]))) - x0 + 1, h = Math.ceil(Math.max(...all.map((p) => p[1]))) - y0 + 1;
		const out = new Set<string>();
		for (const shape of shapes) fill(shape, x0, y0, w, h, (i) => out.add(`${(i % w) + x0},${Math.floor(i / w) + y0}`));
		return out;
	});
}
function hull(points: Vec2[]): Vec2[] {
	const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const turn = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	const half = (list: Vec2[]) => {
		const out: Vec2[] = [];
		for (const p of list) {
			while (out.length > 1 && turn(out[out.length - 2], out[out.length - 1], p) <= 1e-9) out.pop();
			out.push(p);
		}
		out.pop();
		return out;
	};
	return [...half(sorted), ...half(sorted.reverse())];
}
function fill(shape: Vec2[], x0: number, y0: number, w: number, h: number, visit: (index: number) => void): void {
	if (shape.length < 3) return;
	const top = Math.max(0, Math.floor(Math.min(...shape.map((p) => p[1])) - y0)), bottom = Math.min(h - 1, Math.ceil(Math.max(...shape.map((p) => p[1])) - y0));
	for (let y = top; y <= bottom; y++) {
		const line = y + y0 + 0.5;
		let from = Infinity, to = -Infinity;
		shape.forEach((a, i) => {
			const b = shape[(i + 1) % shape.length];
			if (a[1] > line === b[1] > line) return;
			const x = a[0] + ((line - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
			from = Math.min(from, x);
			to = Math.max(to, x);
		});
		for (let x = Math.max(0, Math.ceil(from - x0 - 0.5)); x + x0 + 0.5 < to && x < w; x++) visit(y * w + x);
	}
}

export interface Clash {
	a: FaceFacts;
	b: FaceFacts;
	/** Model pixels squared. */
	area: number;
	/** World centre of the shared patch. */
	centre: Vec3;
	/** Corners of the shared patch. */
	patch: Vec3[];
}
/** Faces of two cubes that look the same way, lie in one plane and overlap: the game cannot decide which to draw. */
export function sharedPlanes(cubes: CubeFacts[], near = 0.01): Clash[] {
	const out: Clash[] = [];
	for (let i = 0; i < cubes.length; i++) {
		for (let j = i + 1; j < cubes.length; j++) {
			const [p, q] = [cubes[i], cubes[j]];
			if (p.min.some((v, k) => v > q.max[k] + near) || p.max.some((v, k) => v < q.min[k] - near)) continue;
			for (const a of p.faces) {
				for (const b of q.faces) {
					if (dot(a.normal, b.normal) < 0.9999) continue;
					if (b.corners.some((c) => Math.abs(dot(a.normal, [c[0] - a.corners[0][0], c[1] - a.corners[0][1], c[2] - a.corners[0][2]])) > near)) continue;
					const patch = clip(a, b);
					if (!patch) continue;
					out.push({ a, b, ...patch });
				}
			}
		}
	}
	return out;
}
function clip(a: FaceFacts, b: FaceFacts): { area: number; centre: Vec3; patch: Vec3[] } | null {
	const [o, x, , y] = a.corners;
	const along = (from: Vec3, to: Vec3): Vec3 => [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
	const right = unit(along(o, x)), down = unit(along(o, y));
	const w = Math.hypot(...along(o, x)), h = Math.hypot(...along(o, y));
	let shape: Vec2[] = b.corners.map((c) => [dot(along(o, c), right), dot(along(o, c), down)]);
	const cut = (inside: (p: Vec2) => number) => {
		const next: Vec2[] = [];
		shape.forEach((p, i) => {
			const q = shape[(i + 1) % shape.length];
			const [dp, dq] = [inside(p), inside(q)];
			if (dp >= 0) next.push(p);
			if (dp >= 0 !== dq >= 0) next.push([p[0] + ((q[0] - p[0]) * dp) / (dp - dq), p[1] + ((q[1] - p[1]) * dp) / (dp - dq)]);
		});
		shape = next;
	};
	cut((p) => p[0]);
	cut((p) => w - p[0]);
	cut((p) => p[1]);
	cut((p) => h - p[1]);
	if (shape.length < 3) return null;
	const area = Math.abs(shape.reduce((sum, p, i) => sum + p[0] * shape[(i + 1) % shape.length][1] - p[1] * shape[(i + 1) % shape.length][0], 0)) / 2;
	const lift = ([u, v]: Vec2) => o.map((c, i) => c + right[i] * u + down[i] * v) as Vec3;
	const centre = lift([shape.reduce((s, p) => s + p[0], 0) / shape.length, shape.reduce((s, p) => s + p[1], 0) / shape.length]);
	return { area, centre, patch: shape.map(lift) };
}
