import type { Vec3 } from '@bbmcp/contract';
import type { Stage } from './stage.ts';

/** Boxes of equal size over the whole model. Coordinates in model pixels, the middle of the model lies between two cells. */
export interface Grid {
	/** Cells per model pixel, even. */
	res: number;
	/** Lowest corner in model pixels, whole or half. */
	lo: Vec3;
	n: Vec3;
}
export const cellAt = (grid: Grid, x: number, y: number, z: number) => (z * grid.n[1] + y) * grid.n[0] + x;
export const cells = (grid: Grid) => grid.n[0] * grid.n[1] * grid.n[2];

export interface Volume extends Grid {
	/** 0 air, 1 inside, 2 thinner than a cell: only a skin. */
	solid: Uint8Array;
	/** Tag of the surface nearest to each solid cell, -1 for air. */
	tag: Int16Array;
	/** Steps to the air in any direction, diagonals count as one. */
	depth: Uint16Array;
	count: number;
	/** What was found out about the surface. */
	facts: { open: number; doubled: number; enclosed: number };
}

const MOST_CELLS = 9_000_000;
export function gridFor(stage: Stage, wanted?: number): Grid {
	const size = stage.max.map((v, k) => v - stage.min[k]);
	let res = wanted ?? (Math.max(...size) <= 20 ? 4 : 2);
	const margin = 2;
	const cellsAt = (r: number) => size.reduce((product, v) => product * (v + 2 * margin + 1) * r, 1);
	while (res > 2 && cellsAt(res) > MOST_CELLS) res -= 2;
	const lo = stage.min.map((v) => Math.floor(v) - margin) as Vec3;
	const n = stage.max.map((v, k) => Math.ceil(v + margin - lo[k]) * res) as Vec3;
	// Left and right of the middle there are equally many.
	const half = Math.max(stage.middle - lo[0], lo[0] + n[0] / res - stage.middle);
	lo[0] = stage.middle - half;
	n[0] = Math.round(2 * half * res);
	return { res, lo, n };
}

/**
 * Which cells are inside. Files from the internet are hollow, open, turned inside out or made of parts stuck into each
 * other, so three questions are asked: how often do lines along the axes wind into the surface, seen from both ends; can
 * the air outside get there; and is there a skin too thin to have an inside.
 */
export function fill(stage: Stage, grid: Grid, tagOf: ArrayLike<number>): Volume {
	const { n, res, lo } = grid, total = cells(grid);
	const { position } = stage, { index } = stage.mesh, triangles = index.length / 3;
	const votes = new Uint8Array(total);
	for (const axis of [0, 1, 2] as const) windings(stage, grid, axis, votes);

	// The skin itself, with the tag most of it has.
	const tag = new Int16Array(total).fill(-1), sure = new Uint16Array(total), facing = new Uint8Array(total);
	let doubled = 0;
	for (let t = 0; t < triangles; t++) {
		const own = tagOf[t], [a, b, c] = [0, 1, 2].map((k) => index[t * 3 + k] * 3);
		const [u, v] = [b, c].map((p) => [0, 1, 2].map((k) => position[p + k] - position[a + k])), normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]].map(Math.abs);
		const main = normal[0] > normal[1] && normal[0] > normal[2] ? 0 : normal[1] > normal[2] ? 1 : 2;
		eachPoint(position, index, t, 0.45 / res, (x, y, z) => {
			const at = (Math.floor((z - lo[2]) * res) * n[1] + Math.floor((y - lo[1]) * res)) * n[0] + Math.floor((x - lo[0]) * res);
			if (at < 0 || at >= total) return;
			if (tag[at] === own) sure[at] < 65535 && sure[at]++;
			else if (!sure[at]) (tag[at] = own), (sure[at] = 1), (facing[at] = main);
			else sure[at]--;
		});
	}
	const skin = new Uint8Array(total);
	for (let i = 0; i < total; i++) if (tag[i] >= 0) skin[i] = 1;

	const outside = flood(grid, skin);
	const solid = new Uint8Array(total);
	let enclosed = 0, inside = 0;
	for (let i = 0; i < total; i++) {
		if (votes[i] >= 4) solid[i] = 1;
		else if (!skin[i] && !outside[i]) (solid[i] = 1), enclosed++;
		if (solid[i]) inside++;
	}
	const step = [1, n[0], n[0] * n[1]];
	let open = 0, skins = 0;
	/** Is there anything with some body to it next to this cell? */
	const thick = (i: number) => {
		for (const dx of [-1, 0]) for (const dy of [-1, 0]) for (const dz of [-1, 0]) {
			const at = i + dx + dy * step[1] + dz * step[2];
			let full = true;
			for (const s of [0, 1, step[1], step[1] + 1, step[2], step[2] + 1, step[2] + step[1], step[2] + step[1] + 1]) if (solid[at + s] !== 1) full = false;
			if (full) return true;
		}
		return false;
	};
	for (let z = 2; z < n[2] - 2; z++) for (let y = 2; y < n[1] - 2; y++) for (let x = 2; x < n[0] - 2; x++) {
		const i = cellAt(grid, x, y, z);
		if (!skin[i]) continue;
		skins++;
		if (solid[i]) continue;
		// A sheet gets one layer of cells: the inside of another cell in front or behind will do. Beside it, it will not.
		const s = step[facing[i]];
		if (solid[i - s] || solid[i + s]) continue;
		let near = false;
		for (let dz = -1; dz <= 1 && !near; dz++) for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1 && !near; dx++) if (solid[i + dx + dy * step[1] + dz * step[2]] === 1 && thick(i + dx + dy * step[1] + dz * step[2])) near = true;
		if (!near) (solid[i] = 2), open++;
	}
	// Tags grow inwards from the surface.
	const queue = new Int32Array(total);
	let head = 0, tail = 0, count = 0;
	for (let i = 0; i < total; i++) {
		if (!solid[i]) continue;
		count++;
		if (tag[i] >= 0) queue[tail++] = i;
	}
	for (let i = 0; i < total; i++) {
		// The surface may run through the cell next door.
		if (solid[i] || tag[i] < 0) continue;
		for (const s of step) for (const j of [i - s, i + s]) if (j >= 0 && j < total && solid[j] && tag[j] < 0) (tag[j] = tag[i]), (queue[tail++] = j);
	}
	for (let i = 0; i < total; i++) if (!solid[i]) tag[i] = -1;
	while (head < tail) {
		const i = queue[head++];
		for (const s of step) for (const j of [i - s, i + s]) if (j >= 0 && j < total && solid[j] && tag[j] < 0) (tag[j] = tag[i]), (queue[tail++] = j);
	}
	for (let i = 0; i < total; i++) if (solid[i] && tag[i] < 0) tag[i] = 0;
	return { ...grid, solid, tag, depth: depthOf(grid, solid), count, facts: { open: skins ? open / skins : 0, doubled, enclosed: inside ? enclosed / inside : 0 } };
}

/** Points on a triangle no further apart than `gap`, at least one. */
export function eachPoint(position: Float32Array, index: Uint32Array, t: number, gap: number, visit: (x: number, y: number, z: number, a: number, b: number) => void): void {
	const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
	const ax = position[a], ay = position[a + 1], az = position[a + 2];
	const ux = position[b] - ax, uy = position[b + 1] - ay, uz = position[b + 2] - az;
	const vx = position[c] - ax, vy = position[c + 1] - ay, vz = position[c + 2] - az;
	const wide = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(ux - vx, uy - vy, uz - vz));
	const steps = Math.min(4096, Math.max(1, Math.ceil(wide / gap)));
	for (let i = 0; i < steps; i++) for (let j = 0; j < steps - i; j++) {
		const p = (i + 1 / 3) / steps, q = (j + 1 / 3) / steps;
		visit(ax + ux * p + vx * q, ay + uy * p + vy * q, az + uz * p + vz * q, p, q);
	}
}

/** Adds up to two votes per cell: is the surface wound around it, counted from either end of the line? */
function windings(stage: Stage, grid: Grid, axis: 0 | 1 | 2, votes: Uint8Array): void {
	const { n, lo, res } = grid, { position } = stage, { index } = stage.mesh;
	const b = ((axis + 1) % 3) as 0 | 1 | 2, c = ((axis + 2) % 3) as 0 | 1 | 2;
	// A hair off the middle, so that no line runs exactly through an edge.
	const eb = 0.5 + 0.0137, ec = 0.5 + 0.0211;
	const lines = n[b] * n[c], starts = new Uint32Array(lines + 1);
	const walk = (found: (line: number, at: number, sign: number) => void) => {
		for (let t = 0; t < index.length; t += 3) {
			const i = index[t] * 3, j = index[t + 1] * 3, k = index[t + 2] * 3;
			const b0 = (position[i + b] - lo[b]) * res - eb, c0 = (position[i + c] - lo[c]) * res - ec;
			const b1 = (position[j + b] - lo[b]) * res - eb, c1 = (position[j + c] - lo[c]) * res - ec;
			const b2 = (position[k + b] - lo[b]) * res - eb, c2 = (position[k + c] - lo[c]) * res - ec;
			const area = (b1 - b0) * (c2 - c0) - (b2 - b0) * (c1 - c0);
			if (!area) continue;
			const from = Math.max(0, Math.ceil(Math.min(b0, b1, b2))), to = Math.min(n[b] - 1, Math.floor(Math.max(b0, b1, b2)));
			const low = Math.max(0, Math.ceil(Math.min(c0, c1, c2))), high = Math.min(n[c] - 1, Math.floor(Math.max(c0, c1, c2)));
			for (let q = low; q <= high; q++) for (let p = from; p <= to; p++) {
				const w0 = ((b1 - p) * (c2 - q) - (b2 - p) * (c1 - q)) / area, w1 = ((b2 - p) * (c0 - q) - (b0 - p) * (c2 - q)) / area, w2 = 1 - w0 - w1;
				if (w0 < 0 || w1 < 0 || w2 < 0) continue;
				found(q * n[b] + p, (w0 * position[i + axis] + w1 * position[j + axis] + w2 * position[k + axis] - lo[axis]) * res - 0.5, area > 0 ? 1 : -1);
			}
		}
	};
	walk((line) => void starts[line + 1]++);
	for (let i = 0; i < lines; i++) starts[i + 1] += starts[i];
	const places = new Float32Array(starts[lines]), signs = new Int8Array(starts[lines]), next = starts.slice();
	walk((line, at, sign) => {
		places[next[line]] = at;
		signs[next[line]++] = sign;
	});
	const step = [1, n[0], n[0] * n[1]];
	for (let line = 0; line < lines; line++) {
		const from = starts[line], to = starts[line + 1];
		if (to - from < 2) continue;
		const order = Array.from({ length: to - from }, (_, i) => from + i).sort((p, q) => places[p] - places[q]);
		const all = order.reduce((sum, i) => sum + signs[i], 0);
		const base = (line % n[b]) * step[b] + Math.floor(line / n[b]) * step[c];
		let sum = 0;
		for (let k = 0; k + 1 < order.length; k++) {
			sum += signs[order[k]];
			const vote = (sum ? 1 : 0) + (sum - all ? 1 : 0);
			if (!vote) continue;
			const end = Math.min(n[axis] - 1, Math.floor(places[order[k + 1]]));
			for (let at = Math.max(0, Math.ceil(places[order[k]])); at <= end; at++) votes[base + at * step[axis]] += vote;
		}
	}
}

/** Everything the air can reach from the rim without crossing `wall`. */
function flood(grid: Grid, wall: Uint8Array): Uint8Array {
	const { n } = grid, total = cells(grid), seen = new Uint8Array(total), queue = new Int32Array(total);
	let head = 0, tail = 0;
	const visit = (i: number) => {
		if (seen[i] || wall[i]) return;
		seen[i] = 1;
		queue[tail++] = i;
	};
	for (let z = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) for (let x = 0; x < n[0]; x++) if (!x || !y || !z || x === n[0] - 1 || y === n[1] - 1 || z === n[2] - 1) visit(cellAt(grid, x, y, z));
	const step = [1, n[0], n[0] * n[1]];
	while (head < tail) {
		const i = queue[head++], x = i % n[0], y = Math.floor(i / n[0]) % n[1], z = Math.floor(i / step[2]);
		if (x) visit(i - 1);
		if (x < n[0] - 1) visit(i + 1);
		if (y) visit(i - step[1]);
		if (y < n[1] - 1) visit(i + step[1]);
		if (z) visit(i - step[2]);
		if (z < n[2] - 1) visit(i + step[2]);
	}
	return seen;
}

/** For every filled cell the steps to the nearest empty one, diagonals count as one: how large a cube fits around it. */
export function depthOf(grid: Grid, filled: ArrayLike<number>, beyond = 0): Uint16Array {
	const { n } = grid, out = new Uint16Array(cells(grid)), row = n[0], slab = n[0] * n[1];
	const near: number[] = [];
	for (let dz = -1; dz <= 0; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dz < 0 || dy < 0 || (dy === 0 && dx < 0)) near.push(dz * slab + dy * row + dx);
	for (const way of [1, -1]) {
		for (let k = 0; k < out.length; k++) {
			const i = way > 0 ? k : out.length - 1 - k;
			if (!filled[i]) continue;
			let best = way > 0 ? 65534 : out[i];
			for (const d of near) best = Math.min(best, (out[i + d * way] ?? beyond) + 1);
			out[i] = best;
		}
	}
	return out;
}
