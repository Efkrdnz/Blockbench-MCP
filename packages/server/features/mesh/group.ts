import { rotation as rotate, type Vec3 } from '@bbmcp/contract';
import type { Atom } from './atoms.ts';
import { both } from './fit.ts';
import { isSheet, pointOf, seat, shapeOf, type Seat, type Shape, type Turning } from './frame.ts';
import type { Volume } from './volume.ts';
import type { SourceMesh } from './source.ts';

/** Atoms that become one bone. */
export interface Group {
	atoms: number[];
	/** Index of the group it hangs on, -1 for the first. */
	parent: number;
	/** Group on the other side, -1 when none, itself when it lies in the middle. */
	twin: number;
	shape: Shape;
}

export interface Grouping {
	most: number;
	/** Share of the smaller one that may get lost when two are joined. */
	tolerance: number;
	/** What is smaller than this (px cubed) never stands alone. */
	least: number;
	symmetric: boolean;
	turning: Turning;
}

/** Which atoms touch, and how much. */
export function contacts(volume: Volume, atomAt: Int16Array, count: number): Map<number, number>[] {
	const { n, res } = volume, out = Array.from({ length: count }, () => new Map<number, number>());
	for (let i = 0; i < atomAt.length; i++) {
		const a = atomAt[i];
		if (a < 0) continue;
		for (const s of [n[0] + 1, n[0] - 1, n[0] * n[1] + 1, n[0] * n[1] - 1, n[0] * (n[1] + 1), n[0] * (n[1] - 1)]) {
			const b = atomAt[i + s];
			if (b < 0 || b === undefined || b === a || out[a].has(b)) continue;
			out[a].set(b, 0.01);
			out[b].set(a, 0.01);
		}
		for (const s of [1, n[0], n[0] * n[1]]) {
			// A hair of air between two pieces, less than half a pixel or a pixel, is still a contact, only a weak one.
			let b = atomAt[i + s], weight = 1 / res ** 2;
			if (b < 0) (b = atomAt[i + 2 * s]), (weight *= 0.25);
			if (b === undefined || b < 0 || b === a) continue;
			out[a].set(b, (out[a].get(b) ?? 0) + weight);
			out[b].set(a, (out[b].get(a) ?? 0) + weight);
		}
	}
	return out;
}

/**
 * Joins atoms as long as one box does the work of two, and further until no more than `most` are left. With a skeleton
 * only a joint and the one it hangs on may be joined. Both sides are joined alike.
 */
export function groupAtoms(volume: Volume, atoms: Atom[], touching: Map<number, number>[], mesh: SourceMesh, options: Grouping): number[][] {
	const member = new Uint8Array(volume.solid.length), known = new Map<string, { error: number; seat: Seat }>();
	const list = (ids: number[]) => ids.flatMap((id) => atoms[id].cells);
	/** What one box gets wrong, px cubed. */
	const wrong = (ids: number[]) => {
		const key = ids.slice().sort((a, b) => a - b).join();
		let found = known.get(key);
		if (!found) {
			const cells = list(ids), shape = shapeOf(volume, cells), middle = options.symmetric && inMiddle(ids) ? middleOf(volume) : null;
			for (const i of cells) member[i] = 1;
			const best = seat(volume, member, cells, shape, options.turning, { middle, quick: true });
			for (const i of cells) member[i] = 0;
			// The field is large and not needed any more.
			known.set(key, (found = { error: shape.volume - Math.max(0, best.score), seat: { ...best, field: undefined as never } }));
		}
		return found;
	};
	const thin = new Map<string, Vec3 | null>(), slim = new Map<string, boolean>();
	/** Which way it faces, if it is one. */
	const sheetOf = (ids: number[]) => {
		const key = ids.join();
		if (!thin.has(key)) {
			const shape = shapeOf(volume, list(ids));
			thin.set(key, isSheet(shape) ? shape.axes[2] : null);
		}
		return thin.get(key)!;
	};
	/** A limb, not a bulge. */
	const longOf = (ids: number[]) => {
		const key = ids.join();
		if (!slim.has(key)) {
			const { extent } = shapeOf(volume, list(ids));
			slim.set(key, extent[0] > 1.6 * extent[1]);
		}
		return slim.get(key)!;
	};
	const inMiddle = (ids: number[]) => ids.every((id) => atoms[id].twin >= 0 && ids.includes(atoms[id].twin));
	const above = (joint: number): number[] => {
		const out: number[] = [];
		for (let j = joint; j >= 0; j = mesh.joints[j].parent) out.push(j);
		return out;
	};
	let groups = atoms.map((atom) => [atom.id]);
	const groupWith = (id: number) => groups.findIndex((group) => group.includes(id));
	const candidates = (): [number, number][] => {
		const out = new Set<string>();
		groups.forEach((group, a) => {
			for (const id of group) {
				const { joint } = atoms[id];
				if (joint >= 0) {
					// The nearest joint above that holds anything.
					const up = above(joint).slice(1).find((j) => atoms.some((other) => other.joint === j && !group.includes(other.id)));
					const same = atoms.filter((other) => (other.joint === joint || other.joint === up) && !group.includes(other.id));
					for (const other of same) out.add([a, groupWith(other.id)].sort((p, q) => p - q).join());
				}
				for (const other of touching[id].keys()) if ((joint < 0 || atoms[other].joint < 0) && !group.includes(other)) out.add([a, groupWith(other)].sort((p, q) => p - q).join());
			}
		});
		return [...out].map((key) => key.split(',').map(Number) as [number, number]).filter(([a, b]) => a !== b);
	};
	const twinOf = (group: number[]) => {
		const wanted = group.map((id) => atoms[id].twin);
		return wanted.some((id) => id < 0) ? -1 : groups.findIndex((other) => other.length === wanted.length && wanted.every((id) => other.includes(id)));
	};
	for (;;) {
		let best: [number, number] | null = null, least = Infinity, cheapest: [number, number] | null = null, cheap = Infinity;
		for (const [a, b] of candidates()) {
			const [large, small] = volumeOf(groups[a]) >= volumeOf(groups[b]) ? [groups[a], groups[b]] : [groups[b], groups[a]];
			// These move by themselves in every animation, however well one box would hold both.
			const [ka, kb] = [large, small].map((ids) => familyOf(ids, atoms));
			if (ka !== kb && volumeOf(small) >= options.least) continue;
			// A leg is small beside the body, but lost when it disappears in it: what counts is how much of the smaller one still shows.
			// What lies in the middle must not tie a left and a right horn together, and a pair of thighs is seldom belly.
			const across = options.symmetric && inMiddle(groups[a]) !== inMiddle(groups[b]) && inMiddle(small) ? 50 : options.symmetric && inMiddle(large) && !inMiddle(small) && volumeOf(small) >= 2 * options.least ? (longOf(small) ? 0.65 : 0.35) : 0;
			const kin = atoms[small[0]].joint < 0 && atoms[small[0]].from && large.some((id) => atoms[id].from === atoms[small[0]].from) ? (volumeOf(small) < 0.05 * volumeOf(large) ? 0.7 : 0.3) : 0;
			// Another object in the file, or another material: somebody already thought of it as a thing of its own.
			const own = !kin && atoms[small[0]].joint < 0 && atoms[small[0]].from && volumeOf(small) >= options.least ? 0.2 : 0;
			// Sails that lie alike are one sail with ribs. A sail and what it hangs on are two things, however small the sail.
			const [p, q] = [sheetOf(large), sheetOf(small)], pair = options.symmetric && twinOf(groups[a]) === b && volumeOf(small) >= options.least ? 0.6 : 0;
			const sail = p && q ? (Math.abs(p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) > 0.75 ? -0.8 : 0) : (p || q) && volumeOf(small) >= options.least ? 0.6 : 0, plus = across + own + sail + pair - kin;
			// Fitting costs time, and nothing it finds could make up for that.
			if (plus > options.tolerance && groups.length <= options.most) continue;
			const together = wrong([...large, ...small]), cost = together.error - wrong(large).error - wrong(small).error;
			const value = plus + (volumeOf(small) < options.least ? -100 : 0) + outside(volume, list(small), together.seat) + Math.max(0, cost) / (volumeOf(large) + volumeOf(small));
			if (value < least) (least = value), (best = [a, b]);
			const forced = cost + Math.max(0, plus) * Math.min(60, volumeOf(small)) * 4;
			if (forced < cheap) (cheap = forced), (cheapest = [a, b]);
		}
		if (least > options.tolerance) best = groups.length > options.most ? cheapest : null;
		if (!best) break;
		const [a, b] = best.map((i) => groups[i]), ta = options.symmetric ? twinOf(a) : -1, tb = options.symmetric ? twinOf(b) : -1;
		const [ga, gb] = [ta >= 0 ? groups[ta] : null, tb >= 0 ? groups[tb] : null];
		const join = (...sets: number[][]) => {
			const merged = [...new Set(sets.flat())];
			groups = [...groups.filter((group) => !group.some((id) => merged.includes(id))), merged];
		};
		if (ga && gb && (ga !== a || gb !== b)) {
			// A leg and the body: both legs. A thigh and a shin: the other thigh with the other shin.
			if (ga === a || gb === b) join(a, b, ga, gb);
			else (join(a, b), join(ga, gb));
		} else join(a, b);
	}
	function volumeOf(ids: number[]) {
		return ids.reduce((sum, id) => sum + atoms[id].cells.length, 0) / volume.res ** 3;
	}
	return groups;
}
function familyOf(ids: number[], atoms: Atom[]): string {
	const biggest = ids.map((id) => atoms[id]).sort((a, b) => b.cells.length - a.cells.length)[0];
	if (biggest.joint < 0) return '';
	return /head|neck|skull|jaw|ear(?!m)|face|snout|horn|hair/i.test(biggest.from) ? 'head' : (/tail|wing/i.exec(biggest.from)?.[0].toLowerCase() ?? '');
}
/** Share of the cells that the box of a seat leaves out. */
function outside(volume: Volume, cells: number[], { frame, box }: Seat): number {
	if (!box) return 1;
	const m = rotate(frame.rotation), { pivot } = frame;
	const boxes = both(box, middleOf(volume));
	let out = 0;
	for (const i of cells) {
		const p = pointOf(volume, i).map((v, a) => v - pivot[a]);
		const q = [0, 1, 2].map((a) => m[a] * p[0] + m[a + 4] * p[1] + m[a + 8] * p[2] + pivot[a]);
		if (!boxes.some(({ from, size }) => q.every((v, a) => v > from[a] && v < from[a] + size[a]))) out++;
	}
	return out / (cells.length || 1);
}
export const middleOf = (volume: Volume) => volume.lo[0] + volume.n[0] / volume.res / 2;

/** Which group hangs on which: the skeleton knows, otherwise the largest one is the trunk and the rest follows by contact. */
export function treeOf(volume: Volume, atoms: Atom[], touching: Map<number, number>[], mesh: SourceMesh, sets: number[][]): Group[] {
	const at = new Map(sets.flatMap((set, i) => set.map((id) => [id, i] as const)));
	const groups: Group[] = sets.map((set) => {
		const twins = set.map((id) => atoms[id].twin);
		const twin = twins.some((id) => id < 0) ? -1 : at.get(twins[0])!;
		return { atoms: set, parent: -1, twin: twin >= 0 && sets[twin].length === set.length && twins.every((id) => sets[twin].includes(id)) ? twin : -1, shape: shapeOf(volume, set.flatMap((id) => atoms[id].cells)) };
	});
	const root = groups.reduce((best, { shape }, i) => (shape.volume * (groups[i].twin === i ? 1.5 : 1) > groups[best].shape.volume * (groups[best].twin === best ? 1.5 : 1) ? i : best), 0);
	const weight = sets.map(() => new Map<number, number>());
	touching.forEach((map, a) => map.forEach((area, b) => {
		const [p, q] = [at.get(a)!, at.get(b)!];
		if (p !== q) weight[p].set(q, (weight[p].get(q) ?? 0) + area);
	}));
	const done = new Set<number>();
	const jointed = (i: number) => sets[i].map((id) => atoms[id].joint).filter((joint) => joint >= 0);
	if (mesh.skin) {
		const holder = (joint: number, not: number): number => {
			for (let j = joint; j >= 0; j = mesh.joints[j].parent) {
				const hit = sets.findIndex((set, i) => i !== not && set.some((id) => atoms[id].joint === j));
				if (hit >= 0) return hit;
			}
			return -1;
		};
		const depth = (j: number): number => (j < 0 ? 0 : 1 + depth(mesh.joints[j].parent));
		sets.forEach((_set, i) => {
			const [top] = jointed(i).sort((a, b) => depth(a) - depth(b));
			if (top === undefined) return;
			groups[i].parent = holder(mesh.joints[top].parent, i);
			done.add(i);
		});
		// Several tops: they hang on the trunk.
		const tops = [...done].filter((i) => groups[i].parent < 0);
		const trunk = tops.sort((a, b) => groups[b].shape.volume - groups[a].shape.volume)[0];
		for (const i of tops) if (i !== trunk) groups[i].parent = trunk;
	} else done.add(root);
	if (!done.size) done.add(root);
	while (done.size < groups.length) {
		let best: [number, number] | null = null, most = -1;
		for (let i = 0; i < groups.length; i++) {
			if (done.has(i)) continue;
			for (const j of done) {
				const area = weight[i].get(j) ?? 0, value = area > 0 ? area : -gapBetween(groups[i].shape, groups[j].shape) - 1;
				if (!best || value > most) (best = [i, j]), (most = value);
			}
		}
		groups[best![0]].parent = best![1];
		done.add(best![0]);
	}
	return groups;
}
const gapBetween = (a: Shape, b: Shape) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k])));

/** File names made readable: "b_LeftForeArm_010" is left_fore_arm. '' when it says nothing. */
export function cleanName(raw: string): string {
	let name = raw.replace(/^.*[:|]/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
	name = name.replace(/^(mixamorig|bip\d*|b|bn|def|org|jnt|bone|sk|sm|mesh|geo)_+(?=[a-z])/, '').replace(/_(jnt|joint|bone|geo|mesh|low|high|lod\d|mat|material)(?=_|$)/g, '');
	const side = /(^|_)(l|left)(_|$)/.test(name) ? 'left' : /(^|_)(r|right)(_|$)/.test(name) ? 'right' : '';
	if (side) name = `${side}_${name.replace(/(^|_)(l|left|r|right)(?=_|$)/, '')}`.replace(/_+/g, '_').replace(/_$/, '');
	name = name.replace(/_0\d+$/, '').replace(/_(\d)$/, '$1');
	return /^(left_|right_)?(bone|node|object|mesh|joint|cube|sphere|cylinder|plane|group|polysurface|default|root|scene|material|lambert|untitled|model|armature|geometry|part|mat|tex\w*)?_?\d*$/.test(name) ? '' : name.slice(0, 32);
}
/** Names for groups, unique, with left_ and right_ where they belong. */
export function nameGroups(groups: Group[], atoms: Atom[], middle: number, depthOf: (joint: number) => number = () => 0): string[] {
	const taken = new Set<string>(), out: string[] = [];
	const order = groups.map((_, i) => i).sort((a, b) => groups[b].shape.volume - groups[a].shape.volume);
	const unique = (name: string) => {
		let next = name;
		for (let k = 2; taken.has(next); k++) next = `${name}${k}`;
		taken.add(next);
		return next;
	};
	let count = 0;
	for (const i of order) {
		if (out[i]) continue;
		const { shape, twin } = groups[i], x = shape.mean[0] - middle, side = twin === i || Math.abs(x) < 0.6 ? '' : x < 0 ? 'left' : 'right';
		// With a skeleton the first joint gives the name. Which one is largest changes with the size it is opened at.
		const large = Math.max(...groups[i].atoms.map((id) => atoms[id].cells.length)), biggest = groups[i].atoms.filter((id) => atoms[id].joint >= 0 ? atoms[id].cells.length > 0.12 * large : true).sort((a, b) => (atoms[a].joint >= 0 && atoms[b].joint >= 0 ? depthOf(atoms[a].joint) - depthOf(atoms[b].joint) : 0) || atoms[b].cells.length - atoms[a].cells.length)[0];
		// The file's idea of left may be the viewer's. The place decides.
		let bare = cleanName(atoms[biggest].from).replace(/^(left|right)_/, '') || `part${++count}`;
		if (groups[i].parent < 0 && atoms[biggest].joint >= 0 && /^(hips?|pelvis|spine|root|torso|chest|body)\d*$/.test(bare)) bare = 'body';
		// A neck that holds the head is the head, whatever comes first.
		if (groups[i].atoms.some((id) => atoms[id].joint >= 0 && atoms[id].cells.length > 0.25 * large && /^head/.test(cleanName(atoms[id].from)))) bare = 'head';
		if (atoms[biggest].joint >= 0) bare = bare.replace(/_?0?1$/, '');
		if (twin >= 0 && twin !== i && side) {
			let name = bare;
			for (let k = 2; taken.has(`left_${name}`) || taken.has(`right_${name}`); k++) name = `${bare}${k}`;
			out[i] = unique(`${side}_${name}`);
			out[twin] = unique(`${side === 'left' ? 'right' : 'left'}_${name}`);
		} else out[i] = unique(side && /_?(leg|arm|hand|foot|ear|eye|wing|horn|paw)/.test(bare) ? `${side}_${bare}` : bare);
	}
	return out;
}
