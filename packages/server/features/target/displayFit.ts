import { add, apply, multiply, rotation, scaling, translation, type Matrix, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { CHAIN, EYE } from '../../../plugin/features/target/stage.ts';
import type { DisplayJson } from './blockModel.ts';
import { snapshotQuads } from './quads.ts';

export type HoldStyle = 'handheld' | 'block';

/** GeckoLib draws its items 0.01 blocks higher. */
export const GECKO_LIFT = 0.16;
/** From model coordinates to the space that display values work in: 0 is the middle of the item. */
export const toItemSpace = (point: Vec3, centred: boolean): Vec3 => (centred ? [point[0], point[1] + GECKO_LIFT, point[2]] : [point[0] - 8, point[1] - 8, point[2] - 8]);

const place = (turn: Matrix, scale: number) => multiply(turn, scaling([scale, scale, scale]));
const tidy = (v: Vec3, step: number): Vec3 => v.map((value) => Math.round(value / step) * step).map((value) => Math.round(value * 1000) / 1000 || 0) as Vec3;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 => v.map((value) => value / Math.hypot(...v)) as Vec3;

/** Display angles (first z, then y, then x) of a rotation. */
export function anglesOf(m: Matrix): Vec3 {
	const degrees = (radians: number) => (radians * 180) / Math.PI;
	const y = Math.asin(Math.max(-1, Math.min(1, m[2])));
	// At a quarter turn x and z do the same: leave x alone, as vanilla does.
	const flat = Math.abs(m[2]) > 0.99999;
	const [x, z] = flat ? [0, Math.atan2(m[4], m[5])] : [Math.atan2(-m[6], m[10]), Math.atan2(-m[1], m[0])];
	const one = tidy([degrees(x), degrees(y), degrees(z)], 0.1);
	// Every turn can be written in two ways: take the one people can read.
	const other = tidy([one[0] - Math.sign(one[0] || 1) * 180, (one[1] < 0 ? -180 : 180) - one[1], one[2] - Math.sign(one[2] || 1) * 180], 0.1);
	const effort = (v: Vec3) => Math.abs(v[0]) + Math.abs(v[2]);
	return effort(other) < effort(one) ? other : one;
}

/**
 * How vanilla holds a sword or tool: values for a flat 16x16 picture whose blade points to the upper right and whose
 * grip lies around (3.5, 3.5). An axe has its edge on the upper left of that picture. From this follows where the fist is
 * and how any other model must be turned.
 */
const TOOL = {
	thirdperson_righthand: { rotation: [0, -90, 55], translation: [0, 4, 0.5], scale: 0.85 },
	firstperson_righthand: { rotation: [0, -90, 25], translation: [1.13, 3.2, 1.13], scale: 0.68 },
} as const;
const PICTURE_GRIP: Vec3 = [-4.5, -4.5, 0];
const PICTURE_ANGLE = 45;

/** Vanilla's values for a full block. */
const BLOCK: Record<string, { rotation: Vec3; translation: Vec3; scale: number }> = {
	gui: { rotation: [30, 225, 0], translation: [0, 0, 0], scale: 0.625 },
	ground: { rotation: [0, 0, 0], translation: [0, 3, 0], scale: 0.25 },
	fixed: { rotation: [0, 0, 0], translation: [0, 0, 0], scale: 0.5 },
	thirdperson_righthand: { rotation: [75, 45, 0], translation: [0, 2.5, 0], scale: 0.375 },
	firstperson_righthand: { rotation: [0, 45, 0], translation: [0, 0, 0], scale: 0.4 },
	firstperson_lefthand: { rotation: [0, 225, 0], translation: [0, 0, 0], scale: 0.4 },
};

export const SIDES = { north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] } as const satisfies Record<string, Vec3>;
export type Side = keyof typeof SIDES;

/** What of a model is the tip, what the edge, and where the fist closes. */
export interface Hold {
	/** Item space. */
	fist: Vec3;
	blade: Vec3;
	edge: Vec3;
	/** For the report. */
	points: Side;
	side: Side;
}

export interface HoldOptions {
	/** Where the fist closes, model coordinates. */
	grip?: Vec3;
	/** Side of the cutting edge, or of whatever goes first when it strikes. */
	edge?: Side;
	centred: boolean;
}

const pointsOf = (snapshot: Snapshot, centred: boolean) => snapshotQuads(snapshot).flatMap((quad) => quad.corners.map((corner) => toItemSpace(corner.at, centred)));

export function holdOf(snapshot: Snapshot, { grip, edge, centred }: HoldOptions): Hold {
	const points = pointsOf(snapshot, centred);
	const fist = toItemSpace(grip ?? lowestMiddle(snapshot), centred);
	const reach = (side: Side) => Math.max(...points.map((point) => dot(point, SIDES[side]))) - dot(fist, SIDES[side]);
	const names = Object.keys(SIDES) as Side[];
	const longest = names.reduce((best, side) => (reach(side) > reach(best) ? side : best));
	// A staff held in the middle still points up.
	const along = reach('up') >= 0.6 * reach(longest) ? 'up' : longest;

	// A blade modelled at a slant is taken as it lies. One that only curves is held by its straight grip.
	const top = Math.max(...points.map((point) => dot(point, SIDES[along])));
	const ends = points.filter((point) => dot(point, SIDES[along]) > top - 2);
	const slant = unit([0, 1, 2].map((axis) => ends.reduce((sum, point) => sum + point[axis], 0) / ends.length - fist[axis]) as Vec3);
	const blade: Vec3 = dot(slant, SIDES[along]) < Math.cos(Math.PI / 6) ? slant : [...SIDES[along]];

	const across = names.filter((side) => Math.abs(dot(blade, SIDES[side])) < 0.9);
	const width = (side: Side) => reach(side) + reach(names.find((other) => dot(SIDES[side], SIDES[other]) === -1)!);
	// The side that stands out furthest: the head of an axe, a hook, a spike. Even sides: west, where a vanilla picture has it.
	const side = edge ?? (['west', 'east', 'north', 'south', 'down', 'up'] as const).filter((s) => across.includes(s)).reduce((best, s) => (width(s) > width(best) + 0.5 || (width(s) > width(best) - 0.5 && reach(s) > reach(best) + 0.5) ? s : best));
	const lean = dot(SIDES[side], blade);
	const across90 = SIDES[side].map((v, i) => v - lean * blade[i]) as Vec3;
	return { fist, blade, edge: Math.hypot(...across90) > 0.1 ? unit(across90) : unit(cross(blade, [0.3, 0.2, 1])), points: along, side };
}

/** Turns the model like a vanilla picture turned upright: blade up, edge to the left. */
function upright({ blade, edge }: Hold): Matrix {
	const left = edge.map((v) => -v) as Vec3;
	const back = cross(left, blade);
	return [...left, 0, ...blade, 0, ...back, 0] as Matrix;
}

export interface FitOptions extends HoldOptions {
	style: HoldStyle;
	/** 1: one model pixel is as large as a pixel of a vanilla sword. */
	size: number;
	/** First person: degrees around the blade. More shows more of the flat side. */
	yaw?: number;
}

/** Display values worked out from the model's real size. Left-hand slots are left out on purpose: the game mirrors the right hand. */
export function fitDisplay(snapshot: Snapshot, options: FitOptions): Record<string, DisplayJson> {
	const { style, size, centred, yaw = 0 } = options;
	const points = pointsOf(snapshot, centred);
	/** Turned, then shrunk until it fits and moved to the middle. */
	const framed = (turn: Matrix, room: number, most: number, at: Vec3 = [0, 0, 0]): DisplayJson => {
		const turned = points.map((point) => apply(turn, point));
		const low = [0, 1, 2].map((axis) => Math.min(...turned.map((p) => p[axis]))), high = [0, 1, 2].map((axis) => Math.max(...turned.map((p) => p[axis])));
		const scale = Math.floor(Math.min(most, room / Math.max(high[0] - low[0], high[1] - low[1], 1)) * 100) / 100;
		return { rotation: anglesOf(turn), translation: tidy(low.map((v, axis) => at[axis] - ((v + high[axis]) / 2) * scale) as Vec3, 0.25), scale: [scale, scale, scale] };
	};

	if (style === 'block') {
		const out: Record<string, DisplayJson> = {};
		const reach = Math.max(...points.flat().map(Math.abs)) / 8;
		for (const [slot, values] of Object.entries(BLOCK)) {
			const scale = Math.round((values.scale / Math.max(1, reach)) * size * 1000) / 1000;
			out[slot] = { rotation: values.rotation, translation: values.translation, scale: [scale, scale, scale] };
		}
		if (reach > 1.001) out.gui = { ...framed(rotation([30, 225, 0], 'XYZ'), 15.5, 0.625), rotation: [30, 225, 0] };
		return out;
	}

	const hold = holdOf(snapshot, options);
	const model = upright(hold);
	/** `lean` and `turn` start from vanilla's pose; the fist stays where vanilla has it, but for `shift`. */
	const held = (slot: keyof typeof TOOL, lean = 0, turn = 0, shift = 0): DisplayJson => {
		const { rotation: [x, y, z], translation: move, scale } = TOOL[slot];
		const palm = add(apply(place(rotation([x, y, z], 'XYZ'), scale), PICTURE_GRIP), [move[0] - shift, move[1], move[2]]);
		const angles = anglesOf(multiply(multiply(rotation([x, y, z + PICTURE_ANGLE - 90 + lean], 'XYZ'), rotation([0, turn, 0])), model));
		const own = Math.round(scale * size * 1000) / 1000;
		const at = apply(place(rotation(angles, 'XYZ'), own), hold.fist);
		return { rotation: angles, translation: tidy(palm.map((v, i) => v - at[i]) as Vec3, 0.01), scale: [own, own, own] };
	};
	/** Vanilla lets the blade lean towards the eye. A longer or deeper model leaves the picture that way, so it leans back as far as it has to. */
	const first = [0, 2, 4, 6, 8, 10].flatMap((shift) => Array.from({ length: 14 }, (_, i) => ({ shift, lean: i * 5 }))).map(({ shift, lean }) => {
		const values = held('firstperson_righthand', lean, FLAT + yaw, shift);
		const { left, right, top } = onScreen(points, values);
		const out = Math.max(0, right - 0.95) + Math.max(0, 0.06 - top) + Math.max(0, 0.55 - left);
		return { values, cost: out * 100 + lean / 20 + shift };
	}).reduce((best, pose) => (pose.cost < best.cost ? pose : best));

	return {
		thirdperson_righthand: held('thirdperson_righthand'),
		firstperson_righthand: first.values,
		gui: framed(multiply(rotation([0, 0, PICTURE_ANGLE - 90]), model), 15.5, 1),
		fixed: framed(multiply(rotation([0, 180, PICTURE_ANGLE - 90], 'XYZ'), model), 15.5, 1),
		ground: framed(rotation([0, 0, 0]), 16, Math.round(0.5 * size * 100) / 100, [0, 2, 0]),
	};
}
/** A flat picture may stand edge on. A model with depth reads better when it turns its flat side to the eye. */
const FLAT = 20;

const matrixOf = ({ rotation: turn = [0, 0, 0], translation: move = [0, 0, 0], scale = [1, 1, 1] }: DisplayJson) => multiply(multiply(translation(move), rotation(turn, 'XYZ')), scaling(scale));

/** Part of the screen in first person, 0..1 from the left and from the top. */
export function onScreen(points: Vec3[], values: DisplayJson): { left: number; right: number; top: number; bottom: number } {
	const chain = multiply(CHAIN.firstperson, matrixOf(values));
	const high = Math.tan((EYE.fov * Math.PI) / 360);
	const seen = points.map((point) => apply(chain, point)).map(([x, y, z]) => {
		const depth = Math.max(-z, 0.8);
		return [0.5 + x / depth / high / EYE.aspect / 2, 0.5 - y / depth / high / 2];
	});
	// What lies below the lower edge is behind the hand in vanilla too, and says nothing about the sides.
	const xs = (seen.some(([, y]) => y <= 1) ? seen.filter(([, y]) => y <= 1) : seen).map(([x]) => x), ys = seen.map(([, y]) => y);
	return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

const WORDS = {
	firstperson: [['left', 'right'], ['down', 'up'], ['away', 'nearer']],
	thirdperson: [['to the body', 'outwards'], ['down', 'up'], ['forward', 'back']],
	gui: [['left', 'right'], ['down', 'up'], ['away', 'nearer']],
} as const;
export type Explained = keyof typeof WORDS;

/** One line: what more of each value does in this slot, measured on the values it has now. */
export function explain(view: Explained, values: DisplayJson, hold: Hold): string {
	const way = (v: Vec3): string => {
		const axis = [0, 1, 2].reduce((best, i) => (Math.abs(v[i]) > Math.abs(v[best]) ? i : best));
		return WORDS[view][axis][v[axis] > 0 ? 1 : 0];
	};
	const seen = (point: Vec3, change: DisplayJson = {}) => apply(multiply(CHAIN[view], matrixOf({ ...values, scale: [1, 1, 1], ...change })), point);
	const more = (field: 'rotation' | 'translation', axis: number): DisplayJson => ({ [field]: (values[field] ?? [0, 0, 0]).map((v, i) => v + (i === axis ? 5 : 0)) });
	const moved = (direction: Vec3, axis: number) => {
		const change = more('rotation', axis);
		const arm = (extra?: DisplayJson) => seen(direction, extra).map((v, i) => v - seen([0, 0, 0], extra)[i]);
		const [before, after] = [arm(), arm(change)];
		return after.map((v, i) => v - before[i]) as Vec3;
	};
	const turns = [0, 1, 2].map((axis) => {
		const tip = moved(hold.blade, axis), edge = moved(hold.edge, axis);
		return `${'xyz'[axis]} ${Math.hypot(...tip) >= 0.5 * Math.hypot(...edge) ? `tip ${way(tip)}` : `${hold.side} side ${way(edge)}`}`;
	});
	const moves = [0, 1, 2].map((axis) => `${'xyz'[axis]} ${way(seen([0, 0, 0], more('translation', axis)).map((v, i) => v - seen([0, 0, 0])[i]) as Vec3)}`);
	return `more rotation: ${turns.join(', ')} · more translation: ${moves.join(', ')}`;
}

/** Where the item is on the screen, and what of it is cut off. */
export function framing(snapshot: Snapshot, values: DisplayJson, centred: boolean): string {
	const { left, right, top, bottom } = onScreen(pointsOf(snapshot, centred), values);
	const percent = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100);
	const cut = [right > 1.01 && 'right', left < -0.01 && 'left', top < -0.01 && 'top'].filter(Boolean);
	return `covers ${percent(left)}-${percent(right)}% across, ${percent(top)}-${percent(bottom)}% down${cut.length ? `. CUT OFF at the ${cut.join(' and ')}` : ''}`;
}

/** A fist above the lower end, in the middle of what is there. */
function lowestMiddle(snapshot: Snapshot): Vec3 {
	const points = snapshotQuads(snapshot).flatMap((quad) => quad.corners.map((corner) => corner.at));
	const bottom = Math.min(...points.map((p) => p[1]));
	const near = points.filter((p) => p[1] <= bottom + 4);
	const middle = (axis: number) => (Math.min(...near.map((p) => p[axis])) + Math.max(...near.map((p) => p[axis]))) / 2;
	return [middle(0), bottom + 3, middle(2)];
}
