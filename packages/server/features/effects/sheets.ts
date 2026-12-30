import { apply, IDENTITY, type FaceName, type Matrix, type Vec2, type Vec3 } from '@bbmcp/contract';
import { add, anglesOf, cross, dot, FRAMES, OPPOSITE, rectangle, scale, turnAbout, turnVector } from '../flat/place.ts';
import type { Limits } from '../modeling/snap.ts';
import { cornersOf, inside, shadow, type Body } from './body.ts';

/**
 * rim: through the middle of the body, drawn on outside its outline. skin: close over a flat side. spine: across a thin body, for the view
 * from its edge. lean: held at an edge of a thin body and tilted out of its plane, always in pairs, so that fire has depth. free: nothing to go around.
 */
export type Role = 'rim' | 'skin' | 'spine' | 'lean' | 'free';

/** One plane, with its own pixel grid. */
export interface Plane {
	role: Role;
	facing: FaceName;
	/** Turns around this point. Pixel corner `origin` of the grid lies on it. */
	at: Vec3;
	turn: Matrix;
	rotation: Vec3;
	origin: Vec2;
	w: number;
	h: number;
	/** Pixels per model pixel. */
	fine: number;
	/** Where the body is, as seen on this plane. */
	shape: Uint8Array;
	/** Where the plane runs inside something, or under the ground. Never drawn on. */
	block: Uint8Array;
	/** How far in front of the plane or behind it the body is, where `shape` is set. An outline far away floats when seen from the side. */
	depth?: Uint8Array;
	/** Where something may start to burn. Left out: everywhere on the outline. */
	fuel?: Uint8Array;
	/** The body stands on the ground. */
	grounded: boolean;
	/** So many model pixels on one side lie where the format allows no cube. */
	lost: number;
	/** Which borders of the grid are the end of the format and not of the effect: left, right, top, bottom. */
	ends: [boolean, boolean, boolean, boolean];
}
export const pointAt = ({ facing, at, turn, origin, fine }: Plane, x: number, y: number): Vec3 => {
	const { right, up } = FRAMES[facing];
	return add(at, turnVector(turn, add(scale(right, (x - origin[0]) / fine), scale(up, (origin[1] - y) / fine))));
};
/** Pixel coordinates of a point's foot on the plane, and how far it lies in front. */
export const onPlane = ({ facing, at, turn, origin, fine }: Plane, p: Vec3): { x: number; y: number; off: number } => {
	const { right, up, out } = FRAMES[facing], way = add(p, scale(at, -1));
	const [r, u, o] = [right, up, out].map((v) => dot(way, turnVector(turn, v)));
	return { x: origin[0] + r * fine, y: origin[1] - u * fine, off: o };
};
export const normalOf = ({ facing, turn }: Plane): Vec3 => turnVector(turn, FRAMES[facing].out);

export interface Room {
	limits: Limits;
	fine: number;
	order: 'XYZ' | 'ZYX';
}

/** A plane that covers these points plus a margin, all in model pixels, as far as the format lets it reach. */
function plane(role: Role, facing: FaceName, at: Vec3, turn: Matrix, points: readonly Vec3[], margin: number, { limits, fine, order }: Room): Plane {
	const { right, up } = FRAMES[facing];
	const flat = points.map((p) => { const way = add(p, scale(at, -1)); return [dot(way, turnVector(turn, right)), dot(way, turnVector(turn, up))]; });
	let [x1, x2, y1, y2] = [Math.min(...flat.map((p) => p[0])), Math.max(...flat.map((p) => p[0])), Math.min(...flat.map((p) => p[1])), Math.max(...flat.map((p) => p[1]))];
	[x1, x2, y1, y2] = [Math.floor(x1 - margin), Math.ceil(x2 + margin), Math.floor(y1 - margin), Math.ceil(y2 + margin)];
	const wish = [x1, x2, y1, y2];
	if (limits.bounds) {
		const { min, max } = limits.bounds;
		const free = (from: number, to: number, way: Vec3): [number, number] => {
			const i = way.findIndex((v) => v !== 0), [low, high] = way[i] > 0 ? [min[i] - at[i], max[i] - at[i]] : [at[i] - max[i], at[i] - min[i]];
			return [Math.max(from, Math.ceil(low)), Math.min(to, Math.floor(high))];
		};
		[x1, x2] = free(x1, x2, right);
		[y1, y2] = free(y1, y2, up);
	}
	const [w, h] = [Math.max(1, x2 - x1) * fine, Math.max(1, y2 - y1) * fine];
	return { role, facing, at, turn, rotation: anglesOf(turn, order), origin: [-x1 * fine, y2 * fine], w, h, fine, shape: new Uint8Array(w * h), block: new Uint8Array(w * h), grounded: false, lost: Math.max(...[x1, x2, y1, y2].map((v, i) => Math.abs(v - wish[i]))), ends: [x1 !== wish[0], x2 !== wish[1], y2 !== wish[3], y1 !== wish[2]] };
}

/** Marks what lies on, in and behind the plane. */
function read(plane: Plane, body: Body): Plane {
	const out = normalOf(plane), under = scale(out, -0.9), ground = floorOf(body);
	plane.grounded = ground !== null;
	if (plane.role === 'rim') plane.depth = new Uint8Array(plane.w * plane.h);
	for (let y = 0; y < plane.h; y++) for (let x = 0; x < plane.w; x++) {
		const p = pointAt(plane, x + 0.5, y + 0.5), i = y * plane.w + x;
		plane.block[i] = Number(inside(body.all, p, 0.02) || (ground !== null && apply(body.world, p)[1] < ground));
		plane.shape[i] = Number(plane.role === 'rim' || plane.role === 'lean' ? shadow(body.own, p, out) : plane.role === 'skin' ? inside(body.own, add(p, under), 0.01) : plane.role === 'spine' ? inside(body.own, p, 0.02) : 0);
		if (plane.depth && plane.shape[i]) while (plane.depth[i] < 12 && !inside(body.own, add(p, scale(out, plane.depth[i])), 0.5) && !inside(body.own, add(p, scale(out, -plane.depth[i])), 0.5)) plane.depth[i]++;
	}
	return plane;
}
/** What stands on the ground has no effect below it. A blade has no ground. */
function floorOf(body: Body): number | null {
	if (!body.own.length || formOf(body).form !== 'bulky') return null;
	return Math.min(...body.all.flatMap(cornersOf).map((p) => apply(body.world, p)[1])) + 0.01;
}

/** By axis, the side that looks towards its lower end. */
const FACING: FaceName[] = ['west', 'down', 'north'];
const UNIT: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** Off the surface it lies on. */
const LIFT = 0.3;
const allowed = (angle: number, { limits }: Room) => (limits.angles ? limits.angles.reduce((a, b) => (Math.abs(b - angle) < Math.abs(a - angle) ? b : a)) : Math.round(angle * 2) / 2);

export type BodyForm = 'thin' | 'rod' | 'bulky';
export function formOf({ min, max }: Body): { form: BodyForm; order: number[] } {
	const size = max.map((v, i) => v - min[i]), order = [0, 1, 2].sort((a, b) => size[a] - size[b]);
	const [small, middle, large] = order.map((i) => size[i]);
	return { order, form: large >= 3 * middle && middle < 2.5 * small + 1 ? 'rod' : small <= 0.4 * middle ? 'thin' : 'bulky' };
}

/** Fire: which way it goes, how far it spreads from the edge, and whether it burns against that way too. */
export interface Burns {
	flow: Vec3;
	spread: number;
	lee: boolean;
}
/** Planes for an effect around a body, the most important ones first. `crawl`: the effect also runs over the surface. */
export function around(body: Body, reach: number, crawl: boolean, most: number, room: Room, burns?: Burns): Plane[] {
	const { min, max } = body, corners = Array.from({ length: 8 }, (_, i): Vec3 => [i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]]);
	// On whole pixels, so that the pixels of the effect continue those of the body.
	const middle = min.map((v, i) => Math.round(v + max[i]) / 2) as Vec3;
	const grid = (n: number): Vec3 => middle.map((v, i) => (i === n ? v : Math.round(v - min[i]) + min[i])) as Vec3;
	const { form, order } = formOf(body), [n] = order;
	const rim = (axis: number, angle = 0) => read(plane('rim', FACING[axis], grid(axis), turnAbout([0, 1, 0], angle), corners, burns?.spread ?? reach + 1, room), body);
	if (form === 'rod' && burns && most > 1 && Math.abs(burns.flow[order[2]]) < 0.6 * Math.hypot(...burns.flow)) {
		// A stick that lies: seen from the side that shows it lengthwise and the way the fire goes.
		const [axis] = order.slice(0, 2).sort((a, b) => Math.abs(burns.flow[a]) - Math.abs(burns.flow[b])), pairs = leaning(body, rim(axis), axis, burns, most, room);
		if (pairs.length) return pairs;
	}
	if (form === 'rod') return [rim(order[0]), rim(order[1])].slice(0, most);
	if (form === 'thin') {
		const main = rim(n), out: Plane[] = [main];
		const pairs = burns && most > 1 ? leaning(body, main, n, burns, most, room) : [];
		if (pairs.length) return pairs;
		// A plane across the blade would be a patch of fire on its flat side.
		if (burns) return out;
		if (crawl) for (const side of [-1, 1]) {
			const at = grid(n);
			at[n] = side < 0 ? min[n] - LIFT : max[n] + LIFT;
			out.push(read(plane('skin', side < 0 ? FACING[n] : OPPOSITE[FACING[n]], at, IDENTITY, corners, Math.min(reach, 4), room), body));
		}
		return [...out, ...spines(body, main, n, Math.max(2, reach * 0.8), Math.max(1, most - out.length), room)].slice(0, most);
	}
	const out = [rim(2), rim(0)], skins = crawl ? sides(body, room) : [];
	// From a corner both are seen at an angle. Two more stand in between.
	const between = [45, -45].map((angle) => rim(2, angle));
	return [...out, ...(crawl ? [...skins.slice(0, Math.max(0, most - 2)), ...between] : between)].slice(0, most);
}

/** The shape on a plane as a long thing: its longer direction, and for every step along it where it begins and ends across. */
function lengthwise(main: Plane) {
	const cells: Vec2[] = [];
	for (let y = 0; y < main.h; y++) for (let x = 0; x < main.w; x++) if (main.shape[y * main.w + x]) cells.push([(x + 0.5 - main.origin[0]) / main.fine, (main.origin[1] - y - 0.5) / main.fine]);
	const mean = [0, 1].map((k) => cells.reduce((sum, c) => sum + c[k], 0) / cells.length) as Vec2;
	const [xx, xy, yy] = cells.reduce(([a, b, c], [x, y]) => [a + (x - mean[0]) ** 2, b + (x - mean[0]) * (y - mean[1]), c + (y - mean[1]) ** 2], [0, 0, 0]);
	const lean = Math.atan2(2 * xy, xx - yy) / 2, [cos, sin] = [Math.cos(lean), Math.sin(lean)];
	const along = ([x, y]: Vec2) => (x - mean[0]) * cos + (y - mean[1]) * sin, across = ([x, y]: Vec2) => (y - mean[1]) * cos - (x - mean[0]) * sin;
	const ts = cells.map(along), low = Math.min(...ts), high = Math.max(...ts);
	return { cells, mean, lean, along, across, low, high };
}

/** For each edge that burns, two sheets that are held there and lean to opposite sides. A bent edge is cut into straight pieces. */
function leaning(body: Body, main: Plane, n: number, { flow, spread, lee }: Burns, most: number, room: Room): Plane[] {
	const { cells, mean, lean, along, across, low, high } = lengthwise(main), { right, up } = FRAMES[main.facing];
	const count = Math.max(4, Math.round((high - low) / 2)), bins = Array.from({ length: count }, () => [Infinity, -Infinity]);
	const slot = (t: number) => Math.max(0, Math.min(count - 1, Math.floor(((t - low) / (high - low + 1e-6)) * count)));
	for (const cell of cells) { const bin = bins[slot(along(cell))], a = across(cell); [bin[0], bin[1]] = [Math.min(bin[0], a), Math.max(bin[1], a)]; }
	const way = ([x, y]: Vec2): Vec3 => add(scale(right, x), scale(up, y)), ahead = way([Math.cos(lean), Math.sin(lean)]), aside = way([-Math.sin(lean), Math.cos(lean)]);
	// Pieces burn a little into each other, or there is a gap between them.
	const over = spread * 0.2, strong = Math.hypot(...flow) || 1, sides = [1, -1].filter((side) => lee || (dot(aside, flow) * side) / strong > -0.35);
	/** The straight line next to a piece of an edge, along a cube axis where the format turns around nothing else. */
	const line = (side: number, from: number, to: number) => {
		const part = bins.flatMap((bin, i): Vec2[] => { const t = low + ((i + 0.5) / count) * (high - low); return bin[0] <= bin[1] && t >= from && t <= to ? [[t, bin[side > 0 ? 1 : 0]]] : []; });
		const [mt, ma] = [0, 1].map((i) => part.reduce((sum, p) => sum + p[i], 0) / (part.length || 1));
		let slope = part.reduce((sum, [t, a]) => sum + (t - mt) * (a - ma), 0) / (part.reduce((sum, [t]) => sum + (t - mt) ** 2, 0) || 1), axis = add(ahead, scale(aside, slope));
		if (room.limits.angles) {
			const i = [0, 1, 2].filter((k) => k !== n).sort((a, b) => Math.abs(axis[b]) - Math.abs(axis[a]))[0];
			axis = scale(UNIT[i], Math.sign(axis[i]) || 1);
			slope = dot(axis, aside) / (dot(axis, ahead) || 1);
		}
		return { from, to, side, axis: scale(axis, 1 / Math.hypot(...axis)), middle: [mt, ma] as Vec2, off: part.map(([t, a]) => Math.abs(a - ma - slope * (t - mt))).sort((a, b) => a - b)[Math.floor(part.length * 0.9)] ?? 0 };
	};
	let pieces: ReturnType<typeof line>[] = [];
	for (let parts = 1; parts === 1 || parts * sides.length * 2 <= most; parts++) {
		pieces = sides.flatMap((side) => Array.from({ length: parts }, (_, k) => line(side, low + (k / parts) * (high - low), low + ((k + 1) / parts) * (high - low))));
		if (Math.max(...pieces.map(({ off }) => off)) < 3 || parts === 3) break;
	}
	// Held further from the edge, it would stand in the air beside the blade.
	if (Math.max(...pieces.map(({ off }) => off)) > 8) return [];
	return pieces.flatMap(({ from, to, side, axis, middle: [t0, a0] }, i) => [1, -1].map((to_, k): Plane => {
		const place = (t: number, a: number): Vec3 => add(main.at, way([mean[0] + t * Math.cos(lean) - a * Math.sin(lean), mean[1] + t * Math.sin(lean) + a * Math.cos(lean)]));
		const hinge = place(t0, a0), turn = turnAbout(axis, to_ * allowedLean((k + i) % 2 ? 24 : 18, room));
		// Each point of the edge, where the leaning plane has it.
		const points = bins.flatMap((bin, b) => { const t = low + ((b + 0.5) / count) * (high - low); return bin[0] <= bin[1] && t >= from - 1 && t <= to + 1 ? [add(hinge, turnVector(turn, add(place(t, bin[side > 0 ? 1 : 0]), scale(hinge, -1))))] : []; });
		const sheet = read(plane('lean', main.facing, hinge.map((v, axis) => (axis === n ? v : Math.round(v))) as Vec3, turn, points, spread, room), body);
		sheet.fuel = new Uint8Array(sheet.w * sheet.h);
		for (let y = 0; y < sheet.h; y++) for (let x = 0; x < sheet.w; x++) {
			const p = add(pointAt(sheet, x + 0.5, y + 0.5), scale(main.at, -1)), cell: Vec2 = [dot(p, right), dot(p, up)], t = along(cell), [a, b] = bins[slot(t)];
			sheet.fuel[y * sheet.w + x] = Number(t >= from - (from === low ? 9 : over) && t < to + (to === high ? 9 : over) && (a > b || (across(cell) - (a + b) / 2) * side >= 0));
		}
		return sheet;
	})).filter(({ shape }) => shape.some(Boolean));
}
const allowedLean = (angle: number, room: Room) => (room.limits.angles ? Math.min(...room.limits.angles.filter((v) => v > 0)) : angle);

/** The middle line of a thin body, cut into straight pieces, each with a plane that stands across it. */
function spines(body: Body, main: Plane, n: number, reach: number, most: number, room: Room): Plane[] {
	const own = FRAMES[main.facing], { cells, mean, lean, along, across, low, high } = lengthwise(main), ts = cells.map(along);
	const slot = (t: number, count: number) => Math.min(count - 1, Math.floor(((t - low) / (high - low + 1e-6)) * count));
	const bins = Array.from({ length: Math.max(4, Math.round(high - low)) }, () => ({ sum: 0, count: 0 }));
	cells.forEach((cell, i) => { const bin = bins[slot(ts[i], bins.length)]; bin.sum += across(cell); bin.count++; });
	const line = bins.flatMap(({ sum, count }, i): Vec2[] => (count ? [[low + ((i + 0.5) / bins.length) * (high - low), sum / count]] : []));
	let pieces: { from: number; to: number; slope: number; mid: number }[] = [];
	for (let count = 1; count <= Math.min(3, most); count++) {
		let worst = 0;
		pieces = Array.from({ length: count }, (_, k) => {
			const part = line.filter(([t]) => slot(t, count) === k);
			const [mt, ma] = [0, 1].map((i) => part.reduce((sum, p) => sum + p[i], 0) / (part.length || 1));
			const slope = part.reduce((sum, [t, a]) => sum + (t - mt) * (a - ma), 0) / (part.reduce((sum, [t]) => sum + (t - mt) ** 2, 0) || 1);
			for (const [t, a] of part) worst = Math.max(worst, Math.abs(ma + slope * (t - mt) - a));
			const [from, to] = [low + (k / count) * (high - low), low + ((k + 1) / count) * (high - low)];
			return { from, to, slope, mid: ma + slope * ((from + to) / 2 - mt) };
		});
		if (worst < 1.5) break;
	}
	return pieces.map(({ from, to, slope, mid }, k) => {
		const place = (t: number, a: number): Vec3 => {
			const [x, y] = [mean[0] + t * Math.cos(lean) - a * Math.sin(lean), mean[1] + t * Math.sin(lean) + a * Math.cos(lean)];
			return add(main.at, add(scale(own.right, x), scale(own.up, y)));
		};
		const half = (to - from) / 2, centre = place((from + to) / 2, mid), way = add(place(to, mid + slope * half), scale(centre, -1));
		// The straight direction next to it, and the turn that is left.
		const u = [0, 1, 2].filter((i) => i !== n).sort((a, b) => Math.abs(way[b]) - Math.abs(way[a]))[0], towards = scale(way, Math.sign(way[u]) || 1);
		const angle = (Math.atan2(dot(cross(UNIT[u], towards), UNIT[n]), towards[u]) * 180) / Math.PI;
		const turn = turnAbout(UNIT[n], allowed(angle, room)), side = [0, 1, 2].find((i) => i !== n && i !== u)!;
		const long = half * Math.hypot(1, slope), points: Vec3[] = [];
		for (const s of [-1, 1]) for (const v of [body.min[n], body.max[n]]) {
			const p = add(centre, turnVector(turn, scale(UNIT[u], s * long)));
			p[n] = v;
			points.push(p);
		}
		const own2 = plane('spine', FACING[side], centre.map((v) => Math.round(v * 2) / 2) as Vec3, turn, points, reach, room);
		// Pieces end where the next one starts. Only the outer ends reach out.
		const inner = [k > 0 ? -1 : 0, k < pieces.length - 1 ? 1 : 0].filter(Boolean);
		read(own2, body);
		for (let y = 0; y < own2.h; y++) for (let x = 0; x < own2.w; x++) {
			const t = dot(add(pointAt(own2, x + 0.5, y + 0.5), scale(centre, -1)), turnVector(turn, UNIT[u])) * (way[u] < 0 ? -1 : 1);
			if (inner.some((s) => t * s > long)) own2.block[y * own2.w + x] = 1;
		}
		return own2;
	});
}

/** Close over the largest open sides of the largest cubes. */
function sides(body: Body, room: Room): Plane[] {
	const found: { area: number; facing: FaceName; plane: () => Plane }[] = [];
	for (const solid of body.own) for (const facing of ['west', 'east', 'up', 'north', 'south'] as const) {
		const frame = FRAMES[facing], axis = frame.out.findIndex((v) => v !== 0), size = solid.max.map((v, i) => v - solid.min[i]);
		const [w, h] = [frame.right, frame.up].map((v) => Math.abs(dot(v, size as Vec3)));
		if (w < 5 || h < 5) continue;
		const middle = solid.min.map((v, i) => (i === axis ? (frame.out[axis] > 0 ? solid.max[i] : v) : (v + solid.max[i]) / 2)) as Vec3;
		const turn = [solid.out[0], solid.out[1], solid.out[2], 0, solid.out[4], solid.out[5], solid.out[6], 0, solid.out[8], solid.out[9], solid.out[10], 0] as Matrix;
		const put = (p: Vec3): Vec3 => add(turnVector(turn, p), [solid.out[3], solid.out[7], solid.out[11]]);
		const lifted = put(add(middle, scale(frame.out, LIFT)));
		// Open to the air, not under a shell or against another part.
		const others = body.all.filter((other) => other !== solid), spots = [-0.4, 0, 0.4].flatMap((a) => [-0.4, 0, 0.4].map((b) => add(middle, add(scale(frame.right, a * w), scale(frame.up, b * h)))));
		if (spots.filter((spot) => inside(others, put(add(spot, scale(frame.out, LIFT)))) || inside(others, put(add(spot, scale(frame.out, 1.5))))).length > 4) continue;
		const corners = [-1, 1].flatMap((a) => [-1, 1].map((b) => put(add(middle, add(scale(frame.right, (a * w) / 2), scale(frame.up, (b * h) / 2))))));
		found.push({ area: w * h, facing, plane: () => read(plane('skin', facing, lifted, turn, corners, 2, room), body) });
	}
	found.sort((a, b) => b.area - a.area);
	// Another direction before the second one of the same.
	const turn = new Map<FaceName, number>(), rank = new Map(found.map((side) => [side, turn.set(side.facing, (turn.get(side.facing) ?? 0) + 1).get(side.facing)!]));
	return found.sort((a, b) => rank.get(a)! - rank.get(b)! || b.area - a.area).slice(0, 5).map(({ plane }) => plane());
}

/** Two planes crossed along a line of points that nothing holds. `off`: how far the line leaves them, where the format has only some angles. */
export function along(points: readonly Vec3[], reach: number, body: Body, room: Room): { planes: Plane[]; off: number } {
	const middle = points.reduce<Vec3>((sum, p) => add(sum, scale(p, 1 / points.length)), [0, 0, 0]);
	const candidates: { facing: FaceName; turn: Matrix; out: Vec3; off: number }[] = [];
	const steps = room.limits.angles ?? Array.from({ length: 37 }, (_, i) => i * 2.5 - 45);
	for (const facing of FACING) for (const axis of [0, 1, 2]) for (const angle of steps) {
		if (FRAMES[facing].out[axis] && angle) continue;
		const turn = turnAbout(UNIT[axis], angle), out = turnVector(turn, FRAMES[facing].out);
		candidates.push({ facing, turn, out, off: Math.max(...points.map((p) => Math.abs(dot(add(p, scale(middle, -1)), out)))) + Math.abs(angle) / 1e4 });
	}
	candidates.sort((a, b) => a.off - b.off);
	const [first] = candidates, second = candidates.find(({ out }) => Math.abs(dot(out, first.out)) < 0.5) ?? candidates[1];
	const planes = [first, second].map(({ facing, turn }) => read(plane('free', facing, middle.map((v) => Math.round(v * 2) / 2) as Vec3, turn, points, reach, room), body));
	return { planes, off: first.off };
}

/** A pair of upright planes over a foot. */
export function upright(at: Vec3, [w, h]: Vec2, body: Body, most: number, room: Room): Plane[] {
	// A broad fire: four planes in a square, each a third of the way out, so that it has an inside from every side.
	if (most >= 4) return [0, 1, 2, 3].map((k) => {
		const off = (k < 2 ? -1 : 1) * Math.max(1, Math.round(w / 5)), foot = add(at, k % 2 ? [off, 0, 0] : [0, 0, off]), half = w / 2;
		return read(plane('free', k % 2 ? 'west' : 'north', foot, IDENTITY, k % 2 ? [add(foot, [0, 0, -half]), add(foot, [0, h, half])] : [add(foot, [-half, 0, 0]), add(foot, [half, h, 0])], 0, room), body);
	});
	// Turned by 45 degrees against the blocks, as the plants of the game are.
	const angles = most > 1 ? [45, -45] : [0];
	const box = [[-w / 2, 0], [w / 2, h]];
	return angles.map((angle) => {
		const turn = turnAbout([0, 1, 0], angle);
		return read(plane('free', 'north', at, turn, box.map(([x, y]) => add(at, turnVector(turn, [x, y, 0]))), 0, room), body);
	});
}
/** One plane that faces the front. */
export const single = (at: Vec3, [w, h]: Vec2, body: Body, room: Room): Plane => read(plane('free', 'north', at, IDENTITY, [add(at, [-w / 2, -h / 2, 0]), add(at, [w / 2, h / 2, 0])], 0, room), body);

/** The flat cube that shows columns x1..x2 and rows y1..y2 of the grid. */
export function boxOf({ facing, at, origin, fine }: Plane, [x1, x2]: Vec2, [y1, y2]: Vec2): { from: Vec3; to: Vec3 } {
	return rectangle(FRAMES[facing], at, [(x1 - origin[0]) / fine, (x2 - origin[0]) / fine], [(y1 - origin[1]) / fine, (y2 - origin[1]) / fine]);
}
