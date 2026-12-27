import { apply, multiply, rotation, scaling, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { DisplayJson } from './blockModel.ts';
import { snapshotQuads } from './quads.ts';

export type HoldStyle = 'handheld' | 'block';

/** GeckoLib draws its items 0.01 blocks higher. */
export const GECKO_LIFT = 0.16;
/** From model coordinates to the space that display values work in: 0 is the middle of the item. */
export const toItemSpace = (point: Vec3, centred: boolean): Vec3 => (centred ? [point[0], point[1] + GECKO_LIFT, point[2]] : [point[0] - 8, point[1] - 8, point[2] - 8]);

const place = (angles: Vec3, scale: number) => multiply(rotation(angles, 'XYZ'), scaling([scale, scale, scale]));
const tidy = (v: Vec3, step: number): Vec3 => v.map((value) => Math.round(value / step) * step).map((value) => Math.round(value * 1000) / 1000 || 0) as Vec3;

/**
 * How vanilla holds a sword or tool: values for a flat 16x16 picture whose blade points to the upper right and whose
 * grip lies around (3.5, 3.5). From them follows where the fist is, and how a model that stands upright must be turned.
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

export interface FitOptions {
	style: HoldStyle;
	/** Where the fist closes, model coordinates. */
	grip?: Vec3;
	/** 1: one model pixel is as large as a pixel of a vanilla sword. */
	size: number;
	centred: boolean;
}

/** Display values worked out from the model's real size. Left-hand slots are left out on purpose: the game mirrors the right hand. */
export function fitDisplay(snapshot: Snapshot, { style, grip, size, centred }: FitOptions): Record<string, DisplayJson> {
	const points = snapshotQuads(snapshot).flatMap((quad) => quad.corners.map((corner) => toItemSpace(corner.at, centred)));
	/** Turned, then shrunk until it fits and moved to the middle. */
	const framed = (angles: Vec3, room: number, most: number, at: Vec3 = [0, 0, 0]): DisplayJson => {
		const turned = points.map((point) => apply(rotation(angles, 'XYZ'), point));
		const low = [0, 1, 2].map((axis) => Math.min(...turned.map((p) => p[axis]))), high = [0, 1, 2].map((axis) => Math.max(...turned.map((p) => p[axis])));
		const scale = Math.floor(Math.min(most, room / Math.max(high[0] - low[0], high[1] - low[1], 1)) * 100) / 100;
		return { rotation: angles, translation: tidy(low.map((v, axis) => at[axis] - ((v + high[axis]) / 2) * scale) as Vec3, 0.25), scale: [scale, scale, scale] };
	};

	if (style === 'block') {
		const out: Record<string, DisplayJson> = {};
		const reach = Math.max(...points.flat().map(Math.abs)) / 8;
		for (const [slot, values] of Object.entries(BLOCK)) {
			const scale = Math.round((values.scale / Math.max(1, reach)) * size * 1000) / 1000;
			out[slot] = { rotation: values.rotation, translation: values.translation, scale: [scale, scale, scale] };
		}
		if (reach > 1.001) out.gui = framed([30, 225, 0], 15.5, 0.625);
		return out;
	}

	const fist = toItemSpace(grip ?? lowestMiddle(snapshot), centred);
	const out: Record<string, DisplayJson> = {};
	for (const [slot, { rotation: angles, translation, scale }] of Object.entries(TOOL)) {
		const palm = apply(place([...angles], scale), PICTURE_GRIP).map((v, i) => v + translation[i]) as Vec3;
		const upright: Vec3 = [angles[0], angles[1], angles[2] + PICTURE_ANGLE - 90];
		const own = Math.round(scale * size * 1000) / 1000;
		const held = apply(place(upright, own), fist);
		out[slot] = { rotation: upright, translation: tidy(palm.map((v, i) => v - held[i]) as Vec3, 0.01), scale: [own, own, own] };
	}
	out.gui = framed([0, 0, PICTURE_ANGLE - 90], 15.5, 1);
	out.fixed = framed([0, 180, PICTURE_ANGLE - 90], 15.5, 1);
	out.ground = framed([0, 0, 0], 16, Math.round(0.5 * size * 100) / 100, [0, 2, 0]);
	return out;
}

/** A fist above the lower end, in the middle of what is there. */
function lowestMiddle(snapshot: Snapshot): Vec3 {
	const points = snapshotQuads(snapshot).flatMap((quad) => quad.corners.map((corner) => corner.at));
	const bottom = Math.min(...points.map((p) => p[1]));
	const near = points.filter((p) => p[1] <= bottom + 4);
	const middle = (axis: number) => (Math.min(...near.map((p) => p[axis])) + Math.max(...near.map((p) => p[axis]))) / 2;
	return [middle(0), bottom + 3, middle(2)];
}
