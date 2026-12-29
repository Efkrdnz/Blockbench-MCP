import { isStraight } from './fit.ts';
import type { Cast } from './cast.ts';
import type { Volume } from './volume.ts';

/** Share of a part that has its mirror image across its own middle, along x or z. */
function evenness(volume: Volume, cells: number[], axis: 0 | 2, middle: number): number {
	const { n, res, lo } = volume, step = axis ? n[0] * n[1] : 1, own = new Set(cells), sum = Math.round((2 * middle - 2 * lo[axis]) * res) - 1;
	let same = 0;
	for (const i of cells) {
		const at = Math.floor(i / step) % n[axis];
		if (own.has(i + (sum - 2 * at) * step)) same++;
	}
	return same / cells.length;
}

/**
 * Foot, post and cap of one column share an axis in the file. Rounded one by one they would stand beside each other by
 * half a pixel, which nobody does by hand. What is square stays square.
 */
export function align(casts: Cast[], volume: Volume, symmetric: boolean): void {
	const even = new Map<Cast, Partial<Record<0 | 2, number>>>();
	for (const axis of [0, 2] as const) {
		const found = casts.filter(({ form, cubes, part }) => form === 'boxes' && !(symmetric && axis === 0 && part.twin === part.name) && cubes.every(({ frame }) => isStraight(frame))).flatMap((cast) => {
			const { min, max } = cast.shape, middle = (min[axis] + max[axis]) / 2;
			return evenness(volume, cast.part.cells, axis, middle) > 0.86 ? [{ cast, middle }] : [];
		}).sort((a, b) => a.middle - b.middle);
		for (let k = 0; k < found.length;) {
			let end = k + 1;
			while (end < found.length && found[end].middle - found[end - 1].middle < 0.6 && found[end].middle - found[k].middle <= 1) end++;
			const row = found.slice(k, end), weight = row.reduce((sum, { cast }) => sum + cast.shape.volume, 0), mean = row.reduce((sum, { cast, middle }) => sum + middle * cast.shape.volume, 0) / weight;
			const main = row.reduce((a, b) => (b.cast.shape.volume > a.cast.shape.volume ? b : a)).cast.cubes[0]?.box.size[axis] ?? 0;
			// The largest one keeps whole pixels.
			const middle = row.length > 1 ? Math.round(mean - (main % 2) / 2) + (main % 2) / 2 : Math.round(mean * 2) / 2;
			for (const { cast } of row) {
				even.set(cast, { ...even.get(cast), [axis]: middle });
				for (const cube of cast.cubes) if (!cube.side && Math.abs(cube.box.from[axis] + cube.box.size[axis] / 2 - middle) <= 1) cube.box.from[axis] = middle - cube.box.size[axis] / 2;
			}
			k = end;
		}
	}
	// The same inside one part, for boxes that stand on each other.
	for (const { cubes, form, part } of casts) if (form === 'boxes') for (let i = 1; i < cubes.length; i++) for (let k = 0; k < i; k++) {
		const [a, b] = [cubes[k].box, cubes[i].box];
		if (cubes[i].side || cubes[k].side || a.from[1] + a.size[1] > b.from[1] + 0.01 && b.from[1] + b.size[1] > a.from[1] + 0.01) continue;
		for (const x of symmetric && part.twin === part.name ? [2] : [0, 2]) if (Math.abs(a.from[x] + a.size[x] / 2 - b.from[x] - b.size[x] / 2) === 0.5) b.from[x] = a.from[x] + (a.size[x] - b.size[x]) / 2;
	}
	for (const [{ cubes, shape }, middles] of even) {
		const [wide, deep] = [0, 2].map((k) => shape.max[k] - shape.min[k]);
		if (middles[0] === undefined || middles[2] === undefined || Math.abs(wide - deep) > 0.1 * wide + 0.26) continue;
		for (const { box, side } of cubes) {
			if (side || Math.abs(box.size[0] - box.size[2]) !== 1) continue;
			const size = Math.max(box.size[0], box.size[2]);
			for (const k of [0, 2] as const) if (Math.abs(box.from[k] + box.size[k] / 2 - middles[k]!) < 0.01) (box.from[k] = middles[k]! - size / 2), (box.size[k] = size);
		}
	}
}

/** Rounding must not push the top of a model that just fits out of the room it has. */
export function keepInside(casts: Cast[], low: number, high: number): void {
	for (const { cubes } of casts) for (const { box, frame } of cubes) {
		if (!isStraight(frame)) continue;
		for (const k of [0, 1, 2]) {
			const over = box.from[k] + box.size[k] - high, under = low - box.from[k];
			if (over > 0 && over <= 1) box.size[k] > over + 0.5 && Number.isInteger(over) ? (box.size[k] -= over) : (box.from[k] -= over);
			if (under > 0 && under <= 1) (box.from[k] += under), Number.isInteger(under) && box.size[k] > 1 && (box.size[k] -= under);
		}
	}
}
