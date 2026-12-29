import type { Vec3 } from './contract.ts';
import type { CubeFacts, FaceFacts, Facts } from './facts.ts';
import { at } from './pixels.ts';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const size = (v: Vec3) => Math.hypot(...v);
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mean = (list: readonly number[]) => (list.length ? list.reduce((sum, v) => sum + v, 0) / list.length : 0);

/** Cubes laid end to end around a bend: a ring, a tail, a curved rim. */
export interface Chain {
	cubes: CubeFacts[];
	links: [CubeFacts, CubeFacts][];
}
const edgesOf = ({ corners: c }: CubeFacts) => [4, 2, 1].map((i) => {
	const edge = sub(c[i], c[0]), long = size(edge) || 1;
	return { long, way: edge.map((v) => v / long) as Vec3 };
});
/** Points on the outline and in the middle, close enough to notice where two cubes lie on or in each other. */
function points({ corners: c, size: dims }: CubeFacts): Vec3[] {
	const [x, y, z] = [4, 2, 1].map((i) => sub(c[i], c[0])), n = dims.map((v) => Math.min(12, Math.max(1, Math.ceil(v / 1.2))));
	const out: Vec3[] = [];
	for (let i = 0; i <= n[0]; i++) for (let j = 0; j <= n[1]; j++) for (let k = 0; k <= n[2]; k++) out.push([0, 1, 2].map((a) => c[0][a] + (x[a] * i) / n[0] + (y[a] * j) / n[1] + (z[a] * k) / n[2]) as Vec3);
	return out;
}
const local = ({ inverse: m }: CubeFacts, [x, y, z]: Vec3): Vec3 => [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
const touches = (a: CubeFacts, list: readonly Vec3[], slack = 0.3) => list.some((p) => local(a, p).every((v, i) => v > a.cube.from[i] - slack && v < a.cube.to[i] + slack));

export function chainsIn(facts: Facts): Chain[] {
	const notes = (facts.snapshot.meta.ext?.texture ?? {}) as { runs?: string[][]; apart?: string[] }, apart = new Set(notes.apart);
	const all = facts.cubes.filter((cube) => !apart.has(cube.cube.uuid) && !cube.plane && !cube.overlay && cube.faces.some((face) => face.grid));
	const body = all.map((cube) => ({ cube, points: points(cube), edges: edgesOf(cube), middle: mix(cube.corners[0], cube.corners[7], 0.5), reach: size(sub(cube.corners[7], cube.corners[0])) / 2 }));
	const links = body.map(() => [] as { to: number; turned: boolean }[]);
	for (let i = 0; i < body.length; i++) for (let k = i + 1; k < body.length; k++) {
		const [a, b] = [body[i], body[k]], share = a.cube.volume / b.cube.volume;
		if (share > 6 || share < 1 / 6 || size(sub(a.middle, b.middle)) > a.reach + b.reach + 0.5) continue;
		if (!touches(a.cube, b.points) && !touches(b.cube, a.points)) continue;
		const turned = a.edges.some(({ way }) => Math.max(...b.edges.map((other) => Math.abs(dot(way, other.way)))) < 0.996);
		links[i].push({ to: k, turned });
		links[k].push({ to: i, turned });
	}
	const out: Chain[] = [], taken = new Set<number>();
	const add = (group: readonly number[]) => {
		const own = new Set(group);
		for (const i of group) taken.add(i);
		out.push({ cubes: group.map((i) => body[i].cube), links: group.flatMap((i) => links[i].filter(({ to }) => own.has(to) && to > i).map(({ to }): [CubeFacts, CubeFacts] => [body[i].cube, body[to].cube])) });
	};
	const uuids = new Map(body.map(({ cube }, i) => [cube.cube.uuid, i]));
	for (const run of notes.runs ?? []) {
		const group = run.flatMap((uuid) => uuids.get(uuid) ?? []).filter((i) => !taken.has(i));
		if (group.length > 1) add(group);
	}
	const collect = (from: readonly number[], split: boolean) => {
		const open = new Set(from);
		for (const start of from) {
			if (!open.delete(start)) continue;
			const group = [start];
			for (const i of group) for (const { to } of links[i]) if (open.delete(to)) group.push(to);
			if (group.length < 4) continue;
			const own = new Set(group), joints = group.map((i) => links[i].filter(({ to }) => own.has(to))), flat = joints.flat();
			// Two neighbours each, three where a corner overlaps, and longer than broad: else it is a heap or a fan of plates.
			const broad = Math.max(...group.map((i) => [...body[i].edges].sort((a, b) => a.long - b.long)[1].long)), long = group.reduce((sum, i) => sum + Math.min(...links[i].filter(({ to }) => own.has(to)).map(({ to }) => size(sub(body[i].middle, body[to].middle)))), 0);
			if (joints.every((list) => list.length <= 3) && flat.filter(({ turned }) => turned).length >= flat.length / 2 && long > broad * 2.5) add(group);
			else if (split) {
				const byName = new Map<string, number[]>();
				for (const i of group) {
					const name = body[i].cube.cube.name.replace(/[_\s-]*\d+$/, '');
					byName.set(name, [...(byName.get(name) ?? []), i]);
				}
				if (byName.size > 1) for (const list of byName.values()) collect(list, false);
			}
		}
	};
	collect(body.map((_, i) => i).filter((i) => !taken.has(i)), true);
	return out;
}

interface Dot {
	x: number;
	y: number;
	at: Vec3;
	L: number;
}
function dots(face: FaceFacts): Dot[] {
	const { w, h } = face.grid!, [tl, tr, , bl] = face.corners, out: Dot[] = [];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const c = at(face, x, y), right = mix(tl, tr, (x + 0.5) / w), down = sub(bl, tl);
		if (c) out.push({ x, y, L: c.L, at: right.map((v, i) => v + (down[i] * (y + 0.5)) / h) as Vec3 });
	}
	return out;
}
export interface Joint {
	cubes: [CubeFacts, CubeFacts];
	/** Lightness steps between neighbouring pixels over the border, and inside both cubes in the same direction. */
	over: number;
	inside: number;
	/** How much darker both sides are at the border than two pixels further in. */
	line: number;
	pixels: number;
}
/** What the paint does where two cubes of a chain meet, on all sides that look the same way. A side in one plain colour says nothing, such as the back of a ring. */
export function joint(a: CubeFacts, b: CubeFacts): Joint | null {
	const all = a.faces.flatMap((fa) => b.faces.flatMap((fb) => (fa.grid && fb.grid && dot(fa.normal, fb.normal) >= 0.8 ? (border(a, b, fa, fb) ?? []) : [])));
	const drawn = all.filter(({ over, inside }) => over > 0.004 || inside > 0.004), sides = drawn.length ? drawn : all, pixels = sides.reduce((sum, j) => sum + j.pixels, 0);
	const pool = (of: (j: Joint) => number) => sides.reduce((sum, j) => sum + of(j) * j.pixels, 0) / pixels;
	return sides.length ? { cubes: [a, b], over: pool((j) => j.over), inside: pool((j) => j.inside), line: pool((j) => j.line), pixels } : null;
}
function border(a: CubeFacts, b: CubeFacts, fa: FaceFacts, fb: FaceFacts): Joint | null {
	const over: number[] = [], inside: number[] = [];
	const [da, db] = [dots(fa), dots(fb)], step = 1 / Math.max(fa.density[0], 0.2);
	if (!da.length || !db.length) return null;
	const pairs = da.flatMap((p) => {
		const q = db.reduce((best, d) => (size(sub(d.at, p.at)) < size(sub(best.at, p.at)) ? d : best));
		return size(sub(q.at, p.at)) < step * 1.35 ? [[p, q] as const] : [];
	});
	if (pairs.length < 2) return null;
	for (const [p, q] of pairs) over.push(Math.abs(p.L - q.L));
	const way = sub(mix(b.corners[0], b.corners[7], 0.5), mix(a.corners[0], a.corners[7], 0.5));
	const drops = ([[fa, da, 1, pairs.map(([p]) => p)], [fb, db, -1, pairs.map(([, q]) => q)]] as const).map(([face, list, sign, edge]) => {
		const [tl, tr, , bl] = face.corners, right = sub(tr, tl), down = sub(bl, tl);
		const sideways = Math.abs(dot(right, way)) / size(right) > Math.abs(dot(down, way)) / size(down), axis = sideways ? right : down;
		const inward = dot(axis, way) * sign > 0 ? -1 : 1, map = new Map(list.map((d) => [`${d.x},${d.y}`, d]));
		for (const d of list) {
			const next = map.get(sideways ? `${d.x + 1},${d.y}` : `${d.x},${d.y + 1}`);
			if (next) inside.push(Math.abs(next.L - d.L));
		}
		return edge.flatMap((d) => {
			const deep = map.get(sideways ? `${d.x + 2 * inward},${d.y}` : `${d.x},${d.y + 2 * inward}`);
			return deep ? [deep.L - d.L] : [];
		});
	});
	if (inside.length < 3) return null;
	return { cubes: [a, b], over: mean(over), inside: mean(inside), line: drops.every((list) => list.length) ? Math.min(mean(drops[0]), mean(drops[1])) : 0, pixels: over.length };
}
