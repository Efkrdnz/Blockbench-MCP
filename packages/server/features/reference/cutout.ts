import { materials } from './palette.ts';
import { apart, depthInside, groups, holds, labOf, Sums, type Lab, type Source } from './picture.ts';

export type Spot = readonly [number, number];
export interface CutHints {
	/** Points of the background the tool took for the thing, e.g. between two claws. */
	empty?: readonly Spot[];
	/** Points of the thing the tool took for background, e.g. a white patch. */
	solid?: readonly Spot[];
	/** A rough outline around the thing, for photos: what lies outside is background, whatever it shows. */
	around?: readonly Spot[];
	/** Pixel art: its background is one exact colour. Where it is not, the picture is a tile, all of it. */
	exact?: boolean;
}
export interface Cutout {
	source: Source;
	lab: Float32Array;
	/** 1: belongs to the solid thing. */
	solid: Uint8Array;
	/** 0..1: how strongly the background shines here. */
	glow: Float32Array;
	/** Colour of the shine, where there is one. */
	glowColor?: Lab;
	background: 'transparent' | 'plain' | 'busy';
	/** Enclosed patches of background colour that were taken out: middle and size in pixels. */
	holes: { at: Spot; size: number }[];
	/** Enclosed light patches that were kept. */
	kept: { at: Spot; size: number }[];
}

const labAt = (lab: Float32Array, i: number): Lab => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** Separates the thing from what is behind it, and a soft shine around it from both. */
export function cutOut(source: Source, hints: CutHints = {}): Cutout {
	const { w, h, data } = source, lab = labOf(source), size = w * h;
	const solid = new Uint8Array(size), glow = new Float32Array(size), out: Cutout = { source, lab, solid, glow, background: 'plain', holes: [], kept: [] };

	if (hints.around?.length) {
		out.background = 'busy';
		traced(out, hints);
		tidyUp(out);
		return out;
	}
	let see = 0;
	for (let i = 0; i < size; i++) if (data[i * 4 + 3] < 128) see++;
	if (see > size * 0.02) {
		out.background = 'transparent';
		for (let i = 0; i < size; i++) {
			const alpha = data[i * 4 + 3] / 255;
			if (alpha >= 0.6) solid[i] = 1;
			else if (alpha > 0.04) glow[i] = alpha;
		}
	} else {
		const rim: number[] = [];
		for (let x = 0; x < w; x++) rim.push(x, (h - 1) * w + x);
		for (let y = 1; y < h - 1; y++) rim.push(y * w, y * w + w - 1);
		const tones = new Map<number, number>();
		for (const i of rim) {
			const tone = (data[i * 4] << 16) | (data[i * 4 + 1] << 8) | data[i * 4 + 2];
			tones.set(tone, (tones.get(tone) ?? 0) + 1);
		}
		if (hints.exact && Math.max(...tones.values()) < rim.length * 0.6) {
			solid.fill(1);
			return out;
		}
		const ground: Lab = [0, 1, 2].map((k) => median(rim.map((i) => lab[i * 3 + k]))) as unknown as Lab;
		if (rim.filter((i) => apart(labAt(lab, i), ground) > 0.12).length > rim.length * 0.35) out.background = 'busy';
		const off = Float32Array.from({ length: size }, (_, i) => apart(labAt(lab, i), ground));
		const reach = Math.max(1, Math.round(Math.max(w, h) / 250)), around = new Sums(w, h, (i) => off[i]);
		// Shine fades softly into the background; the thing begins where the picture jumps. A bright line across the thing
		// is as light as the background, but what surrounds it is not.
		const soft = (i: number) => off[i] < SHINE && around.mean(i % w, Math.floor(i / w), reach) < SHINE * 0.72;
		const open = new Uint8Array(size), queue = rim.filter((i) => off[i] < SHINE);
		for (const i of queue) open[i] = 1;
		for (const [x, y] of hints.empty ?? []) {
			const i = Math.round(y) * w + Math.round(x);
			if (i >= 0 && i < size && !open[i]) open[i] = queue.push(i) && 1;
		}
		const spread = () => {
			for (let at = queue.shift(); at !== undefined; at = queue.shift()) for (const step of [1, -1, w, -w]) {
				const next = at + step;
				if (next < 0 || next >= size || (Math.abs(step) === 1 && Math.floor(next / w) !== Math.floor(at / w)) || open[next] || !soft(next)) continue;
				open[next] = 1;
				queue.push(next);
			}
		};
		spread();
		// Background that shows through a gap: as calm and as plain as the rest of it, not just light.
		const calm = (i: number) => !open[i] && off[i] < HOLE;
		for (const list of groups(w, h, calm, false)) {
			if (list.length < Math.max(12, size * 1e-4)) break;
			const own = Uint8Array.from({ length: size }), middle: Spot = [Math.round(list.reduce((s, i) => s + (i % w), 0) / list.length), Math.round(list.reduce((s, i) => s + Math.floor(i / w), 0) / list.length)];
			for (const i of list) own[i] = 1;
			// A streak of light is long and thin, a gap has some body.
			const wide = list.length > size * 3e-4 && Math.max(...pick(depthInside(w, h, own), list)) * 2 > Math.max(4, Math.sqrt(list.length) * 0.45);
			const wanted = (hints.solid ?? []).some(([x, y]) => own[Math.round(y) * w + Math.round(x)]);
			if (!wide || wanted) out.kept.push({ at: middle, size: list.length });
			else {
				out.holes.push({ at: middle, size: list.length });
				for (const i of list) queue.push(i), (open[i] = 1);
			}
		}
		spread();
		// Between shine and outline lies a seam that is neither: a mix of both.
		for (let round = 0; round < reach * 2 + 2; round++) {
			const seam: number[] = [];
			for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
				const i = y * w + x;
				if (open[i] || off[i] > SHINE * 1.15) continue;
				const beside = [i - 1, i + 1, i - w, i + w];
				if (beside.some((n) => open[n]) && beside.some((n) => !open[n] && off[n] > off[i] + 0.06)) seam.push(i);
			}
			for (const i of seam) open[i] = 1;
		}
		for (const [x, y] of hints.solid ?? []) {
			const start = Math.round(y) * w + Math.round(x);
			if (!open[start]) continue;
			const list = groups(w, h, (i) => open[i] === 1 && apart(labAt(lab, i), labAt(lab, start)) < 0.05).find((g) => g.includes(start));
			for (const i of list ?? []) open[i] = 0;
		}
		for (let i = 0; i < size; i++) {
			if (!open[i]) solid[i] = 1;
			else if (off[i] > 0.03) glow[i] = Math.min(1, off[i] / SHINE);
		}
	}
	tidyUp(out);
	let sum = [0, 0, 0], n = 0;
	// Right at the outline every picture is blurred. A shine reaches further.
	const air = depthInside(w, h, Uint8Array.from(solid, (on) => 1 - on), false), rim = Math.max(3, Math.max(w, h) / 130);
	for (let i = 0; i < size; i++) if (glow[i] > 0.2 && air[i] > rim) {
		sum = sum.map((v, k) => v + lab[i * 3 + k] * glow[i]);
		n += glow[i];
	}
	if (n > size * 0.002) out.glowColor = sum.map((v) => v / n) as unknown as Lab;
	if (out.glowColor && Math.hypot(out.glowColor[1], out.glowColor[2]) > 0.025) peel(out, out.glowColor);
	return out;
}
/** How far from the background a shine may get. Beyond it, or behind a hard edge, the thing begins. */
const SHINE = 0.34;
/** A gap shows the background itself or its shine. What is a little lighter or warmer is a highlight. */
const HOLE = 0.055;
function* pick(values: Float32Array, list: number[]) {
	for (const i of list) yield values[i];
}

/**
 * A photo has no plain background, so somebody has to say where the thing is. The outline may be drawn a little too wide: from there
 * inwards, colours that the surroundings have and the thing has not are taken away, but never deep, because a red cup may stand on red wood.
 */
function traced({ source: { w, h }, lab, solid }: Cutout, { around = [], empty = [], solid: kept = [] }: CutHints): void {
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (holds(around, x + 0.5, y + 0.5)) solid[y * w + x] = 1;
	const inner = depthInside(w, h, solid, false), outer = depthInside(w, h, Uint8Array.from(solid, (v) => 1 - v), false), deepest = inner.reduce((a, b) => (b < Infinity ? Math.max(a, b) : a), 0);
	const list = (wanted: (i: number) => boolean) => [...solid.keys()].filter(wanted).map((i) => labAt(lab, i));
	const centres = (colors: Lab[]) => materials(colors, { count: 5 }).flatMap(({ shades }) => shades);
	const reach = Math.max(w, h) * 0.06, ground = centres(list((i) => outer[i] > 1 && outer[i] < reach)), own = centres(list((i) => inner[i] > deepest * 0.25));
	const off = (color: Lab, all: readonly Lab[]) => all.reduce((least, one) => Math.min(least, apart(color, one)), Infinity);
	const queue = [...solid.keys()].filter((i) => solid[i] && inner[i] < 1.5), seen = new Uint8Array(w * h), limit = Math.min(deepest * 0.3, Math.max(w, h) * 0.035);
	if (ground.length && own.length) for (const i of queue) {
		if (seen[i] || !solid[i] || inner[i] > limit) continue;
		seen[i] = 1;
		const color = labAt(lab, i);
		if (off(color, ground) > off(color, own) * 0.8) continue;
		solid[i] = 0;
		for (const next of [i - 1, i + 1, i - w, i + w]) if (solid[next] && !seen[next]) queue.push(next);
	}
	// The grain of a table leaves a torn edge. A cut with scissors has none.
	for (let round = 0; round < 3; round++) {
		const before = solid.slice();
		for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
			let n = 0;
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) n += before[(y + dy) * w + x + dx];
			solid[y * w + x] = Number(n > 12);
		}
	}
	for (const [spots, value] of [[empty, 0], [kept, 1]] as const) for (const [x, y] of spots) {
		const start = Math.round(y) * w + Math.round(x);
		if (solid[start] === value) continue;
		const same = groups(w, h, (i) => solid[i] !== value && apart(labAt(lab, i), labAt(lab, start)) < 0.07).find((g) => g.includes(start));
		for (const i of same ?? []) solid[i] = value;
	}
}

/**
 * A strong shine is as dark as the thing itself where it touches it, a red one round a dark blade for instance. It has one hue and gets
 * darker inwards without a break, up to the drawn outline. So it is followed from outside until the picture stops getting darker.
 */
function peel(out: Cutout, shine: Lab): void {
	const { source: { w, h }, lab, solid, glow } = out, before = solid.slice(), hue = Math.atan2(shine[2], shine[1]), most = Math.max(4, Math.round(Math.max(w, h) / 40)), depth = new Uint16Array(w * h);
	const same = (i: number) => {
		const [l, a, b] = labAt(lab, i);
		return l > 0.36 && Math.hypot(a, b) > 0.045 && Math.abs(Math.atan2(Math.sin(Math.atan2(b, a) - hue), Math.cos(Math.atan2(b, a) - hue))) < 0.6;
	};
	const queue: number[] = [], beside = (i: number) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].filter((n) => n >= 0 && n < w * h);
	for (let i = 0; i < solid.length; i++) if (solid[i] && same(i) && beside(i).some((n) => !solid[n])) queue.push(i), (depth[i] = 1);
	for (const i of queue) for (const n of beside(i)) if (solid[n] && !depth[n] && depth[i] < most && same(n) && lab[n * 3] < lab[i * 3] + 0.03) (depth[n] = depth[i] + 1), queue.push(n);
	// Where the thing itself has this colour there is no dark line behind the shine, and nothing is taken.
	const ends = queue.filter((i) => beside(i).some((n) => solid[n] && !depth[n])), dark = ends.filter((i) => beside(i).some((n) => solid[n] && !depth[n] && lab[n * 3] <= 0.36));
	if (dark.length < ends.length * 0.6) return;
	for (const i of queue) (solid[i] = 0), (glow[i] = 1);
	// Specks of it that are left behind hang on nothing now.
	const parts = groups(w, h, (i) => solid[i] === 1);
	if (!parts.length || parts[0].length < before.reduce((a, b) => a + b, 0) * 0.6) return void solid.set(before);
	for (const list of parts.slice(1)) if (list.length < parts[0].length * 0.004) for (const i of list) (solid[i] = 0), (glow[i] = 1);
}

/** Crumbs that are not joined to the thing are sparks or dirt. */
function tidyUp({ source: { w, h }, solid, glow }: Cutout): void {
	const parts = groups(w, h, (i) => solid[i] === 1);
	for (const list of parts.slice(1)) if (list.length < parts[0].length * 0.004) for (const i of list) {
		solid[i] = 0;
		glow[i] = 1;
	}
}
