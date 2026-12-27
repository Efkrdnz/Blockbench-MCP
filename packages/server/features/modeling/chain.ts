import { IDENTITY, multiply, rotation as rotate, ToolError, type Matrix, type Vec3 } from '@bbmcp/contract';
import type { BuildInput } from './schema.ts';
import type { Limits, Snaps } from './snap.ts';
import { map3, round, SIDE, tidy, type Side } from './space.ts';

type ChainInput = BuildInput['chain'][number];
/** Two boxes of equal width flicker where they overlap, so in every bend one is a hair smaller than the other. */
const HAIR = 0.05;

interface Segment {
	name: string;
	/** Whole pixels: along the curve, across it, and thick in the plane of the curve. */
	length: number;
	width: number;
	depth: number;
	/** Degrees towards `toward`: against the segment before, and against the start. */
	bend: number;
	angle: number;
	/** How much smaller it is drawn, on every side. */
	hair: number;
	/** Reach of the drawn box from the running line, away from `toward` and towards it. */
	low: number;
	high: number;
	/** Hidden inside the segment before, and inside the one after. */
	back: number;
	ahead: number;
}
/** A point in the plane of the curve: along the start direction, and towards `toward`. */
type Flat = [number, number];
const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180), sin = (degrees: number) => Math.sin((degrees * Math.PI) / 180);
const turned = ([u, v]: Flat, degrees: number): Flat => [u * cos(degrees) - v * sin(degrees), u * sin(degrees) + v * cos(degrees)];
/** What a segment shows of its own length. */
const shown = (s: Segment) => s.length - 2 * s.hair - s.back - s.ahead;

/**
 * A bend opens a wedge on its outside. `a` and `b` say how far both segments reach on that side. Either their edges meet in
 * one corner, or the thinner one starts just deep enough inside the thicker one. Anything more would stick out.
 */
export function closeBend(a: number, b: number, bend: number): { ahead: number; back: number } {
	const s = sin(Math.abs(bend)), c = cos(Math.abs(bend));
	if (s < 1e-6) return { ahead: 0, back: 0 };
	if (b < a * c) return { ahead: 0, back: (b * s) / c };
	if (a < b * c) return { ahead: (a * s) / c, back: 0 };
	return { ahead: (b - a * c) / s, back: (a - b * c) / s };
}

/** Works out a bent, tapering row of boxes as ordinary bones and cubes. */
export function planChain(input: ChainInput, limits: Limits, order: 'XYZ' | 'ZYX', snaps: Snaps): Pick<BuildInput, 'bones' | 'cubes'> & { lines: string[] } {
	const { name } = input, lines: string[] = [];
	const boned = !!input.bones && limits.bones;
	if (input.bones && !boned) lines.push(`${name}: nothing can move in ${limits.label}, so the segments are cubes without bones.`);

	// The curve lies in one plane: t runs along it, n points to where it bends, w goes across.
	const aligned = limits.singleAxis || !!limits.angles;
	const t = heading(name, 'direction', input.direction, aligned, limits), aim = heading(name, 'toward', input.toward, aligned, limits);
	const n = unit(map3((i) => aim[i] - t[i] * dot(aim, t)));
	if (!n) throw new ToolError('BAD_INPUT', `${name}: a chain cannot bend towards its own direction.`, 'Set `toward` to a side it can bend to, e.g. direction front, toward top.');

	const step = limits.angles ? Math.min(...limits.angles.filter((v) => v > 0)) : 0;
	const segments = measure(input, step, input.edge ?? (boned ? 'center' : 'outer'), snaps);
	connect(segments, boned, snaps);
	let asked = 0;
	const wanted = segments.map((_s, i) => round((asked += input.segments[i].bend ?? 0)));
	if (segments.some(({ angle }, i) => Math.abs(angle - wanted[i]) > 0.01)) {
		lines.push(`${name}: cubes turn in steps of ${step} degrees here. The segments point ${segments.map(({ angle }) => angle).join(', ')} degrees away from \`direction\`, asked ${wanted.join(', ')}.`);
	}

	// Before it is turned, a box lies along the axes nearest to the start. That keeps angles small and pictures upright.
	const T = nearest(t), N = nearest(n, T), W = cross(T, N);
	const tilt = multiply(columns(t, n, cross(t, n)), transpose(columns(T, N, W)));
	const about = (degrees: number) => rotate(map3((i) => W[i] * degrees), order);
	const between = (origin: Vec3, right: Vec3, up: Vec3, [u, v]: Flat): Vec3 => map3((i) => origin[i] + right[i] * u + up[i] * v);

	const start = turned([0, (segments[0].low - segments[0].high) / 2], segments[0].angle);
	let line: Flat = start, straight = 0;
	const out = { bones: [] as BuildInput['bones'], cubes: [] as BuildInput['cubes'], lines };
	segments.forEach((s, i) => {
		// Where cubes turn by 45 degrees at most, a steeper one lies down and turns by the rest.
		const quarter = step ? Math.round((s.angle - Math.sign(s.angle) * 0.01) / 90) * 90 : 0;
		const joint = tidy(boned ? between(between(input.at, t, n, start), T, N, [straight, 0]) : between(input.at, t, n, line));
		const [near, far] = [[-s.back, -s.low], [s.length - s.back, s.depth - s.low]].map(([u, v], side) => {
			const [x, y] = turned([u - s.hair, v - s.hair], quarter);
			return map3((k) => joint[k] + T[k] * x + N[k] * y + W[k] * (side - 0.5) * s.width);
		});
		const from = map3((k) => Math.min(near[k], far[k])), size = map3((k) => Math.round(Math.abs(near[k] - far[k])));
		const rotation = tidy(euler(multiply(boned && i ? IDENTITY : tilt, about((boned ? s.bend : s.angle) - quarter)), order));
		const twin = input.mirror ? { mirror: true } : {};
		if (boned) out.bones.push({ name: s.name, parent: i ? segments[i - 1].name : input.bone, pivot: joint, rotation, ...(i ? {} : twin) });
		out.cubes.push({ name: s.name, bone: boned ? s.name : input.bone, from: tidy(from), size, pivot: joint, ...(boned ? {} : { rotation, ...twin }), ...(s.hair ? { inflate: -s.hair } : {}) });
		const [u, v] = turned([shown(s), 0], s.angle);
		line = [line[0] + u, line[1] + v];
		straight += shown(s);
	});

	const last = segments[segments.length - 1], [u, v] = turned([0, (last.high - last.low) / 2], last.angle);
	lines.push(`${name}: ${segments.length} segments, tip at ${between(input.at, t, n, [line[0] + u, line[1] + v]).map((value) => round(value, 0.1)).join(', ')}${last.angle ? `, bent ${round(last.angle, 0.1)} degrees in all` : ''}.`, ...poking(segments));
	return out;
}

function measure({ name, segments, taper }: ChainInput, step: number, edge: 'outer' | 'center' | 'inner', snaps: Snaps): Segment[] {
	const out: Segment[] = [];
	const square = !segments.some((item) => item.depth);
	let asked = 0;
	segments.forEach((item, i) => {
		const before = out[i - 1];
		if (!before && !item.width) throw new ToolError('BAD_INPUT', `${name}: the first segment needs a width.`);
		const label = item.name ?? (segments.length > 1 ? `${name}_${i + 1}` : name);
		const whole = (field: string, value: number) => {
			const got = Math.max(1, Math.round(value));
			if (got !== value) snaps.note(label, field, value, got);
			return got;
		};
		const width = whole('width', item.width ?? Math.max(1, (before?.width ?? 1) - taper)), depth = whole('depth', item.depth ?? (before && !square ? Math.max(1, before.depth - taper) : width));
		asked += item.bend ?? 0;
		const angle = step ? Math.round(asked / step) * step : round(asked);
		const bend = round(angle - (before?.angle ?? 0));
		let hair = 0;
		if (before && before.width === width) hair = bend ? ((Math.round(before.hair / HAIR) + 1) % 3) * HAIR : before.hair;
		const thick = depth - 2 * hair, low = edge === 'outer' ? 0 : edge === 'inner' ? thick : thick / 2;
		out.push({ name: label, length: whole('length', item.length), width, depth, bend, angle, hair, low, high: thick - low, back: 0, ahead: 0 });
	});
	return out;
}

/** Pushes neighbours into each other as far as the bend between them needs it. */
function connect(segments: Segment[], moving: boolean, snaps: Snaps): void {
	segments.forEach((s, i) => {
		const before = segments[i - 1];
		if (!before) {
			// Whatever it grows from has a surface square to `direction`.
			s.back = Math.min(s.depth, ((s.low + s.high) / 2) * Math.abs(Math.tan((Math.min(80, Math.abs(s.bend)) * Math.PI) / 180)));
			return;
		}
		const [a, b] = s.bend < 0 ? [before.high, s.high] : [before.low, s.low];
		const { ahead, back } = closeBend(a, b, s.bend);
		before.ahead = ahead;
		s.back = back;
		// A joint that will move needs something in reserve, as long as it stays out of sight.
		const hidden = Math.min(before.width - s.width, before.low - s.low, before.high - s.high);
		if (moving && hidden > 0) s.back = Math.max(back, Math.min(1, s.bend ? (a - b * cos(s.bend)) / Math.abs(sin(s.bend)) : 1));
	});
	for (const s of segments) {
		const asked = s.length;
		while (shown(s) < 0.5) s.length++;
		if (s.length !== asked) snaps.note(s.name, 'length', asked, s.length);
	}
}

/** On the inside of a bend a corner of one box can come out behind a neighbour that is too short. */
function poking(segments: readonly Segment[]): string[] {
	const short: string[] = [];
	segments.forEach((s, i) => {
		const before = segments[i - 1];
		if (!before || !s.bend) return;
		const [a, b] = s.bend < 0 ? [before.low, s.low] : [before.high, s.high];
		const reach = before.ahead * cos(s.bend) + a * Math.abs(sin(s.bend)), depth = s.back * cos(s.bend) + b * Math.abs(sin(s.bend));
		const need = (box: Segment, by: number) => by > shown(box) + 0.05 && short.push(`${box.name} at least ${Math.ceil(box.length + by - shown(box))} long`);
		need(s, reach);
		if (i > 1) need(before, depth);
	});
	return short.length ? [`Too short for their bends, a corner of the neighbour comes out behind them. Make ${[...new Set(short)].join(', ')}, or bend less.`] : [];
}

function heading(name: string, field: string, value: Side | Vec3, aligned: boolean, limits: Limits): Vec3 {
	if (typeof value === 'string') return map3((i) => (i === SIDE[value].axis ? SIDE[value].sign : 0));
	const out = unit(value);
	if (!out) throw new ToolError('BAD_INPUT', `${name}: \`${field}\` is 0, 0, 0.`, 'Name a side, or give a vector such as [-1, 0, -2].');
	if (aligned && out.filter((v) => Math.abs(v) > 1e-6).length > 1) throw new ToolError('TARGET_LIMIT', `${name}: \`${field}\` is slanted. ${limits.label} turns a cube around one axis only.`, 'Use sides for direction and toward, and lean the start with the first bend.');
	return out;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 | null => (Math.hypot(...v) < 1e-6 ? null : map3((i) => v[i] / Math.hypot(...v)));
/** The axis a direction is closest to, leaving out the one that is taken. */
function nearest(v: Vec3, taken?: Vec3): Vec3 {
	const best = ([0, 1, 2] as const).filter((i) => !taken?.[i]).reduce((a, b) => (Math.abs(v[b]) > Math.abs(v[a]) + 1e-6 ? b : a));
	return map3((i) => (i === best ? Math.sign(v[i]) || 1 : 0));
}
const columns = (x: Vec3, y: Vec3, z: Vec3): Matrix => [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0];
const transpose = (m: Matrix): Matrix => [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0];
/** Back from a matrix to the three numbers Blockbench shows. */
export function euler(m: Matrix, order: 'XYZ' | 'ZYX'): Vec3 {
	const [x, y, z] = order === 'ZYX'
		? [Math.atan2(m[9], m[10]), Math.asin(Math.max(-1, Math.min(1, -m[8]))), Math.atan2(m[4], m[0])]
		: [Math.atan2(-m[6], m[10]), Math.asin(Math.max(-1, Math.min(1, m[2]))), Math.atan2(-m[1], m[0])];
	return [x, y, z].map((v) => (v * 180) / Math.PI) as Vec3;
}
