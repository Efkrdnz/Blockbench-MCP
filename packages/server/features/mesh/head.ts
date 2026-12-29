import type { Detail } from '@bbmcp/quality';
import type { Part } from './cast.ts';
import type { Opened } from './open.ts';
import { across } from './atoms.ts';
import { pointOf, shapeOf } from './frame.ts';

/** From where to where the front, the ears and the jaw of a head go. Everything in model pixels, and none of it when the head is a mere lump. */
export function splitHead(opened: Opened, head: Part, detail: Detail): string[] {
	const { volume, stage, symmetric } = opened, { res } = volume;
	if (!symmetric || head.twin !== head.name || detail === 'plain') return [];
	const points = new Map(head.cells.map((i) => [i, pointOf(volume, i)])), made: string[] = [];
	const low = [0, 1, 2].map((k) => Math.min(...[...points.values()].map((p) => p[k])) - 0.5 / res), high = [0, 1, 2].map((k) => Math.max(...[...points.values()].map((p) => p[k])) + 0.5 / res);
	const free = (name: string) => !opened.parts.some((part) => part.name === name);
	const take = (name: string, cells: number[], parent: string, extra: Partial<Part> = {}) => {
		const gone = new Set(cells);
		head.cells = head.cells.filter((i) => !gone.has(i));
		opened.parts.push({ name, cells, parent, twin: name.startsWith('left_') ? `right_${name.slice(5)}` : name.startsWith('right_') ? `left_${name.slice(6)}` : name, from: head.from, form: 'auto', ...extra });
		made.push(name);
	};
	/** What somebody made a part of already is there. */
	const has = (word: RegExp) => opened.parts.some((part) => part !== head && word.test(part.name) && (part.parent === head.name || /^(left|right)_/.test(part.name)));

	// Ears and horns: what stands beside the middle with air between the two, and long enough to be seen.
	if (!has(/ear|horn|antler/)) {
		const { n } = volume, closed = new Set<number>(), column = (i: number) => Math.floor(i / n[0]);
		for (const [i, [x]] of points) if (Math.abs(x - stage.middle) <= 0.6) closed.add(column(i));
		const open = new Set(head.cells.filter((i) => !closed.has(column(i)) && points.get(i)![0] < stage.middle)), rise = low[1] + 0.55 * (high[1] - low[1]);
		for (const first of [...open]) {
			if (!open.delete(first)) continue;
			const lump = [first];
			for (const i of lump) for (const s of [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]]) if (open.delete(i + s)) lump.push(i + s);
			const shape = shapeOf(volume, lump);
			if (shape.extent[0] < 1.8 || shape.volume < 0.8 || shape.mean[1] < rise) continue;
			const word = shape.extent[0] > 5 && shape.extent[0] > 3 * shape.extent[1] ? 'horn' : 'ear';
			if (!free(`left_${word}`)) continue;
			const mirror = new Set(lump.map((i) => across(volume, i)));
			take(`left_${word}`, lump, head.name);
			take(`right_${word}`, head.cells.filter((i) => mirror.has(i)), head.name);
		}
	}

	// Snout and neck: where the cut across is plainly smaller than through the skull.
	const cuts: { area: number; top: number; bottom: number }[] = [];
	for (const i of head.cells) {
		const [, y, z] = points.get(i)!, cut = (cuts[Math.floor(z - low[2])] ??= { area: 0, top: -Infinity, bottom: Infinity });
		cut.area += 1 / res ** 3;
		cut.top = Math.max(cut.top, y);
		cut.bottom = Math.min(cut.bottom, y);
	}
	for (let k = 0; k < cuts.length; k++) cuts[k] ??= { area: 0, top: low[1], bottom: low[1] };
	const most = Math.max(...cuts.map(({ area }) => area)), widest = cuts.findIndex(({ area }) => area > 0.9 * most);
	let front = 0;
	while (front < widest && cuts[front].area < 0.36 * most) front++;
	if (front >= 2 && front < cuts.length * 0.7) {
		const inside = (i: number) => points.get(i)![2] < low[2] + front, cells = head.cells.filter(inside);
		const [bottom, top] = [Math.min(...cells.map((i) => points.get(i)![1])) - 0.5 / res, Math.max(...cells.map((i) => points.get(i)![1])) + 0.5 / res], height = top - bottom;
		const jaw = (detail === 'detailed' || detail === 'showpiece') && height >= 2.8 && !has(/jaw/) && free('jaw');
		if (jaw) take('jaw', cells.filter((i) => points.get(i)![1] < bottom + Math.max(1, Math.round(height * 0.34))), head.name);
		if (!has(/snout|muzzle|beak|nose/) && free('snout')) take('snout', head.cells.filter(inside), head.name, { inside: head.name });
	}
	if (made.length && !head.boxes) head.boxes = detail === 'showpiece' ? 3 : 2;
	return made;
}

/** The part that is a head, if a name says so. */
export const isHead = ({ name }: Part) => /(^|_)(head|skull)$/.test(name);
