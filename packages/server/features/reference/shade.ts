import type { Cutout } from './cutout.ts';
import type { Sampled } from './grid.ts';
import { depthInside, type Lab } from './picture.ts';

/** What one model pixel shows: colour without the drawn outline, and how light it is next to its neighbours. */
export interface Tone {
	color: Lab;
	/** Lightness with the contrast to the surroundings brought back, which averaging takes away. */
	light: number;
}

/** Per picture pixel: 1 where the drawing's own outline runs. It belongs to the drawing, not to the thing. */
export function inkOf({ source: { w, h }, solid }: Cutout, width: number): Uint8Array {
	if (!width) return new Uint8Array(w * h);
	const deep = depthInside(w, h, solid, false);
	return Uint8Array.from(deep, (d, i) => Number(solid[i] === 1 && d <= width));
}

/** Per picture pixel: 1 where a thin line in the colour of the outline runs inside the thing. Between two parts it is outline as well. */
export function strokesOf({ source: { w, h }, solid, lab }: Cutout, ink: Uint8Array, width: number): Uint8Array {
	const out = new Uint8Array(w * h), median = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1] ?? 0;
	if (!width) return out;
	const drawn: Lab = [0, 1, 2].map((n) => median([...ink.keys()].filter((i) => ink[i]).map((i) => lab[i * 3 + n]))) as unknown as Lab;
	const body = median([...ink.keys()].filter((i) => solid[i] && !ink[i]).map((i) => lab[i * 3])), limit = drawn[0] + (body - drawn[0]) * 0.55;
	const dark = Uint8Array.from(solid, (on, i) => Number(on === 1 && lab[i * 3] < limit && Math.hypot(lab[i * 3 + 1] - drawn[1], lab[i * 3 + 2] - drawn[2]) < 0.05));
	// What stays dark further in than a line is wide is a dark place of the thing itself.
	const deep = depthInside(w, h, dark, false), wide = deep.map((d) => (d > width * 0.8 + 1 ? 1 : 0)), away = depthInside(w, h, wide.map((v) => 1 - v), false);
	dark.forEach((on, i) => on && !ink[i] && away[i] > width * 1.4 && (out[i] = 1));
	return out;
}

/** Tones of all filled model pixels. `skip` marks picture pixels that do not count: outline, and light that lies over the thing. */
export function tones({ lab }: Cutout, sampled: Sampled, on: Uint8Array, skip: (picture: number, k: number) => boolean): (Tone | null)[] {
	const { w, h, inside } = sampled;
	const at = (i: number): Lab => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
	const poor: number[] = [];
	const out = inside.map((list, k): Tone | null => {
		if (!on[k]) return null;
		let own = list.filter((i) => !skip(i, k));
		if (own.length < Math.max(2, list.length * 0.12)) {
			// Nothing but outline, as in a narrow tip: its lighter half is closest to the thing itself.
			if (!list.length) return { color: [NaN, 0, 0], light: NaN };
			own = [...list].sort((a, b) => lab[b * 3] - lab[a * 3]).slice(0, Math.max(1, list.length >> 1));
			poor.push(k);
		}
		const sorted = own.map(at).sort((a, b) => a[0] - b[0]);
		const mid = sorted.slice(Math.floor(sorted.length * 0.15), Math.max(1, Math.ceil(sorted.length * 0.85)));
		const color = [0, 1, 2].map((n) => mid.reduce((sum, c) => sum + c[n], 0) / mid.length) as unknown as Lab;
		return { color, light: color[0] };
	});
	// Filled for the sake of the outline, but the picture has nothing there: like its neighbours.
	for (let round = 0; round < 4; round++) out.forEach((tone, k) => {
		if (!tone || !Number.isNaN(tone.light)) return;
		const near = around(k, w, h).map((n) => out[n]).filter((t): t is Tone => !!t && !Number.isNaN(t.light));
		if (near.length) out[k] = { ...near[0] };
	});
	// Where next to it the thing itself shows, that is the better guess.
	let open = new Set(poor.filter((k) => !Number.isNaN(out[k]!.light)));
	for (let round = 0; round < 3 && open.size; round++) {
		const found = [...open].flatMap((k) => {
			const near = around(k, w, h).filter((n) => !open.has(n) && out[n] && !Number.isNaN(out[n]!.light)).map((n) => out[n]!);
			return near.length > 1 ? [[k, [0, 1, 2].map((n) => near.reduce((sum, { color }) => sum + color[n], 0) / near.length) as unknown as Lab] as const] : [];
		});
		for (const [k, color] of found) out[k] = { color, light: color[0] };
		open = new Set([...open].filter((k) => !found.some(([other]) => other === k)));
	}
	const flat = out.map((tone) => tone?.color[0] ?? NaN);
	return out.map((tone, k) => {
		if (!tone) return null;
		const near = around(k, w, h).map((n) => flat[n]).filter((v) => !Number.isNaN(v));
		if (near.length < 3) return tone;
		const mean = near.reduce((a, b) => a + b, 0) / near.length;
		return { ...tone, light: tone.light + (tone.light - mean) * 0.5 };
	});
}
export function around(k: number, w: number, h: number): number[] {
	const x = k % w, y = (k - x) / w, out: number[] = [];
	for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && x + dx >= 0 && y + dy >= 0 && x + dx < w && y + dy < h) out.push((y + dy) * w + x + dx);
	return out;
}

/** Darkest and lightest that count, without strays. */
export function spanOf(lights: number[]): [number, number] {
	const sorted = [...lights].sort((a, b) => a - b);
	return [sorted[Math.floor(sorted.length * 0.05)], sorted[Math.floor((sorted.length - 1) * 0.96)]];
}

/**
 * Shade numbers from 0 (darkest). Light and dark are spread over the whole ramp, then single pixels that say nothing are
 * given to their neighbours: what is left are clusters, as somebody would draw them.
 */
export function shadesOf(cells: readonly { k: number; light: number }[], w: number, h: number, steps: number, [low, high] = spanOf(cells.map(({ light }) => light)), calm = 2, size = 2): Map<number, number> {
	const place = (light: number) => (high - low < 0.02 ? (steps - 1) / 2 : Math.max(0, Math.min(steps - 1, ((light - low) / (high - low)) * (steps - 1))));
	const exact = new Map(cells.map(({ k, light }) => [k, place(light)])), out = new Map([...exact].map(([k, v]) => [k, Math.round(v)]));
	for (let round = 0; round < calm; round++) {
		// Specks of one or two pixels, the faintest first.
		const seen = new Set<number>(), specks: { cells: number[]; to: number; off: number }[] = [];
		for (const [k, shade] of out) {
			if (seen.has(k)) continue;
			const cells = [k];
			seen.add(k);
			for (const at of cells) for (const n of around(at, w, h)) if (!seen.has(n) && out.get(n) === shade) (seen.add(n), cells.push(n));
			if (cells.length > size) continue;
			const near = cells.flatMap((c) => around(c, w, h)).filter((n) => out.has(n) && !cells.includes(n));
			if (near.length < 3) continue;
			const value = cells.reduce((sum, c) => sum + exact.get(c)!, 0) / cells.length, votes = new Map<number, number>();
			for (const n of near) votes.set(out.get(n)!, (votes.get(out.get(n)!) ?? 0) + 1);
			const [to] = [...votes].sort((a, b) => b[1] - a[1] || Math.abs(a[0] - value) - Math.abs(b[0] - value))[0];
			specks.push({ cells, to, off: Math.abs(value - to) });
		}
		// One that clearly stands out is meant: a glint, a deep gap.
		for (const { cells, to, off } of specks.sort((a, b) => a.off - b.off)) if (off < (cells.length > 1 ? 1.3 : 1.8)) for (const c of cells) out.set(c, to);
	}
	return out;
}
