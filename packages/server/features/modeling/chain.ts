import { IDENTITY, multiply, rotation as rotate, ToolError, type Matrix, type Vec3 } from '@bbmcp/contract';
import { go, planBlade, type BladeBox, type Flat } from './blade.ts';
import { planSword, type SwordShape } from './sword.ts';
import type { BuildInput } from './schema.ts';
import { checkBounds, Snaps, type Limits } from './snap.ts';
import { map3, round, SIDE, tidy, type Side } from './space.ts';

type ChainInput = BuildInput['chain'][number];
export type ChainPlan = Pick<BuildInput, 'bones' | 'cubes'> & {
	lines: string[];
	/** Worth saying once per project. */
	hints: string[];
	/** The end it grows from: corners of its first cubes. */
	roots: { name: string; corners: Vec3[] }[];
};
/** Two boxes of equal width flicker where they overlap, so in every bend one sits a hair further to the side. Its size and the outline stay. */
const ASIDE = [0, 0.05, -0.05];

interface Segment {
	name: string;
	/** Whole pixels, or halves where the target has them: along the curve, across it, and thick in the plane of the curve. */
	length: number;
	width: number;
	depth: number;
	/** Degrees towards `toward`: against the segment before, and against the start. */
	bend: number;
	angle: number;
	/** Which step of ASIDE it takes. */
	aside: number;
	/** Reach of the box from the running line, away from `toward` and towards it. */
	low: number;
	high: number;
	/** Hidden inside the segment before, and inside the one after. */
	back: number;
	ahead: number;
}
const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180), sin = (degrees: number) => Math.sin((degrees * Math.PI) / 180);
const turned = ([u, v]: Flat, degrees: number): Flat => [u * cos(degrees) - v * sin(degrees), u * sin(degrees) + v * cos(degrees)];
/** What a segment shows of its own length. */
const shown = (s: Segment) => s.length - s.back - s.ahead;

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

/** Works out a bent, tapering row of boxes, or a blade, as ordinary bones and cubes. A blade that is too long is told what fits. */
export function planChain(input: ChainInput, limits: Limits, order: 'XYZ' | 'ZYX', snaps: Snaps): ChainPlan {
	const plan = drawChain(input, limits, order, snaps);
	// Box UV rounds half pixels down. One row has one kind of UV.
	if (plan.cubes.some(({ size }) => size.some((v) => Math.abs(v - Math.round(v)) > 1e-3))) for (const cube of plan.cubes) cube.box_uv = false;
	const { name, at, blade, sword } = input, asked = (blade ?? sword)?.length, { bounds } = limits;
	if (!asked || !bounds) return plan;
	const over = (cubes: ChainPlan['cubes']) => Math.max(...cubes.flatMap(({ from, size }) => map3((i) => Math.max(bounds.min[i] - from![i], from![i] + size[i] - bounds.max[i]))));
	const most = over(plan.cubes);
	if (most <= 1e-4) return plan;
	for (let length = Math.min(Math.ceil(asked) - 1, Math.ceil(asked - most + 1)), tries = 0; length >= (sword ? 8 : 4) && tries < 12; length--, tries++) {
		try {
			if (over(drawChain({ ...input, ...(sword ? { sword: { ...sword, length } } : { blade: { ...blade!, length } }) }, limits, order, new Snaps()).cubes) > 1e-4) continue;
		} catch { continue; }
		const [low, high] = [bounds.min[1], bounds.max[1]];
		throw new ToolError('TARGET_LIMIT', `${name}: ${asked} px from ${tidy(at).join(', ')} on end outside of what ${limits.label} can hold. The longest that fits there is ${length}.`, `Models reach from ${low} to ${high}. For a longer one start lower: the grip may go down to y ${low}, then the blade can start near y ${low + 10} and be ${high - low - 10} long.`);
	}
	return plan;
}
function drawChain(input: ChainInput, limits: Limits, order: 'XYZ' | 'ZYX', snaps: Snaps): ChainPlan {
	const { name, blade, sword } = input;
	if ([blade, sword, input.segments].filter(Boolean).length !== 1) throw new ToolError('BAD_INPUT', `${name}: a chain needs either \`segments\`, \`blade\` or \`sword\`.`);
	const out: ChainPlan = { bones: [], cubes: [], lines: [], hints: [], roots: [] };
	const stiff = !!(blade ?? sword), boned = !!input.bones && limits.bones && !stiff;
	if (input.bones && !boned) out.lines.push(stiff ? `${name}: a blade is stiff, so it has no bones of its own.` : `${name}: nothing can move in ${limits.label}, so the segments are cubes without bones.`);

	// The curve lies in one plane: t runs along it, n points to where it bends, w goes across.
	const aligned = limits.singleAxis || !!limits.angles;
	const t = heading(name, 'direction', input.direction, aligned, limits), aim = heading(name, 'toward', input.toward, aligned, limits);
	const n = unit(map3((i) => aim[i] - t[i] * dot(aim, t)));
	if (!n) throw new ToolError('BAD_INPUT', `${name}: a chain cannot bend towards its own direction.`, 'Set `toward` to a side it can bend to, e.g. direction front, toward top.');
	const step = limits.angles ? Math.min(...limits.angles.filter((v) => v > 0)) : 0;

	// Before it is turned, a box lies along the axes nearest to the start. That keeps angles small and pictures upright.
	const T = nearest(t), N = nearest(n, T), W = cross(T, N);
	const tilt = multiply(columns(t, n, cross(t, n)), transpose(columns(T, N, W)));
	const about = (degrees: number) => rotate(map3((i) => W[i] * degrees), order);
	const between = (origin: Vec3, right: Vec3, up: Vec3, [u, v]: Flat): Vec3 => map3((i) => origin[i] + right[i] * u + up[i] * v);
	const place = (at: Flat) => between(input.at, t, n, at);
	/** Where cubes turn by 45 degrees at most, a steeper one lies down and turns by the rest. */
	const lying = (angle: number) => (step ? Math.round((angle - Math.sign(angle) * 0.01) / 90) * 90 : 0);
	const box = (joint: Vec3, quarter: number, low: Flat, high: Flat, width: number, aside: number): { from: Vec3; size: Vec3 } => {
		const [near, far] = [low, high].map((corner, side) => {
			const [x, y] = turned(corner, quarter);
			return map3((k) => joint[k] + T[k] * x + N[k] * y + W[k] * ((side - 0.5) * width + aside));
		});
		return { from: tidy(map3((k) => Math.min(near[k], far[k]))), size: map3((k) => round(Math.abs(near[k] - far[k]), 0.5)) };
	};
	const across = cross(t, n);
	const root = (name: string, at: Flat, angle: number, back: number, low: number, high: number, width: number) => out.roots.push({
		name, corners: [low, high].flatMap((side) => [-0.5, 0.5].map((k) => { const [u, v] = turned([-back, side], angle), p = place([at[0] + u, at[1] + v]); return map3((i) => p[i] + across[i] * width * k); })),
	});
	const angles = (own: Matrix, degrees: number) => tidy(euler(multiply(own, about(degrees)), order));
	const twin = input.mirror ? { mirror: true } : {};
	const tip = (at: Flat, angle: number) => `tip at ${place(at).map((value) => round(value, 0.1)).join(', ')}${angle ? `, bent ${round(angle, 0.1)} degrees in all` : ''}.`;

	if (sword) {
		const { boxes, point, holes, lost } = planSword(shapeSword(name, sword, step, snaps)), count = { back: 0, edge: 0, tip: 0 };
		for (const { row, at, angle, length, low, high, thickness, shift } of boxes) {
			// Turning around its own middle a cube needs the least room, and the blade can be longest.
			const quarter = lying(angle), middle = go(at, angle, length / 2, (low + high) / 2), centre = tidy(place(middle)), wide = high - low;
			const label = `${name}_${row === 'back' ? '' : `${row}_`}${++count[row]}`;
			if (row === 'back' && count[row] === 1) root(label, at, angle, 0, low, high, thickness);
			out.cubes.push({ name: label, bone: input.bone, ...box(centre, quarter, [-length / 2, -wide / 2], [length / 2, wide / 2], thickness, shift), pivot: centre, rotation: angles(tilt, angle - quarter), ...twin });
		}
		out.lines.push(`${name}: ${boxes.length} cubes, ${count.back} for the back, ${count.edge} for the edge (${name}_edge_*) and ${count.tip} for the point (${name}_tip_*), ${tip(point, 0)}`);
		if (lost) out.lines.push(`${name}: ${lost} of the chips would sit in a joint or in the point and ${lost > 1 ? 'were' : 'was'} left out. Move \`at\` by a few pixels.`);
		if (holes) out.lines.push(`${name}: a gap of a few tenths of a pixel stays open near the point. A length or width 1 px different closes it.`);
		return out;
	}
	if (blade) {
		const boxes = shapeBlade(name, blade, step, limits.halves, snaps), count = { back: 0, edge: 0 };
		for (const { row, at, angle, length, low, high, thickness, shift } of boxes) {
			const quarter = lying(angle), joint = tidy(place(at));
			const label = `${name}_${row === 'edge' ? 'edge_' : ''}${++count[row]}`;
			if (count[row] === 1) root(label, at, angle, 0, low, high, thickness);
			out.cubes.push({ name: label, bone: input.bone, ...box(joint, quarter, [0, low], [length, high], thickness, shift), pivot: joint, rotation: angles(tilt, angle - quarter), ...twin });
		}
		const last = boxes.filter(({ row, low }) => row === 'back' && !low).at(-1)!, [u, v] = turned([last.length, last.high / 2], last.angle);
		out.lines.push(`${name}: ${boxes.length} cubes, ${count.back} along the back and ${count.edge} along the edge (${name}_edge_*), ${tip([last.at[0] + u, last.at[1] + v], last.angle)}`);
		return out;
	}

	const asked = input.segments!, segments = measure(input, asked, step, input.edge ?? (boned ? 'center' : 'outer'), limits.halves, snaps);
	connect(segments, boned, snaps);
	let sum = 0;
	const wanted = segments.map((_s, i) => round((sum += asked[i].bend ?? 0)));
	if (segments.some(({ angle }, i) => Math.abs(angle - wanted[i]) > 0.01)) {
		out.lines.push(`${name}: cubes turn in steps of ${step} degrees here. The segments point ${segments.map(({ angle }) => angle).join(', ')} degrees away from \`direction\`, asked ${wanted.join(', ')}.`);
	}
	const start = turned([0, (segments[0].low - segments[0].high) / 2], segments[0].angle);
	let line: Flat = start, straight = 0;
	if (!boned) root(segments[0].name, start, segments[0].angle, segments[0].back, -segments[0].low, segments[0].high, segments[0].width);
	segments.forEach((s, i) => {
		const quarter = lying(s.angle), joint = tidy(boned ? between(place(start), T, N, [straight, 0]) : place(line));
		const rotation = angles(boned && i ? IDENTITY : tilt, (boned ? s.bend : s.angle) - quarter);
		if (boned) out.bones.push({ name: s.name, parent: i ? segments[i - 1].name : input.bone, pivot: joint, rotation, ...(i ? {} : twin) });
		out.cubes.push({ name: s.name, bone: boned ? s.name : input.bone, ...box(joint, quarter, [-s.back, -s.low], [s.length - s.back, s.depth - s.low], s.width, ASIDE[s.aside]), pivot: joint, ...(boned ? {} : { rotation, ...twin }) });
		const [u, v] = turned([shown(s), 0], s.angle);
		line = [line[0] + u, line[1] + v];
		straight += shown(s);
	});

	const last = segments[segments.length - 1], [u, v] = turned([0, (last.high - last.low) / 2], last.angle);
	out.lines.push(`${name}: ${segments.length} segments, ${tip([line[0] + u, line[1] + v], last.angle)}`, ...poking(segments));
	if (!boned) out.hints.push(...steps(name, segments));
	return out;
}

function shapeSword(name: string, asked: NonNullable<ChainInput['sword']>, step: number, snaps: Snaps): SwordShape {
	const whole = (field: string, value: number, least = 1) => {
		const got = Math.max(least, Math.round(value));
		if (got !== value) snaps.note(name, `sword.${field}`, value, got);
		return got;
	};
	const { double, groove, curve } = asked, sides = double ? 2 : 1, back = groove ? 3 : 1;
	const width = whole('width', asked.width, double ? 3 : 2), wanted = whole('upper', asked.upper ?? width, double ? 3 : 2);
	// Without a bend to hide it in, 22.5 degrees make a shoulder like that of a bottle.
	const upper = step && !curve ? Math.max(width, wanted) : wanted, least = Math.min(width, upper);
	const ground = asked.edge === undefined ? Math.max(1, Math.min(Math.floor(least / (double ? 3 : 2)), Math.floor((least - back) / sides))) : whole('edge', asked.edge);
	if (least - ground * sides < back) throw new ToolError('BAD_INPUT', `${name}: ${least} px of width and ${ground} px of edge${double ? ' on both sides' : ''} leave ${Math.max(0, least - ground * sides)} px for the back${groove ? ', a groove needs 3' : ''}.`, 'Make it wider or the edge narrower.');
	if (upper !== wanted) snaps.note(name, 'sword.upper', wanted, upper);
	if (double && curve && upper !== width) throw new ToolError('BAD_INPUT', `${name}: with an edge on both sides a sword is either curved or changes its width.`, 'Leave out `curve`, `upper` or `double`.');
	// A long cut on a back that bends as well would undo the bend.
	const tip = double ? 'point' : curve ? 'slant' : (asked.tip ?? 'slant');
	if (asked.tip && asked.tip !== tip) snaps.note(name, 'sword.tip', asked.tip, tip);
	return {
		length: whole('length', asked.length), width, upper, ground, curve, double, groove, step, fine: asked.arc && !double, thickness: whole('thickness', asked.thickness), tip,
		chips: asked.chips.map((chip) => ({ at: chip.at, length: whole('chips.length', chip.length), depth: whole('chips.depth', chip.depth) })),
	};
}

/** How many bends, and how much each: the point needs them, the number of cubes grows with them. */
function bladeAngles(lean: number, bend: number, length: number, step: number): number[] {
	const unit = step || bend / Math.max(1, Math.round(bend / 22.5)), units = Math.round(bend / unit), bends = Math.min(units, length < 18 ? 3 : 4);
	// 90 degrees in three bends of 22.5, 45 and 22.5.
	return Array.from({ length: bends + 1 }, (_, i) => round(lean + (step ? Math.round((units * i) / bends) * unit : Math.round((bend * i) / bends))));
}
function shapeBlade(name: string, asked: NonNullable<ChainInput['blade']>, step: number, halves: boolean, snaps: Snaps): BladeBox[] {
	const take = (field: 'length' | 'thickness' | 'tip' | 'bend' | 'lean', unit: number, least = -Infinity) => {
		const got = unit ? Math.max(least, Math.round(asked[field] / unit) * unit) : asked[field];
		if (got !== asked[field]) snaps.note(name, `blade.${field}`, asked[field], got);
		return got;
	};
	const length = take('length', 1, 4), thickness = take('thickness', halves ? 0.5 : 1, 1), tip = take('tip', 1, 1), bend = take('bend', step, step), lean = take('lean', step), { width } = asked;
	for (const more of [0, 1, -1, 2, -2, 3]) {
		const boxes = planBlade({ length: length + more, width, thickness, tip, angles: bladeAngles(lean, bend, length, step) });
		if (!boxes) continue;
		if (more) snaps.note(name, 'blade.length', asked.length, length + more);
		return boxes;
	}
	// Numbers that do work, close to what was asked.
	const works = (l: number, w: number, b: number) => !!planBlade({ length: l, width: w, thickness, tip, angles: bladeAngles(lean, b, l, step) }), near: string[] = [];
	for (let l = length + 1; l <= length * 2.5; l++) if (works(l, width, bend)) { near.push(`length ${l}`); break; }
	for (let w = width - 0.5; w > tip; w -= 0.5) if (works(length, w, bend)) { near.push(`width ${w}`); break; }
	for (let b = bend + (step || 5); b <= 135; b += step || 5) if (works(length, width, b)) { near.push(`bend ${b}`); break; }
	throw new ToolError('BAD_INPUT', `${name}: a blade ${length} long cannot narrow from ${width} to ${tip} while it bends by ${bend} degrees.${near.length ? ` With everything else as it is, this works: ${near.join(', or ')}.` : ''}`, 'It narrows where the edge bends later than the back. Make it longer or less wide, or bend it more: with lean -22.5 and 22.5 more bend the point still looks the same way.');
}

/** A narrower segment leaves a ledge on the inner side of a gentle bend. */
function steps(name: string, segments: readonly Segment[]): string[] {
	const found = segments.flatMap((s, i) => {
		const before = segments[i - 1];
		if (!before || !s.bend) return [];
		const [a, b] = s.bend < 0 ? [before.low, s.low] : [before.high, s.high];
		const step = a * cos(s.bend) - before.ahead * Math.abs(sin(s.bend)) - b;
		return step > 0.25 ? [{ name: s.name, step }] : [];
	});
	return found.length ? [`${name}: its inner side has a step of up to ${round(Math.max(...found.map(({ step }) => step)), 0.1)} px at ${found.map((s) => s.name).join(', ')}. With \`blade\` instead of segments both outlines run on.`] : [];
}

function measure({ name, taper }: ChainInput, segments: NonNullable<ChainInput['segments']>, step: number, edge: 'outer' | 'center' | 'inner', halves: boolean, snaps: Snaps): Segment[] {
	const out: Segment[] = [];
	const square = !segments.some((item) => item.depth);
	let asked = 0;
	segments.forEach((item, i) => {
		const before = out[i - 1];
		if (!before && !item.width) throw new ToolError('BAD_INPUT', `${name}: the first segment needs a width.`);
		const label = item.name ?? (segments.length > 1 ? `${name}_${i + 1}` : name);
		const whole = (field: string, value: number) => {
			const got = Math.max(1, halves ? round(value, 0.5) : Math.round(value));
			if (got !== value) snaps.note(label, field, value, got);
			return got;
		};
		const width = whole('width', item.width ?? Math.max(1, (before?.width ?? 1) - taper)), depth = whole('depth', item.depth ?? (before && !square ? Math.max(1, before.depth - taper) : width));
		asked += item.bend ?? 0;
		const angle = step ? Math.round(asked / step) * step : round(asked);
		const bend = round(angle - (before?.angle ?? 0));
		const aside = before && before.width === width ? (before.aside + (bend ? 1 : 0)) % ASIDE.length : 0, low = edge === 'outer' ? 0 : edge === 'inner' ? depth : depth / 2;
		out.push({ name: label, length: whole('length', item.length), width, depth, bend, angle, aside, low, high: depth - low, back: 0, ahead: 0 });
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
