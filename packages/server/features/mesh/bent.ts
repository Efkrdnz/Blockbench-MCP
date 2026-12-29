import type { Vec3 } from '@bbmcp/contract';
import { Field, fitBoxes, type Box, type Frame } from './fit.ts';
import { allowed, axesToAngles, columnsOf, pointOf, shapeOf, type Shape, type Turning } from './frame.ts';
import { reach } from './space.ts';
import type { Volume } from './volume.ts';

export interface Segment {
	frame: Frame;
	box: Box;
	/** Where it hangs on the one before. */
	joint: Vec3;
}

const sub = (a: readonly number[], b: readonly number[]) => a.map((v, k) => v - b[k]) as Vec3;
const length = (v: readonly number[]) => Math.hypot(...v);

/** The middle line of a long part from the end nearest to `root`: points with the size of the cut there. */
export function middleLine(volume: Volume, cells: ArrayLike<number>, root: Vec3 | null, shape: Shape): { at: Vec3; area: number }[] {
	const own = new Set<number>(), { n, res } = volume;
	for (let k = 0; k < cells.length; k++) own.add(cells[k]);
	// The way through the part, not the straight way: a horn that curls back is still long.
	let start = cells[0], best = Infinity;
	const from = root ?? (pointOf(volume, cells[0]) as Vec3);
	const end = (goal: Vec3, sign: 1 | -1) => {
		best = Infinity;
		for (const i of own) {
			const d = sign * length(sub(pointOf(volume, i), goal));
			if (d < best) (best = d), (start = i);
		}
		return start;
	};
	const walk = (first: number[]) => {
		const steps = new Map(first.map((i) => [i, 0]));
		let queue = first;
		const near: [number, number][] = [];
		for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy || dz) near.push([dx + dy * n[0] + dz * n[0] * n[1], Math.hypot(dx, dy, dz)]);
		while (queue.length) {
			const next = new Set<number>();
			for (const i of queue) for (const [s, d] of near) {
				const j = i + s, way = steps.get(i)! + d;
				if (own.has(j) && way < (steps.get(j) ?? Infinity) - 1e-6) steps.set(j, way), next.add(j);
			}
			queue = [...next];
		}
		return steps;
	};
	// One cell would be a corner, and the way would start out askew. A whole end makes even slices.
	const wide = Math.sqrt(shape.volume / shape.extent[0]), first = pointOf(volume, end(from, 1));
	let steps = walk([...own].filter((i) => length(sub(pointOf(volume, i), first)) <= 0.6 * wide));
	if (!root) {
		const most = [...steps.values()].reduce((a, b) => Math.max(a, b), 0);
		steps = walk([...steps].filter(([, d]) => d >= most - 0.5 * wide * res).map(([i]) => i));
	}
	const slice = Math.max(1, Math.min(1.5, shape.thick * 0.6)) * res, bins: { sum: Vec3; count: number }[] = [];
	for (const [i, d] of steps) {
		const k = Math.floor(d / slice), p = pointOf(volume, i);
		const bin = (bins[k] ??= { sum: [0, 0, 0], count: 0 });
		for (let a = 0; a < 3; a++) bin.sum[a] += p[a];
		bin.count++;
	}
	const line = bins.filter(Boolean).map(({ sum, count }) => ({ at: sum.map((v) => v / count) as Vec3, area: count / res ** 3 / (slice / res) }));
	// The far end runs out into a corner too.
	const usual = line.map(({ area }) => area).sort((a, b) => a - b)[line.length >> 1];
	for (let k = 0; k * slice < wide * res && line.length > 4 && line[line.length - 1].area < 0.4 * usual; k++) line.pop();
	return line;
}

/** Corners of the line so that no point lies further than `off` from it, at most `most` pieces. */
export function corners(line: number[][], off: number, most: number, short = 0): number[] {
	const out = [0, line.length - 1];
	while (out.length <= most) {
		let far = off, where = -1;
		for (let k = 0; k + 1 < out.length; k++) {
			const [a, b] = [line[out[k]], line[out[k + 1]]], ab = sub(b, a), l = length(ab) || 1;
			for (let i = out[k] + 1; i < out[k + 1]; i++) {
				if (short && (length(sub(line[i], a)) < short || length(sub(line[i], b)) < short)) continue;
				const t = Math.max(0, Math.min(1, sub(line[i], a).reduce((s, v, x) => s + v * ab[x], 0) / l ** 2)), d = length(sub(line[i], a.map((v, x) => v + ab[x] * t) as Vec3));
				if (d > far) (far = d), (where = i);
			}
		}
		if (where < 0) break;
		out.push(where);
		out.sort((a, b) => a - b);
	}
	return out;
}
/** How far the middle line leaves the straight way between its ends, against its length. */
export function bendOf(line: { at: Vec3 }[]): number {
	if (line.length < 4) return 0;
	const [a, b] = [line[0].at, line[line.length - 1].at], ab = sub(b, a), l = length(ab) || 1;
	return Math.max(...line.map(({ at }) => {
		const t = sub(at, a).reduce((s, v, x) => s + v * ab[x], 0) / l ** 2;
		return length(sub(at, a.map((v, x) => v + ab[x] * t) as Vec3));
	})) / l;
}

/** A long, bent part as a row of turned boxes that reach a little into each other at the bends. */
export function fitBent(volume: Volume, cells: number[], line: { at: Vec3; area: number }[], shape: Shape, options: { most: number; turning: Turning; middle: number | null; steps?: number }): Segment[] {
	const points = line.map(({ at }) => at), thick = Math.sqrt(Math.max(1, line.reduce((s, { area }) => s + area, 0) / line.length));
	// How wide it is counts like a direction: a blade that gets narrower needs a cut there too.
	const width = line.map(({ at, area }) => [...at, area / (2 * Math.min(Math.max(0.5, shape.thick), Math.sqrt(area) || 1))]);
	const cuts = corners(width, Math.max(0.45, thick * 0.22), options.most, Math.max(2, thick * 0.9));
	const groups: number[][] = cuts.slice(1).map(() => []);
	for (const i of cells) {
		const p = pointOf(volume, i);
		let best = 0, near = Infinity;
		for (let k = 0; k + 1 < cuts.length; k++) {
			const a = points[cuts[k]], ab = sub(points[cuts[k + 1]], a), l = length(ab) || 1;
			const t = Math.max(0, Math.min(1, sub(p, a).reduce((s, v, x) => s + v * ab[x], 0) / l ** 2)), d = length(sub(p, a.map((v, x) => v + ab[x] * t) as Vec3));
			if (d < near) (near = d), (best = k);
		}
		groups[best].push(i);
	}
	const out: Segment[] = [], member = new Uint8Array(volume.solid.length);
	groups.forEach((own, k) => {
		if (own.length < volume.res ** 3) return;
		const along = sub(points[cuts[k + 1]], points[cuts[k]]), l = length(along) || 1, unit = along.map((v) => v / l) as Vec3;
		const part = shapeOf(volume, own);
		// The flat side of the whole part, not of a short piece of it.
		const flat = shape.extent[1] / shape.extent[2] > 1.4 ? shape.axes[2] : null;
		const axes: Vec3[] = [unit];
		if (flat) {
			const across: Vec3 = [flat[1] * unit[2] - flat[2] * unit[1], flat[2] * unit[0] - flat[0] * unit[2], flat[0] * unit[1] - flat[1] * unit[0]], s = length(across) || 1;
			axes.push(across.map((v) => v / s) as Vec3);
		}
		let rotation = options.middle !== null ? nod(unit) : allowed(axesToAngles(axes, !!flat), options.turning);
		if (options.middle !== null) rotation = allowed(rotation, options.turning);
		if (options.turning.singleAxis && rotation.filter((v) => v).length > 1) {
			const k = [0, 1, 2].reduce((a, b) => (Math.abs(rotation[b]) > Math.abs(rotation[a]) ? b : a));
			rotation = rotation.map((v, i) => (i === k ? v : 0)) as Vec3;
		}
		const pivot = part.mean.map((v, a) => (a === 0 && options.middle !== null ? options.middle : Math.round(v * 2) / 2)) as Vec3;
		const frame: Frame = { pivot, rotation };
		for (const i of own) member[i] = 1;
		const field = new Field(volume, member, own, frame);
		for (const i of own) member[i] = 0;
		const [box] = fitBoxes(field, { most: 1, least: 0, middle: options.middle });
		if (box) out.push({ frame, box: { from: box.from, size: box.size }, joint: points[cuts[k]] });
	});
	if (shape.extent[1] / shape.extent[2] > 1.4) follow(out, shape.axes[2]);
	overlap(out);
	aside(out);
	// No daylight between two pieces, however their pixels fell.
	for (let k = 1; k < out.length; k++) {
		const [before, own] = [[out[k - 1]], [out[k]]];
		reach(own, before, 3);
		out.splice(k - 1, 2, before[0], own[0]);
	}
	if (shape.extent[1] / shape.extent[2] > 1.4) for (const end of out.length > 1 ? [0, out.length - 1] : []) out.push(...point(volume, groups.flat(), out, end, shape.axes[2], options.steps ?? 1));
	return out;
}
/** A blade that runs out into a point: its last piece ends earlier, and one or two narrower ones go on from there. */
function point(volume: Volume, cells: number[], row: Segment[], end: number, flat: Vec3, steps: number): Segment[] {
	const { frame, box, joint } = row[end], beside = row[end ? end - 1 : 1], axes = columnsOf(frame.rotation), dot = (p: Vec3, q: ArrayLike<number>) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
	const local = (p: ArrayLike<number>) => axes.map((axis, k) => dot(axis, [0, 1, 2].map((i) => p[i] - frame.pivot[i])) + frame.pivot[k]);
	const centre = (s: Segment): Vec3 => {
		const own = columnsOf(s.frame.rotation), c = s.box.from.map((v, i) => v + s.box.size[i] / 2 - s.frame.pivot[i]);
		return [0, 1, 2].map((i) => own[0][i] * c[0] + own[1][i] * c[1] + own[2][i] * c[2] + s.frame.pivot[i]) as Vec3;
	};
	const way = sub(centre(row[end]), centre(beside)), long = [0, 1, 2].reduce((p, q) => (Math.abs(dot(axes[q], way)) > Math.abs(dot(axes[p], way)) ? q : p));
	const thin = [0, 1, 2].filter((k) => k !== long).reduce((p, q) => (Math.abs(dot(axes[q], flat)) > Math.abs(dot(axes[p], flat)) ? q : p)), wide = 3 - long - thin;
	const sign = Math.sign(dot(axes[long], way)), start = sign > 0 ? box.from[long] : box.from[long] + box.size[long];
	// How wide it is, pixel by pixel from where the piece begins.
	const slices: { low: number; high: number }[] = [];
	for (const i of cells) {
		const p = local(pointOf(volume, i)), k = Math.floor((p[long] - start) * sign);
		if (k < 0 || k > box.size[long] + 8 || p[wide] < box.from[wide] - 2 || p[wide] > box.from[wide] + box.size[wide] + 2) continue;
		const slice = (slices[k] ??= { low: Infinity, high: -Infinity });
		slice.low = Math.min(slice.low, p[wide] - 0.5 / volume.res);
		slice.high = Math.max(slice.high, p[wide] + 0.5 / volume.res);
	}
	let length = slices.findIndex((_, k) => !slices[k]);
	if (length < 0) length = slices.length;
	const breadth = (k: number) => (slices[k] ? slices[k].high - slices[k].low : 0), whole = box.size[wide];
	if (whole < 3 || length < 5 || breadth(length - 1) > 0.6 * whole) return [];
	let from = length;
	while (from > 2 && breadth(from - 1) < (steps > 1 ? 0.8 : 0.65) * whole) from--;
	if (length - from < 2) return [];
	const cuts = steps > 1 && length - from >= 4 && whole > 3 ? [from, from + Math.ceil((length - from) / 2), length] : [from, length], out: Segment[] = [];
	for (let k = 0; k + 1 < cuts.length; k++) {
		const own = slices.slice(cuts[k], cuts[k + 1]), mean = (side: 'low' | 'high') => own.reduce((sum, slice) => sum + slice[side], 0) / own.length;
		const size = [...box.size] as Vec3, at = [...box.from] as Vec3, middle = (mean('low') + mean('high')) / 2;
		size[wide] = Math.max(1, Math.min((out.at(-1)?.box.size[wide] ?? whole) - 1, Math.round(mean('high') - mean('low'))));
		// On one line with an edge of the piece before it, where it is near.
		at[wide] = [box.from[wide], box.from[wide] + whole - size[wide]].find((v) => Math.abs(v + size[wide] / 2 - middle) < 0.6) ?? box.from[wide] + Math.round(middle - size[wide] / 2 - box.from[wide]);
		size[long] = cuts[k + 1] - cuts[k];
		at[long] = sign > 0 ? start + cuts[k] : start - cuts[k + 1];
		out.push({ frame, box: { from: at, size }, joint });
	}
	box.size[long] = from;
	if (sign < 0) box.from[long] = start - from;
	return out;
}
const nod = (unit: Vec3): Vec3 => {
	const tilt = (Math.atan2(unit[1], -unit[2]) * 180) / Math.PI;
	return [((((tilt + 45) % 90) + 90) % 90) - 45, 0, 0];
};
/** On a blade one edge should run on from piece to piece. The pieces move by less than a pixel for it. */
function follow(row: Segment[], flat: Vec3): void {
	for (let k = 1; k < row.length; k++) {
		const [a, b] = [row[k - 1], row[k]], [axesA, axesB] = [a, b].map((s) => columnsOf(s.frame.rotation));
		const world = ({ frame, box }: Segment, axes: Vec3[], at: Vec3) => {
			const c = box.from.map((v, i) => v + box.size[i] * at[i] - frame.pivot[i]);
			return [0, 1, 2].map((i) => axes[0][i] * c[0] + axes[1][i] * c[1] + axes[2][i] * c[2] + frame.pivot[i]) as Vec3;
		};
		const way = sub(world(b, axesB, [0.5, 0.5, 0.5]), world(a, axesA, [0.5, 0.5, 0.5])), dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
		const main = (axes: Vec3[]) => [0, 1, 2].reduce((p, q) => (Math.abs(dot(axes[q], way)) > Math.abs(dot(axes[p], way)) ? q : p));
		const [la, lb] = [main(axesA), main(axesB)], wide = [0, 1, 2].filter((i) => i !== lb).reduce((p, q) => (Math.abs(dot(axesB[q], flat)) < Math.abs(dot(axesB[p], flat)) ? q : p));
		const same = [0, 1, 2].reduce((p, q) => (Math.abs(dot(axesA[q], axesB[wide])) > Math.abs(dot(axesA[p], axesB[wide])) ? q : p));
		if (same === la) continue;
		// Where the edges of the one before arrive, seen from this one.
		const end = dot(axesA[la], way) > 0 ? 1 : 0, start = dot(axesB[lb], way) > 0 ? 0 : 1;
		const edge = (s: Segment, axes: Vec3[], along: number, l: number, side: number, w: number) => dot(sub(world(s, axes, [0, 1, 2].map((i) => (i === l ? along : i === w ? side : 0.5)) as Vec3), b.frame.pivot), axesB[wide]);
		const before = [0, 1].map((side) => edge(a, axesA, end, la, side, same)).sort((p, q) => p - q), own = [0, 1].map((side) => edge(b, axesB, start, lb, side, wide));
		const [low, high] = [before[0] - own[0], before[1] - own[1]], by = Math.abs(low) < Math.abs(high) ? low : high;
		if (Math.abs(by) <= 1) b.box.from[wide] += Math.round(by * 20) / 20;
	}
}
/** Lengthens neighbours by half a pixel or one, until the outside of each bend is closed. */
function overlap(row: Segment[]): void {
	for (let k = 0; k + 1 < row.length; k++) {
		const [a, b] = [row[k], row[k + 1]];
		const middle = (s: Segment) => {
			const c = s.box.from.map((v, i) => v + s.box.size[i] / 2 - s.frame.pivot[i]), axes = columnsOf(s.frame.rotation);
			return [0, 1, 2].map((i) => axes[0][i] * c[0] + axes[1][i] * c[1] + axes[2][i] * c[2] + s.frame.pivot[i]) as Vec3;
		};
		const way = sub(middle(b), middle(a));
		const [ua, ub] = [a, b].map((s) => {
			const axes = columnsOf(s.frame.rotation), along = axes.map((axis) => axis[0] * way[0] + axis[1] * way[1] + axis[2] * way[2]);
			const k = [0, 1, 2].reduce((p, q) => (Math.abs(along[q]) > Math.abs(along[p]) ? q : p));
			return { k, sign: Math.sign(along[k]), axis: axes[k] };
		});
		const angle = Math.acos(Math.min(1, Math.abs(ua.axis[0] * ub.axis[0] + ua.axis[1] * ub.axis[1] + ua.axis[2] * ub.axis[2])));
		const across = Math.min(...a.box.size.filter((_, i) => i !== ua.k), ...b.box.size.filter((_, i) => i !== ub.k));
		// Both reach half the thickness times the tangent of half the angle too short.
		const need = Math.round((across / 2) * Math.tan(angle / 2) * 2 + 0.3);
		if (need < 1) continue;
		b.box.size[ub.k] += need;
		if (ub.sign > 0) b.box.from[ub.k] -= need;
	}
}

/** Neighbours that are equally wide share a plane where they overlap. Every second one stands a hair to the side. */
function aside(row: Segment[]): void {
	for (let k = 1; k < row.length; k += 2) {
		const { frame, box } = row[k], axes = columnsOf(frame.rotation);
		for (const other of [row[k - 1], row[k + 1]]) if (other) for (const [p, q] of columnsOf(other.frame.rotation).flatMap((axis, i) => axes.flatMap((own, j) => (Math.abs(axis[0] * own[0] + axis[1] * own[1] + axis[2] * own[2]) > 0.9995 ? [[i, j]] : [])))) {
			const at = (s: { frame: Frame; box: Box }, axis: number) => s.box.from[axis] - s.frame.pivot[axis] + columnsOf(s.frame.rotation)[axis].reduce((sum, v, i) => sum + v * s.frame.pivot[i], 0);
			const [a, b] = [at(other, p), at(row[k], q)];
			if (Math.abs(a - b) < 0.02 || Math.abs(a + other.box.size[p] - b - box.size[q]) < 0.02) box.from[q] += 0.05;
		}
	}
}
