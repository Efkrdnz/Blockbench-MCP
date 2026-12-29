import type { Vec3 } from '@bbmcp/contract';
import type { Detail } from '@bbmcp/quality';
import { planChain } from '../modeling/chain.ts';
import { chainInput } from '../modeling/schema.ts';
import { Snaps, type Limits } from '../modeling/snap.ts';
import { corners, middleLine } from './bent.ts';
import type { Box, Frame } from './fit.ts';
import { anglesOf, pointOf, type Shape, type Turning } from './frame.ts';
import type { Volume } from './volume.ts';

/** What a part is, as far as it decides how somebody would build it. */
export const ROLES = ['blade', 'horn', 'tail', 'limb', 'grip', 'pommel'] as const;
export type Role = (typeof ROLES)[number];
export interface FormCube {
	frame: Frame;
	box: Box;
	name: string;
}
interface FormOptions {
	role: Role;
	name: string;
	detail: Detail;
	turning: Turning;
	/** Where it hangs on the rest. */
	root: Vec3 | null;
	/** x of the middle when it lies there. */
	middle: number | null;
	/** Wanted number of pieces. */
	pieces?: number;
	/** Height of the ground, for feet. */
	floor?: number;
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: readonly number[], b: readonly number[]) => a.map((v, k) => v - b[k]) as Vec3;
const add = (a: readonly number[], b: readonly number[], by = 1) => a.map((v, k) => v + b[k] * by) as Vec3;
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 => {
	const l = Math.hypot(...v) || 1;
	return v.map((x) => x / l) as Vec3;
};
const median = (list: number[]) => list.slice().sort((a, b) => a - b)[list.length >> 1] ?? 0;
const DEGREES = 180 / Math.PI;
const PIECES: Record<Exclude<Role, 'blade' | 'grip' | 'pommel'>, Record<Detail, number>> = {
	horn: { plain: 1, standard: 2, detailed: 3, showpiece: 4 },
	tail: { plain: 2, standard: 3, detailed: 4, showpiece: 7 },
	limb: { plain: 1, standard: 2, detailed: 3, showpiece: 3 },
};
const limits = ({ angles, singleAxis }: Turning): Limits => ({ label: 'this target', bounds: null, angles, singleAxis, bones: false, creature: false, halves: false });

/** An axis of the model, where the target knows nothing else or the direction is as good as that. */
function settle(v: Vec3, turning: Turning, within: number): Vec3 {
	const k = [0, 1, 2].reduce((a, b) => (Math.abs(v[b]) > Math.abs(v[a]) ? b : a)), axis: Vec3 = [0, 0, 0];
	axis[k] = Math.sign(v[k]);
	return turning.singleAxis || turning.angles || Math.acos(Math.min(1, Math.abs(v[k]))) * DEGREES < within ? axis : v;
}
type Chain = Omit<Parameters<typeof chainInput.parse>[0] & object, never>;
function build(input: Chain, turning: Turning, exact = false): FormCube[] | null {
	try {
		const { cubes } = planChain(chainInput.parse(input), limits(turning), 'ZYX', new Snaps());
		return cubes.map(({ name, from, size, pivot, rotation }) => {
			if (exact) return { name, frame: { pivot: (pivot ?? [0, 0, 0]) as Vec3, rotation: (rotation ?? [0, 0, 0]) as Vec3 }, box: { from: from as Vec3, size: size as Vec3 } };
			// Numbers somebody could have typed. A hair of a pixel is not worth more digits.
			const joint = (pivot ?? [0, 0, 0]) as Vec3, tidy = joint.map((v) => Math.round(v * 10) / 10) as Vec3;
			return { name, frame: { pivot: tidy, rotation: ((rotation ?? [0, 0, 0]) as Vec3).map((v) => Math.round(v * 2) / 2 || 0) as Vec3 }, box: { from: (from as Vec3).map((v, k) => Math.round((v + tidy[k] - joint[k]) * 100) / 100) as Vec3, size: size as Vec3 } };
		});
	} catch {
		return null;
	}
}

/** The part as a form that somebody would choose for it: a sword blade, or a tapering row. Null when it does not suit. */
export function formOf(volume: Volume, cells: number[], shape: Shape, options: FormOptions): FormCube[] | null {
	return options.role === 'blade' ? blade(volume, cells, shape, options) : options.role === 'pommel' ? knob(volume, cells, shape, options) : options.role === 'grip' ? grip(volume, cells, shape, options) : (options.role === 'limb' && leg(volume, cells, shape, options)) || row(volume, cells, shape, options);
}

function blade(volume: Volume, cells: number[], shape: Shape, { name, turning, root, middle, detail, pieces }: FormOptions): FormCube[] | null {
	const line = middleLine(volume, cells, root, shape).map(({ at }) => at);
	if (line.length < 5) return null;
	const flat = shape.axes[2], start = line[0];
	let t = settle(unit(sub(line[Math.max(2, Math.round(line.length * 0.4))], start)), turning, 12);
	const normal = settle(unit(sub(flat, t.map((v) => v * dot(flat, t)) as Vec3)), turning, 12);
	t = unit(sub(t, normal.map((v) => v * dot(t, normal)) as Vec3));
	const wide = cross(normal, t);
	// Slices of a pixel, seen flat on: from where to where, and how thick at both sides and in the middle.
	const slices: { low: number; high: number; own: [number, number][] }[] = [];
	for (const i of cells) {
		const p = sub(pointOf(volume, i), start), u = Math.floor(dot(p, t) + 0.5), v = dot(p, wide);
		if (u < 0) continue;
		const slice = (slices[u] ??= { low: Infinity, high: -Infinity, own: [] });
		slice.low = Math.min(slice.low, v - 0.5 / volume.res);
		slice.high = Math.max(slice.high, v + 0.5 / volume.res);
		slice.own.push([v, dot(p, normal)]);
	}
	const full = slices.filter(Boolean), length = Math.round(slices.length), breadth = (a: number, b: number) => median(full.slice(Math.floor(full.length * a), Math.max(1, Math.ceil(full.length * b))).map(({ low, high }) => high - low));
	if (length < 8 || length > 80) return null;
	const width = Math.round(breadth(0.05, 0.3)), upper = Math.round(breadth(0.4, 0.7));
	if (width < 2 || width > 12) return null;
	// Cut off straight at its end it is a bar, and a box is right for it.
	if (full.at(-1)!.high - full.at(-1)!.low > 0.75 * width) return null;
	const mid = ({ low, high }: { low: number; high: number }) => (low + high) / 2, base = full.slice(0, Math.max(2, Math.round(full.length * 0.15))), foot = base.reduce((sum, slice) => sum + mid(slice), 0) / base.length;
	const tip = mid(full.at(-1)!) - foot;
	/** How much stuff lies in the outer third on either side. */
	const third = [0, 0, 0];
	for (const { low, high, own } of full.slice(0, Math.ceil(full.length * 0.7))) for (const [v] of own) third[Math.min(2, Math.floor(((v - low) / (high - low || 1)) * 3))]++;
	const curved = Math.abs(tip) >= Math.max(1.5, length * 0.05), sharp = third.map((n) => n / (third[1] || 1));
	const double = !curved && sharp[0] < 0.75 && sharp[2] < 0.75 && width >= 3;
	// The point lies towards the back, away from the side that cuts.
	const [lower, upperEdge] = [median(full.slice(0, full.length >> 1).map(({ low }) => low)), median(full.slice(0, full.length >> 1).map(({ high }) => high))], lies = mid(full.at(-1)!) - (lower + upperEdge) / 2;
	const side = curved ? -Math.sign(tip) : Math.abs(lies) > 0.15 * width ? -Math.sign(lies) : sharp[0] < sharp[2] - 0.05 ? -1 : 1;
	const at = add(add(start, wide, foot), t, -0.5);
	const depths = full.flatMap(({ own }) => own.map(([, d]) => d)), centre = (Math.min(...depths) + Math.max(...depths)) / 2;
	const on = add(at, normal, centre).map((v, k) => (k === 0 && middle !== null ? middle : Math.round(v * 2) / 2)) as Vec3;
	const thick = Math.max(2, Math.min(4, Math.round(shape.thick * 1.15)));
	if (!turning.angles && !turning.singleAxis) {
		// Somebody bent this outline on purpose. Then each side is followed by itself.
		const sides = (['low', 'high'] as const).map((side) => slices.map((slice, u) => (slice ? [u, slice[side]] : null)).filter((p): p is number[] => !!p)).map((points) =>
			// The outline comes in steps of the cells. The mean of its neighbours is the line that was meant.
			points.map(([u], i) => {
				const near = Math.min(3, i, points.length - 1 - i), some = points.slice(i - near, i + near + 1);
				return [u, some.reduce((sum, [, v]) => sum + v, 0) / some.length];
			}));
		const bulge = sides.map((points) => {
			const own = points.slice(2, Math.max(6, Math.round(points.length * 0.8))), [a, b] = [own[0], own.at(-1)!];
			return Math.max(...own.map(([u, v]) => Math.abs(v - a[1] - ((b[1] - a[1]) * (u - a[0])) / (b[0] - a[0] || 1))));
		});
		if (Math.max(...bulge) > 0.8 && !double) {
			const edge = Math.abs(sharp[0] - sharp[2]) > 0.12 ? (sharp[0] < sharp[2] ? 0 : 1) : bulge[0] < bulge[1] ? 0 : 1;
			const zero = add(add(start, normal, centre), t, -0.5).map((v, k) => (k === 0 && middle !== null ? middle : v)) as Vec3;
			return outlined(sides, slices, { bulge, name, zero, t, wide, thick, edge, most: pieces ? Math.max(1, Math.ceil(pieces / 2)) : { plain: 1, standard: 3, detailed: 5, showpiece: 7 }[detail] });
		}
	}
	return build({
		name, at: on, direction: t, toward: wide.map((v) => v * side) as Vec3,
		sword: { length, width: Math.max(double ? 3 : 2, width), upper: Math.max(2, Math.min(14, curved ? Math.min(width + 1, upper) : upper)), thickness: thick, ...(curved ? { curve: Math.max(-24, Math.min(24, Math.round(Math.abs(tip)))) } : {}), double },
	}, turning, true) ?? build({ name, at: on, direction: t, toward: wide.map((v) => v * side) as Vec3, sword: { length, width: Math.max(double ? 3 : 2, width), thickness: thick, ...(curved ? { curve: Math.round(Math.abs(tip)) } : {}), double } }, turning, true);
}

/** Two rows of cubes, one along each side of the outline: a thick back, a thin edge. Both run out into the point. */
function outlined(sides: number[][][], slices: { low: number; high: number }[], { name, zero, t, wide, thick, edge, most, bulge }: { bulge: number[]; name: string; zero: Vec3; t: Vec3; wide: Vec3; thick: number; edge: number; most: number }): FormCube[] {
	const end = slices.length, breadth = (u: number) => {
		const slice = slices[Math.max(0, Math.min(end - 1, Math.round(u)))];
		return slice ? slice.high - slice.low : 1;
	};
	const widest = Math.max(...slices.filter(Boolean).map(({ low, high }) => high - low)), last = slices.at(-1)!, tip = [end, (last.low + last.high) / 2];
	// Where it gets narrower quickly it needs a joint, or the corners of the boxes would stand out.
	const narrow = [0.62, 0.32].map((share) => slices.findIndex((slice, u) => u > end * 0.4 && !!slice && breadth(u) < widest * share)).filter((u) => u > 2 && u < end - 1);
	const out: FormCube[] = [];
	sides.forEach((points, side) => {
		// The first slices still see the guard. The side that runs nearly straight stays one long line.
		const clean = points.filter(([u]) => u >= 2.5 && u < end - 1.5), path = [[0, clean[0][1]], ...clean, side === edge && breadth(end - 3) < 2.4 ? [end - 2, tip[1] + ((clean.at(-1)![1] - tip[1]) * 0.5)] : tip].map(([u, v]) => [u, v, 0]), chosen = new Set(corners(path, bulge[side] < 0.9 ? 0.9 : 0.22, most, 2.5));
		if (bulge[side] >= 0.9) for (const u of narrow) {
			const k = path.findIndex(([at]) => at >= u);
			if (k > 0 && ![...chosen].some((i) => Math.abs(i - k) < 3)) chosen.add(k);
		}
		const nodes = [...chosen].sort((a, b) => a - b).map((k) => path[k]);
		// The straight side gets narrower too, but stays on its line.
		if (bulge[side] < 0.9) for (const u of narrow) {
			const k = nodes.findIndex(([at]) => at > u);
			if (k > 0 && u - nodes[k - 1][0] > 2 && nodes[k][0] - u > 1) nodes.splice(k, 0, [u, nodes[k - 1][1] + ((nodes[k][1] - nodes[k - 1][1]) * (u - nodes[k - 1][0])) / (nodes[k][0] - nodes[k - 1][0]), 0]);
		}
		const inward = side ? -1 : 1, back = side !== edge;
		let at = [nodes[0][0] - 1, nodes[0][1]], count = 0;
		for (let k = 1; k < nodes.length; k++) {
			const [u, v] = [nodes[k][0] - at[0], nodes[k][1] - at[1]], far = Math.hypot(u, v), length = Math.max(1, Math.round(far));
			if (far < 0.6) continue;
			const angle = Math.round(Math.atan2(v, u) * DEGREES * 2) / 2 / DEGREES, along = add([0, 0, 0], add(t.map((x) => x * Math.cos(angle)) as Vec3, wide, Math.sin(angle))), in_ = add(t.map((x) => -x * Math.sin(angle)) as Vec3, wide, Math.cos(angle)).map((x) => x * inward) as Vec3;
			// Wide enough to meet the other row in the middle, or light would shine through.
			let need = 0;
			for (let s = Math.max(0, Math.floor(at[0])); s < Math.min(end, nodes[k][0]); s++) if (slices[s]) need = Math.max(need, Math.abs((slices[s].low + slices[s].high) / 2 - at[1] - Math.tan(angle) * (s + 0.5 - at[0])) * Math.cos(angle));
			const broad = Math.max(1, Math.round(Math.min(need + (back ? 0.4 : 0.25), breadth(nodes[k][0] - 1) + 0.3))), deep = back ? thick : Math.max(1, thick - 1);
			const from = add(add(zero, t, at[0]), wide, at[1]), middle = add(add(from, along, length / 2), in_, broad / 2);
			out.push(turnedBox(`${name}_${back ? '' : 'edge_'}${++count}`, middle, [along, in_, cross(along, in_)], [length, broad, deep], (count % 2 ? 0 : 0.04) + (back ? 0 : 0.02)));
			at = [at[0] + Math.cos(angle) * length, at[1] + Math.sin(angle) * length];
		}
	});
	return out;
}
/** A box around its middle, along axes of its own. It lies on the axes of the model nearest to them, so that the angles stay small. */
function turnedBox(name: string, middle: Vec3, axes: Vec3[], size: number[], aside = 0): FormCube {
	const home: number[] = [], columns: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], whole: Vec3 = [1, 1, 1];
	axes.forEach((axis, i) => {
		const k = [0, 1, 2].filter((n) => !home.includes(n)).reduce((a, b) => (Math.abs(axis[b]) > Math.abs(axis[a]) + 1e-6 ? b : a));
		home.push(k);
		columns[k] = (axis[k] < 0 ? axis.map((v) => -v) : axis) as Vec3;
		whole[k] = size[i];
	});
	const shift = home[2], rotation = anglesOf(columns).map((v) => (Math.abs(v) < 0.8 ? 0 : Math.round(v * 2) / 2)) as Vec3, pivot = middle.map((v) => Math.round(v * 20) / 20) as Vec3;
	return { name, frame: { pivot, rotation }, box: { from: pivot.map((v, k) => Math.round((v - whole[k] / 2 + (k === shift ? aside : 0)) * 100) / 100) as Vec3, size: whole } };
}

/** Something turned on a lathe, a knob or an onion: square slabs on one axis, as wide as it is there. */
function knob(volume: Volume, cells: number[], shape: Shape, { name, detail, turning, root, middle, pieces }: FormOptions): FormCube[] | null {
	const points = cells.map((i) => pointOf(volume, i)), out = root ? sub(shape.mean, root) : shape.axes[0];
	const long = settle(unit(out), turning, 8), at = points.map((p) => dot(sub(p, shape.mean), long)), half = 0.5 / volume.res;
	const low = Math.min(...at) - half, length = Math.max(...at) + half - low;
	if (length < 3 || turning.singleAxis || detail === 'plain') return null;
	const base = unit(sub([1, 0, 0], long.map((v) => v * long[0]) as Vec3)), third = cross(long, base);
	const total = Math.max(2, Math.round(length)), radius = Array.from({ length: total }, (_, k) => {
		const own = points.filter((_, i) => at[i] >= low + k && at[i] < low + k + 1);
		return Math.sqrt(own.length / volume.res ** 3);
	});
	// Slabs of the same width are one. The widest one stands out, that is what makes it a knob.
	const widths = radius.map((v) => Math.max(1, Math.round(v * 1.1))), slabs: { from: number; to: number; wide: number }[] = [];
	widths.forEach((wide, k) => {
		const last = slabs.at(-1);
		if (last && last.wide === wide) last.to = k + 1;
		else slabs.push({ from: k, to: k + 1, wide });
	});
	// A neck thinner than what it sits on would vanish in the grip.
	if (slabs.length > 2 && slabs[0].wide < slabs[1].wide && slabs[0].to - slabs[0].from < 2) (slabs[1].from = slabs[0].from), slabs.shift();
	const most = pieces ?? { plain: 1, standard: 2, detailed: 3, showpiece: 5 }[detail];
	while (slabs.length > most) {
		const k = slabs.slice(1).map((_, i) => i).reduce((a, b) => (Math.abs(slabs[b + 1].wide - slabs[b].wide) * 10 + slabs[b + 1].to - slabs[b].from < Math.abs(slabs[a + 1].wide - slabs[a].wide) * 10 + slabs[a + 1].to - slabs[a].from ? b : a));
		const [a, b] = [slabs[k], slabs[k + 1]];
		slabs.splice(k, 2, { from: a.from, to: b.to, wide: b.to - b.from > a.to - a.from ? b.wide : a.to - a.from > b.to - b.from ? a.wide : Math.max(a.wide, b.wide) });
	}
	if (slabs.length < 2) return null;
	return slabs.map(({ from, to, wide }, k) => {
		const centre = add(shape.mean, long, low + (from + to) / 2).map((v, i) => (i === 0 && middle !== null ? middle : v)) as Vec3;
		return turnedBox(`${name}_${k + 1}`, centre, [long, base, third], [to - from, wide, wide]);
	});
}

/** What a hand holds: a slim core with rings of leather around it. */
function grip(volume: Volume, cells: number[], shape: Shape, { name, detail, turning, middle, pieces }: FormOptions): FormCube[] | null {
	const long = settle(shape.axes[0], turning, 5), points = cells.map((i) => pointOf(volume, i)), at = points.map((p) => dot(sub(p, shape.mean), long));
	const [low, high] = [Math.min(...at) - 0.5 / volume.res, Math.max(...at) + 0.5 / volume.res], length = Math.round(high - low);
	if (length < 5 || length > 60 || detail === 'plain' || detail === 'standard' || turning.singleAxis) return null;
	// Straight, or it would have been bent for a reason.
	const second = settle(unit(sub(shape.axes[1], long.map((v) => v * dot(shape.axes[1], long)) as Vec3)), turning, 0), base = Math.abs(long[0]) < 0.3 ? unit(sub([1, 0, 0], long.map((v) => v * long[0]) as Vec3)) : second, third = cross(long, base);
	const spread = (axis: Vec3) => {
		const list = points.map((p) => dot(sub(p, shape.mean), axis)).sort((a, b) => a - b);
		return list[Math.floor(list.length * 0.97)] - list[Math.floor(list.length * 0.03)] + 1 / volume.res;
	};
	const thick = Math.max(3, Math.round((spread(base) + spread(third)) / 2 + 0.5)), core = thick - 1, rings = Math.max(2, Math.min(12, pieces ? pieces - 1 : Math.round(length / (detail === 'showpiece' ? 2.4 : 3.4))));
	const place = (u: number): Vec3 => add(shape.mean, long, u).map((v, k) => (k === 0 && middle !== null ? middle : v)) as Vec3, step = length / rings, high1 = Math.max(1, Math.floor(step - 0.9));
	const out = [turnedBox(`${name}_core`, place((low + high) / 2), [long, base, third], [length, core, core])];
	for (let k = 0; k < rings; k++) out.push(turnedBox(`${name}_wrap_${k + 1}`, place(low + (k + 0.5) * step), [long, base, third], [high1, thick, thick]));
	return out;
}

/**
 * A leg that stands: thigh, shank and foot as straight boxes on top of each other, each as deep and as far to the front as the
 * file has it there. That is how legs are built in Minecraft, and nothing can come apart.
 */
function leg(volume: Volume, cells: number[], shape: Shape, { name, detail, pieces }: FormOptions): FormCube[] | null {
	const low = Math.round(shape.min[1]), high = Math.round(shape.max[1]), tall = high - low, half = 0.5 / volume.res;
	if (tall < 4 || tall < 0.62 * shape.extent[0]) return null;
	const rows: { x: number[]; z: number[] }[] = Array.from({ length: tall }, () => ({ x: [], z: [] }));
	for (const i of cells) {
		const [x, y, z] = pointOf(volume, i), own = rows[Math.max(0, Math.min(tall - 1, Math.floor(y - low)))];
		own.x.push(x);
		own.z.push(z);
	}
	if (rows.some(({ x }) => !x.length)) return null;
	const range = (list: number[]) => {
		const own = list.slice().sort((a, b) => a - b);
		return [own[Math.floor(own.length * 0.04)] - half, own[Math.ceil(own.length * 0.96) - 1] + half];
	};
	const spans = rows.map(({ x, z }) => ({ x: range(x), z: range(z) })), mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
	/** How badly one box would fit the rows from a to b. */
	const cost = (a: number, b: number) => {
		const own = spans.slice(a, b), [x0, x1, z0, z1] = [own.map(({ x }) => x[0]), own.map(({ x }) => x[1]), own.map(({ z }) => z[0]), own.map(({ z }) => z[1])].map((list) => [list, mean(list)] as const);
		return own.reduce((sum, _, i) => sum + 0.5 * (Math.abs(x0[0][i] - x0[1]) + Math.abs(x1[0][i] - x1[1])) + Math.abs(z0[0][i] - z0[1]) + Math.abs(z1[0][i] - z1[1]), 0);
	};
	const most = Math.min(pieces ?? { plain: 1, standard: 2, detailed: 3, showpiece: 4 }[detail], Math.floor(tall / 2)), dear = pieces ? 0.2 : { plain: 9, standard: 5, detailed: 3, showpiece: 2 }[detail];
	// The best way to cut it, from the sole up.
	const best: { cost: number; cuts: number[] }[][] = [[{ cost: 0, cuts: [0] }]];
	for (let k = 1; k <= most; k++) {
		best[k] = [];
		for (let b = 1; b <= tall; b++) for (let a = 0; a < b; a++) {
			const before = best[k - 1][a];
			// Only the foot may be one pixel high.
			if (!before || (b - a < Math.min(3, tall / 3) && a > 0)) continue;
			const sum = before.cost + cost(a, b) + dear;
			if (sum < (best[k][b]?.cost ?? Infinity)) best[k][b] = { cost: sum, cuts: [...before.cuts, b] };
		}
	}
	const { cuts } = best.slice(1).map((one) => one[tall]).filter(Boolean).reduce((a, b) => (b.cost < a.cost ? b : a));
	const out: FormCube[] = [], words = ({ 1: [''], 2: ['shank', 'thigh'], 3: ['foot', 'shank', 'thigh'], 4: ['foot', 'hock', 'shank', 'thigh'] } as Record<number, string[]>)[cuts.length - 1];
	const middle = mean(spans.map(({ x }) => (x[0] + x[1]) / 2));
	let above: { from: number; to: number } | null = null, wide = Infinity, deep = Infinity;
	for (let k = cuts.length - 2; k >= 0; k--) {
		const own = spans.slice(cuts[k], cuts[k + 1]), foot = k === 0 && cuts.length > 2, [x0, x1, z0, z1] = [own.map(({ x }) => x[0]), own.map(({ x }) => x[1]), own.map(({ z }) => z[0]), own.map(({ z }) => z[1])].map(mean);
		const width = Math.max(2, foot ? Math.round(x1 - x0) : Math.min(wide, Math.round(x1 - x0))), depth = Math.max(2, foot ? Math.round(z1 - z0) : Math.min(deep, Math.round(z1 - z0)));
		[wide, deep] = [width, depth];
		let from = Math.round(((z0 + z1) / 2 - depth / 2) * 2) / 2;
		// One stands on the other: they share two pixels at least.
		if (above) from = Math.max(above.from + Math.min(2, depth) - depth, Math.min(above.to - Math.min(2, depth), from));
		above = { from, to: from + depth };
		const x = Math.round(((k === cuts.length - 2 ? (x0 + x1) / 2 : middle) - width / 2) * 2) / 2;
		out.push({ name: words?.[k] ? `${name}_${words[k]}` : `${name}_${cuts.length - 1 - k}`, frame: { pivot: [0, 0, 0], rotation: [0, 0, 0] }, box: { from: [x, low + cuts[k], from], size: [width, cuts[k + 1] - cuts[k], depth] } });
	}
	return out;
}

/** Horns, tails and legs: straight pieces along the middle line, each no thicker than the one before. */
function row(volume: Volume, cells: number[], shape: Shape, options: FormOptions): FormCube[] | null {
	const { role, name, detail, turning, root, middle, floor } = options, half = 0.5 / volume.res;
	let own = cells, foot: FormCube | null = null;
	const on = (box: Box): FormCube => ({ name: `${name}_foot`, frame: { pivot: [0, 0, 0], rotation: [0, 0, 0] }, box });
	if (role === 'limb' && floor !== undefined && detail !== 'plain' && shape.min[1] < floor + 1) {
		const extent = (from: number, to: number) => {
			const list = cells.map((i) => pointOf(volume, i)).filter((p) => p[1] >= from && p[1] < to), out = [0, 2].map((k) => [Math.min(...list.map((p) => p[k])) - half, Math.max(...list.map((p) => p[k])) + half]);
			return list.length > 3 ? out : null;
		};
		const low = extent(floor - 1, floor + 1), above = extent(floor + 2.5, floor + 4.5);
		// Toes reach further to the front than the leg above them.
		if (low && above && above[1][0] - low[1][0] >= 0.8) {
			const high = shape.max[1] - floor > 14 ? 2 : 1, wide = Math.max(2, Math.round(low[0][1] - low[0][0])), deep = Math.max(2, Math.round(low[1][1] - low[1][0]));
			const x = Math.round(((low[0][0] + low[0][1]) / 2) * 2 - wide) / 2;
			foot = on({ from: [x, floor, Math.round(low[1][0] * 2) / 2], size: [wide, high, deep] });
			own = cells.filter((i) => pointOf(volume, i)[1] >= floor + high - 0.01);
		}
	}
	if (own.length < 8) return null;
	const from = role === 'limb' ? ([shape.mean[0], shape.max[1], shape.mean[2]] as Vec3) : root, line = middleLine(volume, own, from, shape);
	if (role === 'limb' && shape.max[1] - shape.min[1] > 0.7 * shape.extent[0]) {
		// A leg is read from the top down, whatever the shoulder does sideways.
		const slices: { sum: Vec3; count: number }[] = [];
		for (const i of own) {
			const p = pointOf(volume, i), slice = (slices[Math.floor(shape.max[1] - p[1])] ??= { sum: [0, 0, 0], count: 0 });
			slice.sum = add(slice.sum, p);
			slice.count++;
		}
		line.splice(0, line.length, ...slices.filter((slice) => slice?.count).map(({ sum, count }) => ({ at: sum.map((v) => v / count) as Vec3, area: count / volume.res ** 3 })));
	}
	if (line.length < 3) return null;
	let points = line.map(({ at }, i) => {
		const near = line.slice(Math.max(0, i - 1), i + 2);
		return at.map((_, k) => near.reduce((sum, one) => sum + one.at[k], 0) / near.length) as Vec3;
	});
	points[0] = line[0].at;
	points[points.length - 1] = line.at(-1)!.at;
	const total = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(...sub(p, points[i])), 0), leaning = Math.abs(points.at(-1)![0] - points[0][0]);
	if (middle !== null) points = points.map(([, y, z]) => [middle, y, z]);
	else if (role === 'limb' && leaning < 0.3 * total) {
		const x = points.reduce((sum, p) => sum + p[0], 0) / points.length;
		points = points.map(([, y, z]) => [x, y, z]);
	}
	const thick = Math.sqrt(Math.max(1, median(line.map(({ area }) => area)))), most = options.pieces ?? PIECES[role as 'horn'][detail];
	const cuts = corners(points, Math.max(0.5, thick * 0.18), most, Math.max(2, thick * 0.8));
	// What gets thinner needs a second piece even when it is straight.
	const areas = line.map(({ area }) => area), slim = role !== 'limb' && median(areas.slice(Math.floor(areas.length * 0.85))) < 0.45 * median(areas) ? 1 : 0;
	while (cuts.length - 1 < Math.min(most, role === 'limb' ? 1 : Math.max(2, slim + Math.round(total / (role === 'tail' ? Math.max(3.4, thick * (detail === 'showpiece' ? 0.55 : 0.75)) : Math.max(5, thick * 2.2)))))) {
		const k = cuts.slice(1).map((_, i) => i).reduce((a, b) => (cuts[b + 1] - cuts[b] > cuts[a + 1] - cuts[a] ? b : a));
		if (cuts[k + 1] - cuts[k] < (role === 'tail' ? 2 : 4)) break;
		cuts.splice(k + 1, 0, (cuts[k] + cuts[k + 1]) >> 1);
	}
	const nodes = cuts.map((i) => points[i]);
	// The line ends in the middle of the last slice.
	const lengths = nodes.slice(1).map((p, i) => Math.hypot(...sub(p, nodes[i])));
	const first = unit(sub(nodes[1], nodes[0])), last = nodes.at(-1)!;
	let t = settle(first, turning, role === 'limb' ? 12 : 6);
	if (Math.abs(t[0]) < 1e-6 && !turning.angles) {
		const lean = Math.round(Math.atan2(t[2], t[1]) * DEGREES / 2.5) * 2.5 / DEGREES;
		t = [0, Math.cos(lean), Math.sin(lean)];
	}
	// The plane it bends in: across the largest turn.
	let n = nodes.slice(2).map((p) => sub(p, add(nodes[0], t, dot(sub(p, nodes[0]), t)))).reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) ? b : a), [0, 0, 0] as Vec3);
	if (Math.hypot(...n) < 0.3) {
		const spare = shape.axes.map((axis) => sub(axis, t.map((v) => v * dot(axis, t)) as Vec3)).reduce((a, b) => (Math.hypot(...b) > Math.hypot(...a) + 0.05 ? b : a));
		n = middle !== null || role === 'limb' ? (Math.abs(t[1]) > 0.7 ? [0, 0, -1] : [0, 1, 0]) : spare;
	}
	n = settle(unit(sub(n, t.map((v) => v * dot(n, t)) as Vec3)), turning, 10);
	if (Math.abs(dot(n, t)) > 0.95) return null;
	n = unit(sub(n, t.map((v) => v * dot(n, t)) as Vec3));
	const w = cross(t, n), off = Math.max(...nodes.map((p) => Math.abs(dot(sub(p, nodes[0]), w))));
	if (off > Math.max(1.6, total * 0.14)) return null;
	// Every cell to its piece, then how wide and how deep the piece is.
	const spans = nodes.slice(1).map((): [number[], number[]] => [[], []]), ways = nodes.slice(1).map((p, i) => unit(sub(p, nodes[i])));
	let end = 0;
	for (const i of own) {
		const p = pointOf(volume, i);
		let k = 0, near = Infinity;
		ways.forEach((way, j) => {
			const u = Math.max(0, Math.min(lengths[j], dot(sub(p, nodes[j]), way))), d = Math.hypot(...sub(p, add(nodes[j], way, u)));
			if (d < near) (near = d), (k = j);
		});
		const v = sub(p, nodes[k]), up = cross(w, ways[k]);
		spans[k][0].push(dot(v, w));
		spans[k][1].push(dot(v, up));
		if (k === ways.length - 1) end = Math.max(end, dot(sub(p, last), ways[k]) + half);
	}
	const size = (list: number[]) => {
		list.sort((a, b) => a - b);
		return list.length ? (list[Math.floor(list.length * 0.95)] - list[Math.floor(list.length * 0.05)]) * 1.04 + 2 * half : 1;
	};
	let [width, depth] = [Infinity, Infinity], angle = 0;
	const turn = (v: Vec3) => Math.atan2(dot(v, n), dot(v, t)) * DEGREES, segments = ways.map((way, k) => {
		// A horn only gets thinner. A bushy tail does not, and a leg of one pixel is a wire.
		const least = role === 'limb' ? 2 : 1, [w1, d1] = [Math.max(least, Math.round(size(spans[k][0]))), Math.max(least, Math.round(size(spans[k][1])))];
		[width, depth] = role === 'tail' ? [w1, d1] : [Math.min(width, w1), Math.min(depth, d1)];
		let to = Math.round(turn(way) / 2.5) * 2.5;
		if (role === 'limb' && Math.abs(to) < 12) to = 0;
		const bend = to - angle;
		angle = to;
		return { length: Math.max(1, Math.round(lengths[k] + (k === ways.length - 1 ? end : 0) + (k ? 0 : 0.8))), bend, width, depth };
	});
	if (segments.some(({ bend }) => Math.abs(bend) > 90)) return null;
	// A shoulder that reaches sideways into the body is no thigh.
	if (role === 'limb' && segments.length > 1 && segments.some(({ bend }) => Math.abs(bend) > 50)) return row(volume, cells, shape, { ...options, pieces: segments.length - 1 });
	// Two pieces that differ in nothing are one.
	for (let k = segments.length - 1; k > 0; k--) if (!segments[k].bend && segments[k].width === segments[k - 1].width && segments[k].depth === segments[k - 1].depth) (segments[k - 1].length += segments[k].length), segments.splice(k, 1);
	const at = add(nodes[0], t, -0.8), odd = (v: number, s: number) => Math.round(v - s / 2) + s / 2;
	const [k] = [0, 1, 2].filter((axis) => Math.abs(w[axis]) > 0.99);
	for (const axis of [0, 1, 2]) if (axis !== k) at[axis] = Math.round(at[axis] * 2) / 2;
	if (k !== undefined) at[k] = k === 0 && middle !== null ? middle : odd(at[k], segments[0].width);
	const cubes = build({ name, at, direction: t, toward: n, edge: 'center', segments }, turning);
	if (!cubes) return null;
	if (middle !== null && segments.some(({ width: v }, i) => i && (v - segments[0].width) % 2)) for (const { box, frame } of cubes) if (Math.abs(box.from[0] + box.size[0] / 2 - middle) > 0.06 && !frame.rotation[1] && !frame.rotation[2]) box.from[0] = middle - box.size[0] / 2;
	if (foot) cubes.push(foot);
	return cubes;
}

/** A body that lies along z in two or three blocks: chest, belly, hips. Null when one block says it all. */
export function torso(volume: Volume, cells: number[], shape: Shape, middle: number, blocks: number): Box[] | null {
	const [height, length] = [shape.max[1] - shape.min[1], shape.max[2] - shape.min[2]], low = Math.round(shape.min[2]);
	if (length < 1.25 * height || length < 10) return null;
	const slices: { x: number[]; y: number[] }[] = [];
	for (const i of cells) {
		const p = pointOf(volume, i), slice = (slices[Math.max(0, Math.floor(p[2] - low))] ??= { x: [], y: [] });
		slice.x.push(Math.abs(p[0] - middle));
		slice.y.push(p[1]);
	}
	const at = (list: number[], q: number) => list[Math.min(list.length - 1, Math.floor(list.length * q))], half = 0.5 / volume.res;
	const all = Array.from({ length: slices.length }, (_, k) => {
		const slice = slices[k];
		if (!slice || slice.x.length < 4) return null;
		for (const list of [slice.x, slice.y]) list.sort((a, b) => a - b);
		return [at(slice.x, 0.93) + half, at(slice.y, 0.04) - half, at(slice.y, 0.96) + half];
	});
	// Thin ends are no block of their own.
	const tall = Math.max(...all.map((v) => (v ? v[2] - v[1] : 0)));
	let [from, to] = [0, all.length];
	while (from < to && (!all[from] || all[from]![2] - all[from]![1] < 0.45 * tall)) from++;
	while (to > from && (!all[to - 1] || all[to - 1]![2] - all[to - 1]![1] < 0.45 * tall)) to--;
	const fit = (a: number, b: number) => {
		const list = all.slice(a, b).filter((v): v is number[] => !!v), mean = [0, 1, 2].map((k) => list.reduce((sum, v) => sum + v[k], 0) / (list.length || 1));
		return { mean, cost: list.reduce((sum, v) => sum + v.reduce((s, x, k) => s + (x - mean[k]) ** 2, 0), 0) };
	};
	let best: number[] = [from, to], least = fit(from, to).cost;
	const least1 = Math.max(4, Math.round((to - from) * 0.22));
	for (let a = from + least1; a <= to - least1; a++) {
		const two = fit(from, a).cost + fit(a, to).cost + 3;
		if (two < least) [least, best] = [two, [from, a, to]];
		if (blocks > 2) for (let b = a + least1; b <= to - least1; b++) {
			const three = fit(from, a).cost + fit(a, b).cost + fit(b, to).cost + 6;
			if (three < least) [least, best] = [three, [from, a, b, to]];
		}
	}
	if (best.length < 3) return null;
	const wide = Math.round(fit(from, to).mean[0] * 2) % 2;
	const out = best.slice(1).map((end, k): Box => {
		const [x, y0, y1] = fit(best[k], end).mean, w = Math.max(2, 2 * Math.round((x * 2 - wide) / 2) + wide), bottom = Math.round(y0 * 2) / 2, h = Math.max(1, Math.round(y1 - bottom));
		return { from: [middle - w / 2, bottom, low + best[k]], size: [w, h, end - best[k]] };
	});
	// The larger one reaches a pixel into its neighbour. What does not differ was no block.
	if (out.slice(1).every(({ size, from: at }, k) => size[0] === out[k].size[0] && size[1] === out[k].size[1] && at[1] === out[k].from[1])) return null;
	return out;
}
