import type { Vec3 } from '@bbmcp/contract';
import { around, boxCentre, boxSize, depth, gap, map3, round, shared, SIDE, TOUCH, type Box, type Side } from './space.ts';

export const JOINTS = ['auto', 'top', 'bottom', 'front', 'back', 'left', 'right', 'center'] as const;
export type JointHint = (typeof JOINTS)[number];

export interface Part {
	name: string;
	box: Box;
}
/** Area of the place where two boxes meet; an edge or a corner counts nearly nothing. */
function area(a: Box, b: Box): number {
	const [p, q] = depth(a, b).map((v) => Math.max(v, 0)).sort((x, y) => y - x);
	return p * q;
}

/**
 * What a part hangs on when its parent bone holds no cubes: something bigger than itself, judged by its size and by how
 * much of it they share. Without the size rule a body would hang on its own arm, and legs that touch on each other.
 */
export function pickSupport(own: readonly Part[], candidates: readonly Part[]): Part[] {
	const mine = Math.max(...own.map((part) => volume(part.box)));
	let best: Part | undefined, top = 0;
	for (const part of candidates) {
		if (volume(part.box) <= mine) continue;
		const touching = own.filter((piece) => gap(piece.box, part.box) <= TOUCH);
		if (!touching.length) continue;
		const score = volume(part.box) * (0.01 + Math.max(...touching.map((piece) => area(piece.box, part.box))));
		if (score > top) [best, top] = [part, score];
	}
	return best ? [best] : [];
}

/** Distance between two groups, 0 when they touch. */
export const apart = (own: readonly Part[], others: readonly Part[]) => Math.min(...own.flatMap((a) => others.map((b) => gap(a.box, b.box))));

export interface Joint {
	pivot: Vec3;
	/** For the AI: how this place was found. */
	why: string;
	/** Set when a person would have to say which way the part swings. */
	doubt?: string;
	/** Distance to the nearest other part, when nothing touches. */
	gap?: number;
	/** The place where both parts meet. */
	zone?: Box;
	/** Name of the part it hangs on. */
	on?: string;
}

export const volume = (box: Box) => boxSize(box).reduce((all, v) => all * Math.max(v, 0.1), 1);
const half = (value: number) => round(value, 0.5);

/**
 * Finds where a part turns, the way vanilla models do it:
 * - a head or a leg turns in the middle of the area where it meets the body,
 * - an arm hanging along the body turns near its upper end, half its thickness down and one pixel inside,
 * - a flat part lying on another one (jaw, lid, ear, wing) turns around one edge. Which one is a decision, so say so.
 */
export function findJoint(own: readonly Part[], others: readonly Part[], hint: JointHint = 'auto'): Joint {
	const body = around(own.map((part) => part.box));
	if (!body) return { pivot: [0, 0, 0], why: 'nothing to measure' };
	if (hint === 'center') return { pivot: boxCentre(body).map(half) as Vec3, why: 'its own centre' };

	const contact = strongest(own, others);
	if (!contact) {
		const c = boxCentre(body);
		return { pivot: [half(c[0]), round(body.min[1]), half(c[2])], why: 'middle of its underside, there is nothing it hangs on' };
	}
	const { a, b, away } = contact;
	const zone = shared(a.box, b.box);
	const centre = boxCentre(zone);
	const base: Joint = { pivot: centre.map(half) as Vec3, why: `middle of where it meets ${b.name}`, zone, on: b.name };
	if (away > TOUCH) {
		base.gap = round(away, 0.01);
		base.why = `between it and ${b.name}, which are ${base.gap} px apart`;
	}
	if (hint !== 'auto') {
		const { axis, sign } = SIDE[hint];
		base.pivot[axis] = round(sign > 0 ? zone.max[axis] : zone.min[axis], 0.25);
		base.why = `${hint} edge of where it meets ${b.name}`;
		return base;
	}

	const size = boxSize(a.box), spread = boxSize(zone);
	const normal = ([0, 1, 2] as const).reduce((best, i) => (spread[i] < spread[best] ? i : best), 0 as 0 | 1 | 2);
	const [p, q] = ([0, 1, 2] as const).filter((i) => i !== normal);
	const long = size[p] >= size[q] ? p : q, short = long === p ? q : p;

	// A limb lying along the body: it turns at one end, not in the middle of the long touching area. Something that lies
	// across the body (a beak, a crest) stays centred.
	if (long !== 0 && size[long] >= 1.5 * Math.max(size[short], size[normal]) && size[normal] > 0 && spread[long] > 1.5 * Math.min(size[short], size[normal])) {
		const inset = Math.min(size[short], size[normal]) / 2;
		// Whatever does not rise above the thing it lies on hangs from it: an arm, a tail on a rump.
		const hangs = long === 1 && (a.box.max[1] <= b.box.max[1] + TOUCH || boxCentre(a.box)[1] <= boxCentre(b.box)[1] + size[1] / 4);
		const edge = hangs ? Math.min(a.box.max[1], b.box.max[1]) : Math.max(a.box.min[long], b.box.min[long]);
		base.pivot[long] = half(hangs ? edge - inset : edge + inset);
		const inward = Math.sign(boxCentre(a.box)[normal] - centre[normal]);
		base.pivot[normal] = round(centre[normal] + inward * Math.min(1, size[normal] / 4), 0.25);
		base.why = `${long === 2 ? 'front' : hangs ? 'upper' : 'lower'} end, where it meets ${b.name}`;
		if (long === 2) base.doubt = `it lies along ${b.name}, so the hinge could also be at the back`;
		return base;
	}
	// A plate lying flat on something: jaw, lid, ear, fin.
	const covers = (spread[p] * spread[q]) / Math.max(size[p] * size[q], 0.01);
	if (covers > 0.6 && size[normal] * 2 <= Math.min(size[p], size[q])) {
		base.doubt = `it lies flat on ${b.name}, so it may be a hinge along one edge`;
	}
	return base;
}

function strongest(own: readonly Part[], others: readonly Part[]): { a: Part; b: Part; away: number } | null {
	let best: { a: Part; b: Part; away: number; score: number } | null = null;
	for (const a of own) {
		for (const b of others) {
			const away = gap(a.box, b.box);
			let score = -away;
			if (away <= TOUCH) {
				// The area where they meet, a little more for big parts so that a tooth does not win over the skull.
				score = 1 + area(a.box, b.box) + Math.cbrt(volume(a.box)) * 0.1 + Math.cbrt(volume(b.box)) * 0.1;
			}
			if (!best || score > best.score) best = { a, b, away, score };
		}
	}
	return best;
}

/** How far a pivot is from the place where the part meets its neighbour, with one pixel of grace. */
export function offJoint(pivot: Vec3, joint: Joint): number {
	if (!joint.zone) return 0;
	const { zone } = joint;
	const off = map3((i) => Math.max(0, zone.min[i] - 1 - pivot[i], pivot[i] - zone.max[i] - 1));
	return round(Math.hypot(...off), 0.01);
}
export type { Side };
