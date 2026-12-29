import { toPicture } from './grid.ts';
import { arm } from './arm.ts';
import { fitting, type Box } from './fit.ts';
import { horn } from './horn.ts';
import { boards, ring, roundOf, upright, type Round } from './round.ts';
import { holds } from './picture.ts';
import type { Body, Side } from './relief.ts';
import type { PartInput, Role } from './schema.ts';
import { areaOf, cellsIn, cover, distance, faceted, fill, loopsOf, runsOf, plugs, type Point, type Raster, type Slab } from './smooth.ts';
import type { Reading } from './state.ts';

/** Cells per model pixel. A quarter of a pixel is less than anybody sees on an edge. */
const S = 4, RIM = 2;
/** How far around its area a part takes what no other part claims, pixels. */
export const REACH = 3;
/** Smallest difference between two faces that lie over each other. */
const APART = 0.1;

export interface SmoothPart {
	item: PartInput & { role: Role };
	body: Body;
	/** Pixels that rows have filled or emptied. */
	edited?: ReadonlyMap<number, boolean>;
}
export interface DeepSlab extends Slab {
	depth: number;
}
export interface Smooth {
	/** Boxes per part, in the order of the parts. */
	slabs: DeepSlab[][];
	/** Where each part grows out of its largest neighbour, or its middle. */
	roots: Point[];
	lines: string[];
}
export interface SmoothOptions {
	/** Boxes for the whole thing. */
	budget: number;
	/** What a box has to add at least, pixels. */
	least: number;
	/** How far a straight run may leave the drawn outline. */
	tolerance: number;
	/** Thicknesses of a broad part. */
	layers: number;
	step?: number;
	slack?: number;
}

/** Every part of a smooth picture as slanted boxes with a thickness. */
export function slabsOf(reading: Reading, parts: readonly SmoothPart[], options: SmoothOptions): Smooth {
	const { frame, cut, material, materials, on } = reading, like = { w: (frame.w + 2 * RIM) * S, h: (frame.h + 2 * RIM) * S, s: S, x0: -RIM, y0: -RIM }, size = like.w * like.h, lines: string[] = [];
	const at = (k: number): Point => [like.x0 + ((k % like.w) + 0.5) / S, like.y0 + (Math.floor(k / like.w) + 0.5) / S];
	const pixel = ([x, y]: Point) => (x < 0 || y < 0 || x >= frame.w || y >= frame.h ? -1 : Math.floor(y) * frame.w + Math.floor(x));
	const raw = new Uint8Array(size);
	for (let k = 0; k < size; k++) {
		const [px, py] = toPicture(frame, at(k)).map(Math.floor);
		if (px >= 0 && py >= 0 && px < cut.source.w && py < cut.source.h && cut.solid[py * cut.source.w + px]) raw[k] = 1;
	}
	const solid = shaved({ ...like, v: raw });
	const names = materials.map(({ name }) => name);
	const claims = ({ item }: SmoothPart, k: number, p: Point) => {
		if (item.area !== 'rest' && !polygons(item).some((polygon) => holds(polygon, p[0], p[1]))) return false;
		if (!item.only) return true;
		const at_ = pixel(p), near = at_ < 0 ? [] : [at_, at_ - 1, at_ + 1, at_ - frame.w, at_ + frame.w].filter((n) => on[n]);
		return near.length > 0 && item.only.includes(names[material[on[at_] ? at_ : near[0]]]);
	};
	// Who has which cell. Later parts take from earlier ones; what lies on top takes nothing away.
	const owner = new Int16Array(size).fill(-1), tops = parts.map(() => null as Uint8Array | null);
	parts.forEach((part, n) => {
		const top = part.item.over ? (tops[n] = new Uint8Array(size)) : null;
		for (let k = 0; k < size; k++) {
			if (!solid.v[k] || (part.item.area === 'rest' && owner[k] >= 0)) continue;
			if (!claims(part, k, at(k))) continue;
			if (top) top[k] = 1;
			else owner[k] = n;
		}
	});
	const rest = parts.findIndex(({ item }) => item.area === 'rest' && !item.over);
	if (rest >= 0) for (let k = 0; k < size; k++) if (solid.v[k] && owner[k] < 0 && claims(parts[rest], k, at(k))) owner[k] = rest;
	spread(owner, solid, parts);
	parts.forEach(({ edited }, n) => edited?.forEach((filled, cell) => {
		const [x, y] = [cell % frame.w, Math.floor(cell / frame.w)];
		for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) {
			const k = ((y + RIM) * S + i) * like.w + (x + RIM) * S + j, top = tops[n];
			if (top) top[k] = Number(filled);
			else if (filled) owner[k] = n;
			else if (owner[k] === n) owner[k] = -1;
		}
	}));
	islands(owner, like, parts, lines);
	const filled = Uint8Array.from(owner, (n) => Number(n >= 0)), outside = distance(like, (k) => !filled[k]);

	const mean = (list: number[]): Point => { const all = list.map(at); return [0, 1].map((i) => all.reduce((sum, p) => sum + p[i], 0) / Math.max(1, all.length)) as Point; };
	const roots = parts.map((_, n): Point => {
		const own = [...owner.keys()].filter((k) => (tops[n] ? tops[n]![k] : owner[k] === n));
		const touch = new Map<number, number[]>();
		if (!tops[n]) for (const k of own) for (const next of [k - 1, k + 1, k - like.w, k + like.w]) if (owner[next] >= 0 && owner[next] !== n) touch.set(owner[next], [...(touch.get(owner[next]) ?? []), k]);
		const [most] = [...touch].sort((a, b) => b[1].length - a[1].length);
		return own.length ? mean(most ? most[1] : own) : [0, 0];
	});

	/** How far a thicker part around a disc hides its corners, or 0. */
	const framed = (n: number, { at: [x, y], r }: Round) => {
		let [reach, edge] = [Infinity, 0];
		for (let a = 0; a < 48; a++) {
			const [c, s] = [Math.cos((a * Math.PI) / 24), Math.sin((a * Math.PI) / 24)];
			let d = r;
			for (; d < r + 12; d += 0.25) {
				const v = owner[Math.floor((y + d * s - like.y0) * S) * like.w + Math.floor((x + d * c - like.x0) * S)] ?? -1;
				if (v !== n && (v < 0 || parts[v].body.depth <= parts[n].body.depth)) break;
				if (v === n) edge = Math.max(edge, d);
			}
			reach = Math.min(reach, d);
		}
		return reach > r + 1 ? { reach: reach - 0.5, edge: Math.min(edge, r + 1) } : undefined;
	};
	interface Layer { part: number; level: number; depth: number; list: Slab[]; whole?: boolean; again?: (open: (k: number) => boolean) => Slab[]; tidy?: (list: Slab[]) => Slab[] }
	const middle = mirrorOf(filled, like), layers: Layer[] = [], arms: { own: Uint8Array; list: Slab[] }[] = [], thickness: Float32Array[] = parts.map(() => new Float32Array(0)), rounds: (Round | undefined)[] = [];
	parts.forEach(({ item, body }, n) => {
		const swell = item.swell ?? 1, root = roots[n];
		let own: Uint8Array = tops[n]?.slice() ?? Uint8Array.from(owner, (v) => Number(v === n));
		if (swell > 1) {
			const small = own;
			own = Uint8Array.from({ length: size }, (_, k) => {
				const [x, y] = at(k), [i, j] = [Math.floor((root[0] + (x - root[0]) / swell - like.x0) * S), Math.floor((root[1] + (y - root[1]) / swell - like.y0) * S)];
				return Number(i >= 0 && j >= 0 && i < like.w && j < like.h && small[j * like.w + i] > 0 && (owner[k] < 0 || owner[k] === n));
			});
		}
		if (!own.some(Boolean) || !body.depth) return;
		const inner = distance(like, (k) => !own[k]), free = tops[n] || swell > 1 ? inner : Float32Array.from(inner, (d, k) => (own[k] ? outside[k] : d));
		thickness[n] = inner;
		const half = own.reduce((most, v, k) => (v && inner[k] > most ? inner[k] : most), 0);
		// What is thicker hides what reaches under it, so no slit opens where two parts meet.
		const alone = mirrorOf(own, like), line = middle !== undefined && evened(own, like, middle, 0.6, filled) ? middle : alone !== undefined && evened(own, like, alone, 0, filled) ? alone : undefined;
		// A board with a boss in front of its middle is a board, not a ring.
		rounds[n] = roundOf(behind(own, like, (k) => owner[k] >= 0 && parts[owner[k]].body.depth > body.depth), like) ?? roundOf(own, like);
		const under = tops[n] ? undefined : Uint8Array.from(owner, (v, k) => Number(v >= 0 && v !== n && !own[k] && (parts[v].body.depth > body.depth || (parts[v].body.depth === body.depth && v > n)))), beside = distance(like, (k) => own[k] > 0);
		if (under) for (let k = 0; k < size; k++) if (beside[k] > 2.5 || outside[k] < 0.7) under[k] = 0;
		const wide = own.reduce((a, b) => a + b, 0) / S / S / Math.max(1, longest(own, like));
		// A cutting part has two edges, and each is one clean line of a few straight runs: a crescent, a scythe, a cleaver. One that is symmetric across, like a pickaxe, is two arms.
		const bow = line !== undefined && bowed(own, like, line), edged = (item.role === 'spike' || item.role === 'blade') && wide >= BROAD && (line === undefined || bow) && !tops[n];
		const facets = (): Slab[] => {
			const twin = middle === undefined || bow ? undefined : arms.find((one) => twins(one.own, own, like, middle));
			if (twin) return twin.list.map((slab) => ({ ...slab, x: 2 * middle! - slab.x, angle: -slab.angle }));
			const part = bow ? Uint8Array.from(own, (on, k) => Number(on && at(k)[0] < line!)) : own, other = distance(like, (k) => (owner[k] >= 0 && owner[k] !== n) || (own[k] > 0 && !part[k])), joined = ([x, y]: Point) => (other[Math.floor((y - like.y0) * S) * like.w + Math.floor((x - like.x0) * S)] ?? 9) < 0.3;
			const end: Point = bow ? [line!, mean([...own.keys()].filter((k) => own[k] && Math.abs(at(k)[0] - line!) < 0.5))[1]] : root;
			const list = arm({ own: { ...like, v: part }, root: end, tolerance: options.tolerance, joined, least: options.least * 0.5, ...(options.step ? { step: options.step } : {}) }), all = bow ? list.flatMap((slab) => [slab, { ...slab, x: 2 * line! - slab.x, angle: -slab.angle }]) : list;
			arms.push({ own, list: all });
			return all;
		};
		if (item.role === 'spike' && line === undefined && !edged) {
			const one = { inner, beside, ...(under ? { under } : {}), others: (k: number) => owner[k] >= 0 && owner[k] !== n, least: options.least * 0.22, ...(options.step ? { step: options.step } : {}) };
			const list = horn({ ...one, own: { ...like, v: own }, root, most: options.budget }), left = own.slice();
			// A hand with several claws: what the first chain leaves over grows out of it as chains of their own.
			for (let round = 0; round < 6; round++) {
				for (const slab of list) for (const k of cellsIn(slab, like, -0.15)) left[k] = 0;
				const prong = largestOf(left, like);
				if (prong.length < 2.2 * S * S) break;
				const v = new Uint8Array(size), near = distance(like, (k) => own[k] > 0 && !left[k]);
				for (const k of prong) (v[k] = 1), (left[k] = 0);
				list.push(...horn({ ...one, own: { ...like, v }, inner: distance(like, (k) => !v[k]), under: Uint8Array.from(own, (on, k) => Number((on && !v[k]) || under?.[k])), root: at(prong.reduce((a, b) => (near[b] < near[a] ? b : a))), most: 4 }));
			}
			layers.push({ part: n, level: 0, depth: body.depth, list, whole: true });
			return;
		}
		const away = body.sides ? toSides(own, free, like, body.sides) : free;
		// A narrow curved blade is one sheet. A thick heart in it would be a few tiles stuck onto the arms.
		const steps = edged && wide < 8 ? [{ inset: 0, depth: body.depth }] : profile(item.role, body, half, options.layers);
		for (const [level, { inset, depth }] of steps.entries()) {
			const next = steps[level + 1]?.inset ?? Infinity;
			const mask = level ? Uint8Array.from(own, (v, k) => Number(v && away[k] > inset)) : own;
			if (level && mask.reduce((a, b) => a + b, 0) < 5 * S * S) break;
			const tolerance = options.tolerance * (item.role === 'grip' || item.role === 'body' ? 1.7 : level ? 2.4 : item.role === 'spike' ? 0.75 : 1.25);
			const loops = loopsOf({ ...like, v: mask }).filter((loop) => Math.abs(areaOf(loop)) > 1).map((loop) => (options.step && !level ? faceted(runsOf(loop, 0.35), options.step) : runsOf(loop, tolerance))).filter((loop) => loop.length > 2);
			if (!loops.length) continue;
			const inside = fill(loops, like), worth = new Float32Array(size);
			for (let k = 0; k < size; k++) {
				if (inside.v[k]) worth[k] = away[k] > next + 0.75 ? 0.15 : level ? 1 : free[k] <= 0.6 || !own[k] ? 3 : 1;
				else if (under?.[k] && (!level || beside[k] < 3)) worth[k] = beside[k] <= 1 ? 0.4 : 0;
			}
			const list = cover({ loops, ...(under ? { under: { ...like, v: under } } : {}), worth: { ...like, v: worth }, ...(line === undefined ? {} : { mirror: line }), upright: item.role === 'spike' ? 0 : level ? 0.6 : 0.3, least: options.least * (level ? 3.5 : item.role === 'spike' ? 0.6 : 1), most: options.budget, ...(options.step ? { step: options.step, slack: options.slack } : {}) });
			// Slits between the boxes, once it is known which boxes there are.
			const again = (open: (k: number) => boolean) => {
				const room = Uint8Array.from(own, (on, k) => Number((on && free[k] > 0.5) || under?.[k])), v = Float32Array.from(own, (on, k) => ((on || (room[k] && beside[k] < 0.5)) && open(k) ? (free[k] > 0.4 ? 4 : 0.1) : 0));
				return v.some((worth) => worth > 1) ? plugs(cover({ loops, under: { ...like, v: room }, worth: { ...like, v }, least: edged ? 0.3 : 0.8, most: 8, ...(line === undefined ? {} : { mirror: line }), ...(options.step ? { step: options.step, slack: options.slack } : {}) }), like, (k) => v[k] > 1) : [];
			};
			if (edged && !level) {
				layers.push({ part: n, level, depth, list: facets(), whole: true, again });
				continue;
			}
			const disc = level ? rounds[n] && { ...rounds[n]!, r: rounds[n]!.r - inset } : rounds[n];
			if (disc && (!level || disc.r > 1)) {
				const frame = level || disc.hole ? undefined : framed(n, disc);
				layers.push({ part: n, level, depth, list: frame ? boards(disc, frame.reach, frame.edge) : ring(disc, level > 0), whole: true, ...(level ? {} : { again }) });
				continue;
			}
			// Then as a hand would: a little out here for a little in there, and what adds nothing goes.
			const tidy = (slabs: Slab[]): Slab[] => {
				const hold = (k: number) => (own[k] ? (free[k] <= 0.6 ? 1.5 : 1) : under?.[k] && beside[k] < 2 ? (beside[k] < 0.8 ? 0.2 : 0.02) : owner[k] >= 0 ? -0.5 : -0.45 - 1.5 * beside[k]), fit = fitting(like, line === undefined ? hold : (k) => (at(k)[0] > line ? 0 : hold(k)));
				const still = slabs.filter(({ x }) => line !== undefined && Math.abs(x - line) < 0.02), side = slabs.filter((slab) => line === undefined || (slab.x < line && !still.includes(slab)));
				const list = fit.thinOut(side.map((slab): Box => ({ ...slab })), ({ w, h }) => options.least * (Math.min(w, h) < 1.2 ? 2 : 1), { thin: 1, fixed: still, ...(options.step ? { step: options.step } : {}) });
				return [...still, ...list.flatMap((box) => (line === undefined ? [box] : [box, { ...box, x: 2 * line - box.x, angle: -box.angle }])).map((box) => ({ ...box, gain: box.w * box.h }))];
			};
			layers.push({ part: n, level, depth, list, ...(level ? {} : { again, tidy }) });
		}
	});

	// The boxes that add most, wherever they are. Every part has one, and every list is taken from its start.
	const all = layers.flatMap(({ list, level, whole }, l) => list.map(({ gain }, i) => ({ l, i, gain: whole || (i === 0 && !level) ? Infinity : gain * (level ? 0.7 : 1) }))).sort((a, b) => b.gain - a.gain), taken = layers.map(() => 0);
	// A ring or a claw is there as a whole or not at all, so these stay even beyond the budget.
	const fixed = all.filter(({ gain }) => gain === Infinity).length, room = Math.max(options.budget, fixed + Math.ceil(options.budget / 4)), left = all.slice(room).filter(({ gain }) => gain < Infinity);
	for (const { l, i } of all.slice(0, room)) taken[l] = Math.max(taken[l], i + 1);
	if (left.length) lines.push(`${left.length} smaller boxes were left out to stay near ${options.budget} cubes, the largest would have filled ${Math.round(left[0].gain * 10) / 10} px. More: limits.cubes in the brief.`);

	const slabs: DeepSlab[][] = parts.map(() => []), covered = new Uint8Array(size);
	const chosen = layers.map(({ list }, l) => list.slice(0, taken[l]));
	layers.forEach(({ tidy }, l) => tidy && (chosen[l] = tidy(chosen[l])));
	// Where a part ends at a thicker one it runs a little into it: no hair of light between a shaft and its socket.
	layers.forEach(({ part, level, whole }, l) => { if (!level && !whole && !tops[part]) for (const slab of chosen[l]) reachInto(slab, (x, y) => { const v = owner[Math.floor((y - like.y0) * S) * like.w + Math.floor((x - like.x0) * S)] ?? -1; return v >= 0 && v !== part && parts[v].body.depth >= parts[part].body.depth; }); });
	parts.forEach((_, n) => loose(chosen.filter((_list, l) => layers[l].part === n), like));
	for (const slab of chosen.flat()) for (const k of cellsIn(slab, like, 0.02)) covered[k] = 1;
	layers.forEach(({ again }, l) => again && chosen[l].push(...again((k) => !covered[k])));
	layers.forEach(({ part, depth }, l) => {
		const { item, body } = parts[part];
		for (const slab of chosen[l]) {
			// A claw is as thin as it is narrow there, and a body as deep as it is wide.
			const wide = 2 * cellsIn(slab, like).reduce((most, k) => Math.max(most, thickness[part][k] ?? 0), 0), local = item.role === 'spike' ? Math.min(depth, Math.max(1, wide * 0.8)) : item.role === 'body' ? Math.min(depth, (depth / body.depth) * Math.max(wide, 1)) : depth;
			const whole = (v: number) => (v - Math.floor(v) < 0.03 && v > 1 ? Math.floor(v) : v);
			slabs[part].push({ ...slab, ...upright(slab.angle, whole(slab.w), whole(slab.h)), depth: Math.round(local * 10) / 10 });
		}
	});
	parts.forEach(({ item }, n) => {
		if (!item.over) return;
		for (const slab of slabs[n]) {
			const cells = new Set(cellsIn(slab, like)), below = slabs.flatMap((list, m) => (parts[m].item.over ? [] : list)).filter((other) => cellsIn(other, like).some((k) => cells.has(k)));
			slab.depth = Math.max(slab.depth * 0.5, Math.max(0, ...below.map(({ depth }) => depth)) + 2 * item.over);
		}
	});
	separate(slabs, like);
	return { slabs, roots, lines };
}

/** From this mean width on a curved part is a blade with two edges, below it a claw. */
const BROAD = 3.2;
const polygons = ({ area }: PartInput) => (area === undefined || area === 'rest' ? [] : typeof area[0][0] === 'number' ? [area] : area) as [number, number][][];

/** How deep a part is, from its rim to its middle: a thin edge and a thick heart, in steps as cubes can show them. */
function profile(role: Role, { depth, edge, bevel, form }: Body, half: number, layers: number): { inset: number; depth: number }[] {
	if (form === 'plate' || depth <= 1 || layers < 2 || half < 1.4) return [{ inset: 0, depth: role === 'blade' && half < 1.4 ? Math.max(edge, depth * 0.6) : depth }];
	if (form === 'sharp') {
		const first = Math.min(Math.max(1, bevel, half * 0.28), half * 0.6), thin = Math.max(edge, depth * 0.36);
		if (layers < 3 || half < 4.5) return [{ inset: 0, depth: thin }, { inset: first, depth }];
		return [{ inset: 0, depth: thin }, { inset: first * 0.8, depth: (thin + depth) / 2 }, { inset: Math.min(first * 2, half * 0.72), depth }];
	}
	if (role === 'spike') return [{ inset: 0, depth }];
	if (form === 'square') return [{ inset: 0, depth }];
	// Round: an octagon. Broad flat things only get a bevelled rim.
	return [{ inset: 0, depth: depth * 0.62 }, { inset: Math.min(half * 0.42, role === 'body' ? 99 : 1.5), depth }];
}

/** Hairs and specks go, tips stay: what an opening takes away comes back where it is short and hangs on the rest. */
function shaved(from: Raster): Raster {
	const { w, h, v } = from, near = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h, reach = 0.5;
	const whole = closed(from), into = distance(from, (k) => !whole[k]), core = Uint8Array.from(whole, (on, k) => Number(on && into[k] > reach)), back = distance(from, (k) => core[k] > 0), open = Uint8Array.from(whole, (on, k) => Number(on && back[k] <= reach + 0.15)), out = open.slice(), seen = new Uint8Array(w * h);
	for (let start = 0; start < v.length; start++) {
		if (!whole[start] || open[start] || seen[start]) continue;
		const list = [start];
		let touch = 0;
		seen[start] = 1;
		for (const k of list) {
			const x = k % w, y = (k - x) / w;
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (near(x + dx, y + dy)) {
				const n = k + dy * w + dx;
				if (open[n]) touch++;
				else if (whole[n] && !seen[n]) (seen[n] = 1), list.push(n);
			}
		}
		const xs = list.map((k) => k % w), ys = list.map((k) => Math.floor(k / w)), long = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / from.s;
		if (touch && long < 3.2) for (const k of list) out[k] = 1;
	}
	return { ...from, v: out };
}
/** Pinholes are filled. */
function closed({ w, h, s, v }: Raster): Uint8Array {
	const out = v.slice(), seen = new Uint8Array(w * h);
	for (let start = 0; start < v.length; start++) {
		if (v[start] || seen[start]) continue;
		const list = [start];
		seen[start] = 1;
		for (const k of list) for (const n of [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && !v[n] && !seen[n]) (seen[n] = 1), list.push(n);
		if (list.length < 1.5 * s * s) for (const k of list) out[k] = 1;
	}
	return out;
}
/** The part and the holes in it that thicker parts fill. */
function behind(own: Uint8Array, { w, h }: Pick<Raster, 'w' | 'h'>, thicker: (k: number) => boolean): Uint8Array {
	const open = new Uint8Array(w * h), list = [0];
	open[0] = 1;
	for (const k of list) for (const n of [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && !own[n] && !open[n]) (open[n] = 1), list.push(n);
	return Uint8Array.from(own, (v, k) => Number(v || (!open[k] && thicker(k))));
}
/** An area is drawn roughly, and what lies between it and the drawn edge belongs to it as well. Cut off there, a claw would get the corners of the area instead of its own. */
function spread(owner: Int16Array, { w, h, s, v }: Raster, parts: readonly SmoothPart[]): void {
	let front = [...owner.keys()].filter((k) => owner[k] >= 0 && !parts[owner[k]].item.only);
	for (let step = 0; step < REACH * s && front.length; step++) {
		const next: number[] = [];
		for (const k of front) for (const n of [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && v[n] && owner[n] < 0) (owner[n] = owner[k]), next.push(n);
		front = next;
	}
}
/** Bits of a part that hang on nothing of it go to the neighbour they touch, or away: specks, and the strips that stay over beside an area that was drawn a little too narrow. */
function islands(owner: Int16Array, { w, h, s }: Pick<Raster, 'w' | 'h' | 's'>, parts: readonly SmoothPart[], lines: string[]): void {
	const seen = new Uint8Array(w * h), lost: string[] = [], found: { n: number; list: number[]; touch: Map<number, number> }[] = [];
	for (let start = 0; start < owner.length; start++) {
		if (owner[start] < 0 || seen[start]) continue;
		const n = owner[start], list = [start], touch = new Map<number, number>();
		seen[start] = 1;
		for (const k of list) for (const next of [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w]) {
			if (next < 0 || next >= w * h || owner[next] < 0) continue;
			if (owner[next] !== n) touch.set(owner[next], (touch.get(owner[next]) ?? 0) + 1);
			else if (!seen[next]) (seen[next] = 1), list.push(next);
		}
		found.push({ n, list, touch });
	}
	for (const { n, list, touch } of found) {
		const beside = Math.max(0, ...touch.values()), strip = list.length < 1.2 * s * beside && found.some((other) => other.n === n && other.list.length > 3 * list.length);
		if (list.length >= 2 * s * s && !strip) continue;
		const [to] = [...touch].sort((a, b) => b[1] - a[1]);
		if (!to && list.length >= 0.5 * s * s) lost.push(`${parts[n].item.name} (${Math.round((list.length / s / s) * 10) / 10} px)`);
		for (const k of list) owner[k] = to ? to[0] : -1;
	}
	if (lost.length) lines.push(`Left out, because it touches nothing: ${lost.join(', ')}.`);
}

/** The upright line a shape is alike on both sides of, if it has one. */
function mirrorOf(own: ArrayLike<number> & { forEach(see: (v: number, k: number) => void): void }, { w, h, s, x0 }: Pick<Raster, 'w' | 'h' | 's' | 'x0'>): number | undefined {
	let [x1, x2, count] = [w, -1, 0];
	own.forEach((v, k) => v && ([x1, x2, count] = [Math.min(x1, k % w), Math.max(x2, k % w), count + 1]));
	if (x2 - x1 < 3 * s) return undefined;
	const twin = (k: number, sum: number) => { const x = sum - (k % w); return x >= 0 && x < w ? k - (k % w) + x : -1; };
	// A thorn on one side moves the middle of the whole, not the line.
	let [most, line] = [0, 0];
	for (let sum = x1 + x2 - 2 * s; sum <= x1 + x2 + 2 * s; sum++) {
		let same = 0;
		own.forEach((v, k) => v && twin(k, sum) >= 0 && own[twin(k, sum)] && same++);
		if (same > most) [most, line] = [same, sum];
	}
	return most / (2 * count - most) < 0.9 ? undefined : x0 + (line + 1) / 2 / s;
}
/** Every end of a box that lies at another part, or just before it, goes on into that one. */
function reachInto(slab: Slab, other: (x: number, y: number) => boolean, by = 0.4): void {
	const a = (slab.angle * Math.PI) / 180, [c, s] = [Math.cos(a), Math.sin(a)];
	for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
		const long = u ? slab.w / 2 : slab.h / 2, wide = u ? slab.h : slab.w;
		if (![-0.4, -0.2, 0, 0.2, 0.4].every((t) => { const [i, j] = u ? [u * (long + by), t * wide] : [t * wide, v * (long + by)]; return other(slab.x + i * c - j * s, slab.y + i * s + j * c); })) continue;
		if (u) slab.w += by;
		else slab.h += by;
		slab.x += ((u * c - v * s) * by) / 2;
		slab.y += ((u * s + v * c) * by) / 2;
	}
}
/** Symmetric across, and much wider than it is high in its middle: two arms that meet there. */
function bowed(own: Uint8Array, { w, s, x0 }: Omit<Raster, 'v'>, line: number): boolean {
	const x = Math.floor((line - x0) * s);
	let [high, far] = [0, 0];
	own.forEach((on, k) => on && ((far = Math.max(far, Math.abs((k % w) - x))), Math.abs((k % w) - x) < 1 && high++));
	return far > 0.75 * high;
}
/** Is one part the other one, mirrored at the upright line? */
function twins(a: Uint8Array, b: Uint8Array, { w, s, x0 }: Raster | Omit<Raster, 'v'>, line: number): boolean {
	let [both, one] = [0, 0];
	b.forEach((on, k) => {
		const i = k % w, j = Math.round((2 * line - 2 * x0) * s) - 1 - i, other = j >= 0 && j < w ? a[k - i + j] : 0;
		if (on && other) both++;
		if (on || other) one++;
	});
	return both > one * 0.72;
}
/** How long a part is, along the way from one end to the other. */
function longest(own: Uint8Array, { w, h, s }: Pick<Raster, 'w' | 'h' | 's'>): number {
	const walk = (from: number) => {
		const far = new Float32Array(w * h).fill(-1);
		let front = [from], last = from;
		far[from] = 0;
		while (front.length) {
			const next: number[] = [];
			for (const k of front) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const x = (k % w) + dx, y = Math.floor(k / w) + dy, n = y * w + x, d = far[k] + Math.hypot(dx, dy) / s;
				if (x < 0 || y < 0 || x >= w || y >= h || !own[n] || (far[n] >= 0 && far[n] <= d + 1e-4)) continue;
				far[n] = d;
				if (d > far[last]) last = n;
				next.push(n);
			}
			front = next;
		}
		return [last, far[last]];
	};
	const first = own.indexOf(1);
	return first < 0 ? 0 : walk(walk(first)[0])[1];
}
/** The largest bit that hangs together. */
function largestOf(on: Uint8Array, { w, h }: Pick<Raster, 'w' | 'h'>): number[] {
	const seen = new Uint8Array(w * h);
	let most: number[] = [];
	for (let start = 0; start < on.length; start++) {
		if (!on[start] || seen[start]) continue;
		const list = [start];
		seen[start] = 1;
		for (const k of list) for (const n of [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && on[n] && !seen[n]) (seen[n] = 1), list.push(n);
		if (list.length > most.length) most = list;
	}
	return most;
}
/** Gives each half of a part what the other one has. In a thing that is alike on both sides so is every part on its middle, even if its area was drawn a little off. */
function evened(own: Uint8Array, { w, s, x0 }: Pick<Raster, 'w' | 's' | 'x0'>, line: number, least: number, solid: Uint8Array): boolean {
	const sum = Math.round((line - x0) * 2 * s - 1), twin = (k: number) => { const x = sum - (k % w); return x >= 0 && x < w ? k - (k % w) + x : -1; };
	let [same, count] = [0, 0];
	own.forEach((v, k) => v && (count++, twin(k) >= 0 && own[twin(k)] && same++));
	if (same / Math.max(1, 2 * count - same) < least) return false;
	const before = own.slice();
	for (let k = 0; k < own.length; k++) own[k] = Number(before[k] || (solid[k] && twin(k) >= 0 && before[twin(k)]));
	return true;
}
/** A small box that no other box of its part touches would hang in the air. */
function loose(lists: Slab[][], like: Pick<Raster, 'w' | 'h' | 's' | 'x0' | 'y0'>): void {
	const all = lists.flat().map((slab) => ({ slab, cells: new Set(cellsIn(slab, like, 0.12)) })), group = all.map((_, i) => i), find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
	all.forEach(({ cells }, i) => all.forEach(({ cells: other }, j) => j < i && find(i) !== find(j) && [...cells].some((k) => other.has(k)) && (group[find(i)] = find(j))));
	const sizes = new Map<number, number>();
	all.forEach(({ slab }, i) => sizes.set(find(i), (sizes.get(find(i)) ?? 0) + slab.w * slab.h));
	const most = Math.max(0, ...sizes.values()), gone = new Set(all.filter((_, i) => sizes.get(find(i))! < Math.min(4, most * 0.5)).map(({ slab }) => slab));
	for (const list of lists) list.splice(0, list.length, ...list.filter((slab) => !gone.has(slab)));
}

/** Distance to the cutting sides only, seen along the grid. */
function toSides(own: Uint8Array, free: Float32Array, { w, h, s }: Pick<Raster, 'w' | 'h' | 's'>, sides: readonly Side[]): Float32Array {
	const out = new Float32Array(own.length).fill(1e6);
	for (const side of sides) {
		const across = side === 'left' || side === 'right', [long, wide] = across ? [h, w] : [w, h], back = side === 'right' || side === 'bottom';
		for (let i = 0; i < long; i++) for (let n = 0, run = 0; n < wide; n++) {
			const j = back ? wide - 1 - n : n, k = across ? i * w + j : j * w + i;
			run = own[k] ? run + 1 : 0;
			// Behind a notch the way to the side counts again, but not from another part.
			if (run) out[k] = Math.min(out[k], run / s < free[k] ? free[k] : run / s);
		}
	}
	return out;
}

/** Faces that lie over each other in one plane flicker: each of two such boxes gets its own depth, and sides on one line step back by a hair. */
function separate(slabs: DeepSlab[][], like: Pick<Raster, 'w' | 'h' | 's' | 'x0' | 'y0'>): void {
	const placed: { slab: DeepSlab; cells: Set<number> }[] = [];
	for (const slab of slabs.flat().sort((a, b) => b.w * b.h - a.w * a.h)) {
		const cells = new Set(cellsIn(slab, like, 0.15)), over = placed.filter((other) => [...(cells.size < other.cells.size ? cells : other.cells)].some((k) => (cells.size < other.cells.size ? other.cells : cells).has(k)));
		const clash = (depth: number) => over.some((other) => Math.abs(other.slab.depth - depth) < APART * 0.95);
		for (let n = 1; clash(slab.depth) && n < 40; n++) {
			const wish = slab.depth + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * APART;
			if (wish >= 1 && !clash(wish)) slab.depth = Math.round(wish * 100) / 100;
		}
		for (let round = 0; round < 3; round++) for (const { slab: other } of over) aside(slab, other);
		placed.push({ slab, cells });
	}
}
function aside(slab: DeepSlab, other: DeepSlab): void {
	const apart = (((slab.angle - other.angle) % 90) + 90) % 90, off = Math.min(apart, 90 - apart);
	if (off > 0.6) return;
	const turn = (angle: number, x: number, y: number): Point => { const a = (angle * Math.PI) / 180; return [x * Math.cos(a) + y * Math.sin(a), y * Math.cos(a) - x * Math.sin(a)]; };
	// Seen in the frame of the first, the second is straight too, maybe with its sides swapped.
	const [u, v] = turn(slab.angle, slab.x, slab.y), [ou, ov] = turn(slab.angle, other.x, other.y), swap = Math.round(((((slab.angle - other.angle) % 180) + 180) % 180) / 90) % 2 === 1, [ow, oh] = swap ? [other.h, other.w] : [other.w, other.h];
	const own = [u - slab.w / 2, u + slab.w / 2, v - slab.h / 2, v + slab.h / 2], its = [ou - ow / 2, ou + ow / 2, ov - oh / 2, ov + oh / 2];
	for (const n of [0, 1, 2, 3]) if (Math.abs(own[n] - its[n]) < 0.045) own[n] += n % 2 ? -0.06 : 0.06;
	const [x1, x2, y1, y2] = own, [mu, mv] = [(x1 + x2) / 2, (y1 + y2) / 2], back = turn(-slab.angle, mu, mv);
	if (x2 - x1 > 0.2 && y2 - y1 > 0.2) Object.assign(slab, { x: back[0], y: back[1], w: x2 - x1, h: y2 - y1 });
}
export { fill };
