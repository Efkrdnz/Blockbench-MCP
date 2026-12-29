import type { Vec3 } from '@bbmcp/contract';
import type { Stage } from './stage.ts';
import { depthOf, type Volume } from './volume.ts';

/** The smallest pieces the model is thought of in. Parts are made of them. */
export interface Atom {
	id: number;
	cells: number[];
	/** Names the file has for it: joint, object, material. */
	from: string;
	/** Joint it hangs on, or -1. */
	joint: number;
	/** Same piece on the other side, or -1. Itself when it lies in the middle. */
	twin: number;
}
export interface Source {
	name: string;
	joint: number;
}

/** What the surface itself says about parts: bones of a skeleton first, else objects, loose pieces and materials. */
export function readTags(stage: Stage): { tagOf: Int16Array; sources: Source[] } {
	const { mesh, position } = stage, { index, skin } = mesh, triangles = index.length / 3;
	const area = new Float32Array(triangles);
	for (let t = 0; t < triangles; t++) {
		const [a, b, c] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3];
		const u = [0, 1, 2].map((k) => position[b + k] - position[a + k]), v = [0, 1, 2].map((k) => position[c + k] - position[a + k]);
		area[t] = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
	}
	const keys = new Map<string, { id: number; source: Source; area: number }>(), own = new Int32Array(triangles);
	const put = (t: number, key: string, source: () => Source) => {
		let entry = keys.get(key);
		if (!entry) keys.set(key, (entry = { id: keys.size, source: source(), area: 0 }));
		entry.area += area[t];
		own[t] = entry.id;
	};
	const loose = skin ? null : looseParts(index, position);
	for (let t = 0; t < triangles; t++) {
		if (skin) {
			const held = new Map<number, number>();
			for (let k = 0; k < 3; k++) for (let j = 0; j < 4; j++) {
				const at = index[t * 3 + k] * 4 + j, w = skin.weight[at];
				if (w) held.set(skin.joint[at], (held.get(skin.joint[at]) ?? 0) + w);
			}
			const [joint] = [...held].sort((a, b) => b[1] - a[1])[0] ?? [-1];
			if (joint >= 0) {
				put(t, `j${joint}`, () => ({ name: mesh.joints[joint].name, joint }));
				continue;
			}
		}
		const o = mesh.object[t], m = mesh.material[t];
		put(t, `${o}/${loose ? loose[t] : 0}/${m}`, () => ({ name: [mesh.objects.length > 1 ? mesh.objects[o]?.name : '', mesh.materials.length > 1 ? mesh.materials[m]?.name : ''].filter(Boolean).join(' / '), joint: -1 }));
	}
	const all = [...keys.values()], total = all.reduce((sum, { area }) => sum + area, 0);
	const kept = all.filter(({ area }) => area > Math.max(1.5, total * 0.0025)).sort((a, b) => b.area - a.area).slice(0, 160);
	const to = new Int16Array(all.length).fill(LOOSE);
	kept.forEach(({ id }, i) => (to[id] = i));
	return { tagOf: Int16Array.from(own, (id) => to[id]), sources: kept.map(({ source }) => source) };
}
/** Too small to be a part of its own: goes to whatever it touches. */
export const LOOSE = 32000;

function looseParts(index: Uint32Array, position: Float32Array): Int32Array {
	const count = position.length / 3, parent = new Int32Array(count).map((_, i) => i);
	const find = (i: number) => {
		while (parent[i] !== i) i = parent[i] = parent[parent[i]];
		return i;
	};
	// Seams in the texture split points that lie in one place.
	const same = new Map<string, number>();
	for (let i = 0; i < count; i++) {
		const key = `${Math.round(position[i * 3] * 500)},${Math.round(position[i * 3 + 1] * 500)},${Math.round(position[i * 3 + 2] * 500)}`;
		const first = same.get(key);
		if (first === undefined) same.set(key, i);
		else parent[find(i)] = find(first);
	}
	for (let t = 0; t < index.length; t += 3) {
		const a = find(index[t]);
		parent[find(index[t + 1])] = a;
		parent[find(index[t + 2])] = a;
	}
	return Int32Array.from({ length: index.length / 3 }, (_, t) => find(index[t * 3]));
}

/** Cuts the volume into atoms: along the tags, and where there is only one lump, where something grows out of it. */
export function atomsOf(volume: Volume, sources: Source[], options: { split: boolean; finest: number; symmetric?: boolean }): { atoms: Atom[]; atomAt: Int16Array } {
	const { solid, tag, n, res } = volume, around = [-1, 0, 1].flatMap((z) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => (z * n[1] + y) * n[0] + x))).filter((s) => s);
	spread(volume, (i) => tag[i] === LOOSE, tag);
	const least = Math.max(2 * res ** 3, volume.count * options.finest);
	const atomAt = new Int16Array(solid.length).fill(-1), groups: { cells: number[]; tag: number }[] = [];
	const seen = new Uint8Array(solid.length);
	for (let start = 0; start < solid.length; start++) {
		if (!solid[start] || seen[start]) continue;
		const cells = [start], own = tag[start];
		seen[start] = 1;
		// Corners count too: a thin sheet that leans is a flight of stairs that touch only there.
		for (let k = 0; k < cells.length; k++) for (const s of around) {
			const j = cells[k] + s;
			if (solid[j] && !seen[j] && tag[j] === own) (seen[j] = 1), cells.push(j);
		}
		groups.push({ cells, tag: own });
	}
	const atoms: Atom[] = [];
	const add = (cells: number[], own: number) => {
		const id = atoms.length;
		for (const i of cells) atomAt[i] = id;
		atoms.push({ id, cells, from: sources[own]?.name ?? '', joint: sources[own]?.joint ?? -1, twin: -1 });
	};
	for (const { cells, tag } of groups) {
		if (cells.length < least) continue;
		const lumps = options.split && (sources[tag]?.joint ?? -1) < 0 ? branch(volume, cells, least, 0) : [cells];
		for (const lump of lumps) add(lump, tag);
	}
	if (!atoms.length) for (const { cells, tag } of groups.sort((a, b) => b.cells.length - a.cells.length).slice(0, 1)) add(cells, tag);
	if (options.symmetric && atoms.every(({ joint }) => joint < 0)) {
		const even = evenOut(volume, atoms);
		atoms.length = 0;
		atomAt.fill(-1);
		for (const { cells, from } of even) {
			for (const i of cells) atomAt[i] = atoms.length;
			atoms.push({ id: atoms.length, cells, from, joint: -1, twin: -1 });
		}
	}
	// Crumbs go to their neighbours.
	spread(volume, (i) => atomAt[i] < 0, atomAt);
	for (const atom of atoms) atom.cells = [];
	const lost: number[] = [];
	for (let i = 0; i < solid.length; i++) if (solid[i]) (atomAt[i] >= 0 ? atoms[atomAt[i]].cells : lost).push(i);
	// Crumbs that touch nothing belong to whatever is nearest: the tip of a claw, a link of a chain.
	if (lost.length) for (const [i, id] of nearest(volume, atomAt, lost)) {
		atomAt[i] = id;
		atoms[id].cells.push(i);
	}
	return { atoms, atomAt };
}

/** What is the same left and right is cut the same left and right. What only one side has, a sword in a hand, stays as it is. */
function evenOut(volume: Volume, atoms: Atom[]): { cells: number[]; from: string }[] {
	const { solid, n } = volume, half = n[0] / 2, owner = new Int16Array(solid.length).fill(-1), from: string[] = [], alone: Atom[] = [];
	for (const atom of atoms) {
		const { cells } = atom, left = cells.filter((i) => i % n[0] < half).length, right = cells.length - left;
		if (cells.filter((i) => solid[across(volume, i)]).length < 0.6 * cells.length) alone.push(atom);
		// Mostly on the right: its cells take after the left.
		else if (left >= 0.25 * right) {
			const own = from.push(atom.from) - 1, other = right < 0.25 * left ? from.push(atom.from) - 1 : own;
			for (const i of cells) {
				if (i % n[0] >= half) continue;
				owner[i] = own;
				if (solid[across(volume, i)]) owner[across(volume, i)] = other;
			}
		}
	}
	for (const atom of alone) {
		const own = from.push(atom.from) - 1;
		for (const i of atom.cells) owner[i] = own;
	}
	const out = from.map((name) => ({ cells: [] as number[], from: name }));
	for (let i = 0; i < owner.length; i++) if (owner[i] >= 0) out[owner[i]].cells.push(i);
	return out.filter(({ cells }) => cells.length);
}

/** For every lost cell the atom that is the fewest steps away through the air. Cells that hang together stay together. */
function nearest(volume: Volume, atomAt: Int16Array, lost: number[]): [number, number][] {
	const { n } = volume, total = atomAt.length, reach = atomAt.slice(), steps = [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]];
	const piece = new Map<number, number>(), pieces: number[][] = [], open = new Set(lost);
	for (const start of lost) {
		if (piece.has(start)) continue;
		const cells = [start];
		piece.set(start, pieces.length);
		for (let k = 0; k < cells.length; k++) for (const s of steps) if (open.has(cells[k] + s) && !piece.has(cells[k] + s)) piece.set(cells[k] + s, pieces.length), cells.push(cells[k] + s);
		pieces.push(cells);
	}
	const found = new Map<number, number>();
	let front: number[] = [];
	for (let i = 0; i < total; i++) if (reach[i] >= 0) front.push(i);
	while (front.length && found.size < pieces.length) {
		const next: number[] = [];
		for (const i of front) for (const s of steps) {
			const j = i + s;
			if (j < 0 || j >= total || reach[j] >= 0) continue;
			reach[j] = reach[i];
			next.push(j);
			const own = piece.get(j);
			if (own !== undefined && !found.has(own)) found.set(own, reach[i]);
		}
		front = next;
	}
	return pieces.flatMap((cells, k) => cells.map((i): [number, number] => [i, found.get(k) ?? 0]));
}

/** Fills cells without a value from their neighbours, step by step. What most neighbours have wins. */
function spread(volume: Volume, empty: (i: number) => boolean, value: Int16Array): void {
	const { solid, n } = volume, steps = [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]];
	// 1: no value yet, 2: already waiting in the row.
	const blank = new Uint8Array(solid.length), open: number[] = [];
	for (let i = 0; i < solid.length; i++) if (solid[i] && empty(i)) (blank[i] = 1), open.push(i);
	let front = open.filter((i) => steps.some((s) => solid[i + s] && !blank[i + s]));
	for (const i of front) blank[i] = 2;
	while (front.length) {
		const found = front.map((i) => {
			let best = 0, most = 0;
			for (const s of steps) {
				if (!solid[i + s] || blank[i + s]) continue;
				let count = 0;
				for (const t of steps) if (solid[i + t] && !blank[i + t] && value[i + t] === value[i + s]) count++;
				if (count > most) (most = count), (best = value[i + s]);
			}
			return best;
		});
		front.forEach((i, k) => ((blank[i] = 0), (value[i] = found[k])));
		const next: number[] = [];
		for (const i of front) for (const s of steps) if (blank[i + s] === 1) (blank[i + s] = 2), next.push(i + s);
		front = next;
	}
}

/**
 * Opens a lump with cubes that get smaller and smaller. What a cube of that size cannot reach grows out of it: a leg, a
 * horn, a handle. Each such piece is looked at again by itself.
 */
function branch(volume: Volume, cells: number[], least: number, level: number): number[][] {
	if (level > 5 || cells.length < 2 * least) return [cells];
	const { grid, own, back } = local(volume, cells);
	const depth = depthOf(grid, own);
	let most = 0;
	for (const v of depth) most = Math.max(most, v);
	if (most < 2) return [cells];
	const steps = [1, -1, grid.n[0], -grid.n[0], grid.n[0] * grid.n[1], -grid.n[0] * grid.n[1]];
	// A round flank left over beside the cubes is no part, but it would tie the legs together.
	const rind = Math.max(1, Math.round(grid.res * 0.75));
	let before = 0;
	for (const share of [0.85, 0.7, 0.55, 0.42, 0.3]) {
		const r = Math.max(2, Math.round(most * share));
		if (r === before || r > most) continue;
		before = r;
		// Everything within r-1 steps of a cell that is r deep.
		const far = new Uint8Array(own.length);
		for (let i = 0; i < own.length; i++) far[i] = depth[i] >= r ? 0 : 1;
		const away = depthOf(grid, far, 65534), core = new Uint8Array(own.length);
		for (let i = 0; i < own.length; i++) core[i] = own[i] && away[i] <= r - 1 + rind ? 1 : 0;
		const id = new Int32Array(own.length).fill(-1), lumps: { cells: number[]; core: boolean; length: number }[] = [];
		for (let start = 0; start < own.length; start++) {
			if (!own[start] || id[start] >= 0) continue;
			const list = [start], kind = core[start];
			id[start] = lumps.length;
			let long = 0;
			for (let k = 0; k < list.length; k++) {
				long = Math.max(long, away[list[k]] - r + 1);
				for (const s of steps) if (own[list[k] + s] && id[list[k] + s] < 0 && core[list[k] + s] === kind) (id[list[k] + s] = lumps.length), list.push(list[k] + s);
			}
			lumps.push({ cells: list, core: kind === 1, length: long });
		}
		const real = (lump: (typeof lumps)[number]) => lump.cells.length >= least && (lump.core || (lump.length >= 1.5 * grid.res + rind && lump.length >= 0.45 * r + rind));
		const kept = lumps.filter(real);
		if (kept.length < 2) continue;
		const value = new Int16Array(own.length).fill(-1);
		kept.forEach(({ cells }, k) => cells.forEach((i) => (value[i] = k)));
		const all = { ...volume, ...grid, solid: own } as Volume;
		spread(all, (i) => value[i] < 0, value);
		const out: number[][] = kept.map(() => []);
		for (let i = 0; i < own.length; i++) if (own[i]) out[Math.max(0, value[i])].push(back(i));
		return out.flatMap((part) => branch(volume, part, least, level + 1));
	}
	return [cells];
}
/** The same cells in a small grid of their own, with air around. */
export function local(volume: Volume, cells: ArrayLike<number>): { grid: { n: Vec3; lo: Vec3; res: number }; own: Uint8Array; back: (i: number) => number; at: (i: number) => number } {
	const [nx, ny] = volume.n, lo = [Infinity, Infinity, Infinity], hi = [0, 0, 0];
	const split = (i: number) => [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))];
	for (let k = 0; k < cells.length; k++) split(cells[k]).forEach((v, a) => ((lo[a] = Math.min(lo[a], v)), (hi[a] = Math.max(hi[a], v))));
	const n = hi.map((v, a) => v - lo[a] + 3) as Vec3, own = new Uint8Array(n[0] * n[1] * n[2]);
	const at = (i: number) => {
		const p = split(i);
		return ((p[2] - lo[2] + 1) * n[1] + p[1] - lo[1] + 1) * n[0] + p[0] - lo[0] + 1;
	};
	for (let k = 0; k < cells.length; k++) own[at(cells[k])] = 1;
	const back = (i: number) => ((Math.floor(i / (n[0] * n[1])) + lo[2] - 1) * ny + (Math.floor(i / n[0]) % n[1]) + lo[1] - 1) * nx + (i % n[0]) + lo[0] - 1;
	return { grid: { n, lo: volume.lo.map((v, a) => v + (lo[a] - 1) / volume.res) as Vec3, res: volume.res }, own, back, at };
}

/** Cell on the other side of the middle. */
export const across = (volume: Volume, i: number) => i - (i % volume.n[0]) + volume.n[0] - 1 - (i % volume.n[0]);

/** Share of the volume that has its mirror image, if the middle is moved by `shift` cells. */
export function likeness(volume: Volume, shift = 0): number {
	const { solid, n } = volume;
	let same = 0;
	for (let i = 0; i < solid.length; i++) {
		if (!solid[i]) continue;
		const x = n[0] - 1 - (i % n[0]) + shift;
		if (x >= 0 && x < n[0] && solid[i - (i % n[0]) + x]) same++;
	}
	return volume.count ? same / volume.count : 0;
}
export function findTwins(volume: Volume, atoms: Atom[], atomAt: Int16Array): void {
	for (const atom of atoms) {
		const hits = new Map<number, number>();
		for (const i of atom.cells) {
			const other = atomAt[across(volume, i)];
			if (other >= 0) hits.set(other, (hits.get(other) ?? 0) + 1);
		}
		const [best] = [...hits].sort((a, b) => b[1] - a[1]);
		if (!best) continue;
		const size = Math.max(atom.cells.length, atoms[best[0]].cells.length);
		if (best[1] > 0.55 * size) atom.twin = best[0];
	}
	for (const atom of atoms) if (atom.twin >= 0 && atoms[atom.twin].twin !== atom.id) atom.twin = -1;
}
