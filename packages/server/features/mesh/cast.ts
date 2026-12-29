import type { Vec3 } from '@bbmcp/contract';
import { LEVELS, type Detail } from '@bbmcp/quality';
import { bendOf, fitBent, middleLine } from './bent.ts';
import { both, closePairs, Field, fitBoxes, isStraight, settle, straight, weigh, type Box, type Fitted, type Frame } from './fit.ts';
import { seat, shapeOf, type Shape, type Turning } from './frame.ts';
import { errorOf, reach } from './space.ts';
import type { Volume } from './volume.ts';

export const FORMS = ['auto', 'boxes', 'bent', 'sheet', 'skip'] as const;
export type Form = (typeof FORMS)[number];

/** One bone of the model to be. */
export interface Part {
	name: string;
	cells: number[];
	parent: string | null;
	/** Name of the same part on the other side; its own name when it lies in the middle; null when neither. */
	twin: string | null;
	/** What the file calls the things in it. */
	from: string[];
	form: Form;
	/** Wanted number of cubes. */
	boxes?: number;
	turn?: 'straight' | Vec3;
	/** Joint from the skeleton. */
	pivot?: Vec3;
}
export interface Cast {
	part: Part;
	form: Exclude<Form, 'auto' | 'skip'>;
	/** Cubes with the axes they are turned to. Pairs are already written out. */
	cubes: { frame: Frame; box: Box; side?: 'left' | 'right' }[];
	shape: Shape;
	/** Copied from the twin. */
	mirrored?: boolean;
	why: string;
	missed: number;
	air: number;
	/** Does not touch the part it hangs on. */
	gap?: boolean;
}
export type Kind = 'entity' | 'block' | 'item';

const STEPS: Record<Detail, { most: number; least: number; bends: number; share: number; flat: number }> = {
	plain: { most: 1, least: Infinity, bends: 2, share: 1, flat: 1 },
	standard: { most: 4, least: 5, bends: 2, share: 0.85, flat: 0.95 },
	detailed: { most: 9, least: 2.5, bends: 5, share: 0.9, flat: 0.7 },
	showpiece: { most: 16, least: 1.2, bends: 7, share: 0.9, flat: 0.55 },
};

export function castAll(volume: Volume, parts: Part[], options: { detail: Detail; kind: Kind; turning: Turning; middle: number; symmetric: boolean; cubes?: number }): Cast[] {
	const { detail, turning, middle, symmetric } = options, step = STEPS[detail];
	const member = new Uint8Array(volume.solid.length);
	const byName = new Map(parts.map((part) => [part.name, part]));
	/** The trunk and a head stand straight, unless they plainly do not. */
	const upright = (part: Part) => !part.parent || /head|body|torso|chest|hip/.test(part.name);
	const isTwin = (part: Part) => symmetric && !!part.twin && part.twin !== part.name && /^right_/.test(part.name) && byName.has(part.twin);
	const active = parts.filter((part) => part.form !== 'skip' && part.cells.length && !isTwin(part)).sort((a, b) => b.cells.length - a.cells.length);

	interface Work { part: Part; shape: Shape; form: Cast['form']; why: string; field?: Field; boxes: Fitted[]; middle: number | null; row?: Cast['cubes'] }
	const works = active.map((part): Work => {
		const shape = shapeOf(volume, part.cells), own = symmetric && part.twin === part.name ? middle : evenAbout(volume, part.cells, shape);
		const flat = shape.thick < 0.85 && shape.extent[1] >= 3 * shape.thick && shape.extent[1] >= 2.5;
		let form = part.form === 'auto' ? (flat ? 'sheet' : 'boxes') : (part.form as Cast['form']);
		let why = form === 'sheet' ? `${round(shape.thick)} px thin` : '';
		for (const i of part.cells) member[i] = 1;
		const best = part.turn
			? { frame: part.turn === 'straight' ? straight : { pivot: shape.mean.map((v) => Math.round(v * 2) / 2) as Vec3, rotation: part.turn }, field: undefined }
			: seat(volume, member, part.cells, shape, turning, { middle: own, margin: upright(part) ? 0.3 : 0.12 });
		const field = new Field(volume, member, part.cells, best.frame);
		for (const i of part.cells) member[i] = 0;
		if (!isStraight(best.frame)) why = `turned ${best.frame.rotation.map(round).join(', ')}`;
		// A horn or a tail: one row of turned boxes may say more than the same number of boxes along the axes.
		const long = shape.extent[0] > 3.2 * Math.sqrt(shape.volume / shape.extent[0]);
		if (form === 'bent' || (part.form === 'auto' && form === 'boxes' && part.boxes !== 1 && !part.turn && step.bends > 1 && long && !upright(part))) {
			const line = middleLine(volume, part.cells, part.pivot ?? null, shape), bend = bendOf(line);
			const row = form === 'bent' || bend > 0.08 ? fitBent(volume, part.cells, line, shape, { most: part.boxes ?? step.bends, turning, middle: own }) : [];
			const plain = row.length > 1 && form !== 'bent' ? fitBoxes(field, { most: row.length, least: 0.5, middle: own }).flatMap((box) => both(box, own)).map((box) => ({ frame: field.frame, box })) : [];
			const [bent, straightened] = [row, plain].map((cubes) => {
				const { missed, air } = errorOf(volume, part.cells, cubes);
				return missed + air * 0.8;
			});
			if (row.length && (form === 'bent' || (row.length > 1 && bent < straightened * 0.88))) return { part, shape, form: 'bent', why: `bends by ${Math.round(bend * 100)}% of its length`, boxes: [], middle: own, row: row.map(({ frame, box }) => ({ frame, box })) };
			form = 'boxes';
			field.cover.fill(0);
			field.refresh();
		}
		return { part, shape, form, why, field, boxes: [], middle: own };
	});

	// First every part by itself, then the most telling extras of all parts, as many as the level has room for.
	const extras: { work: Work; at: number; weight: number }[] = [];
	const costOf = (work: Work, box: Box) => (box.pair ? 2 : 1) * (work.part.twin && work.part.twin !== work.part.name && symmetric ? 2 : 1);
	let used = 0;
	for (const work of works) {
		if (work.row) {
			used += work.row.length * costOf(work, { from: [0, 0, 0], size: [0, 0, 0] });
			continue;
		}
		if (work.form === 'sheet') {
			used += 1;
			continue;
		}
		const wanted = work.part.boxes;
		work.boxes = fitBoxes(work.field!, { most: wanted ?? step.most, least: wanted ? 0.5 : step.least, flat: wanted ? 0.5 : step.flat, middle: work.middle });
		work.boxes.forEach((box, at) => {
			if (at && !wanted) extras.push({ work, at, weight: weigh(box) / costOf(work, box) ** 0.5 });
			else used += costOf(work, box);
		});
	}
	const room = (options.cubes ?? LEVELS[detail].usual[options.kind][1] * step.share) - used;
	const keep = new Map(works.map((work) => [work, work.part.boxes ?? 1]));
	extras.sort((a, b) => b.weight - a.weight);
	let left = room;
	for (const { work, at } of extras) {
		// Boxes of a part build on each other: one cannot come without those before it.
		const add = work.boxes.slice(keep.get(work)!, at + 1).reduce((sum, box) => sum + costOf(work, box), 0);
		if (add <= 0 || add > left) continue;
		left -= add;
		keep.set(work, at + 1);
	}

	const placed: Box[] = [], out: Cast[] = [];
	for (const work of works) {
		const { part, shape, form, why, field } = work;
		if (work.row) {
			out.push({ part, form, shape, why, cubes: work.row, ...errorOf(volume, part.cells, work.row) });
			continue;
		}
		let boxes: Box[] = work.boxes.slice(0, keep.get(work)!);
		field!.cover.fill(0);
		for (const box of boxes) field!.stamp(box, 1, work.middle);
		field!.refresh();
		const flush = isStraight(field!.frame);
		if (form === 'boxes') boxes = closePairs(settle(field!, boxes, { most: 0, least: 0, middle: work.middle, beside: flush ? placed : [] }), work.middle);
		if (flush) placed.push(...boxes.flatMap((box) => both(box, work.middle)));
		out.push({ part, form, shape, why, cubes: boxes.flatMap((box) => both(box, work.middle).map((one, i) => ({ frame: field!.frame, box: { from: one.from, size: one.size }, ...(box.pair ? { side: i ? ('right' as const) : ('left' as const) } : {}) }))), ...field!.rest() });
	}
	// Whole pixels leave gaps where the file has none: a leg has to reach its body.
	for (const cast of out) {
		const holder = out.find(({ part }) => part.name === cast.part.parent);
		if (holder) cast.gap = !reach(cast.cubes, holder.cubes, 3);
	}
	for (const part of parts) {
		if (part.form === 'skip' || !isTwin(part)) continue;
		const model = out.find((cast) => cast.part.name === part.twin);
		if (model) out.push({ ...model, part, mirrored: true, shape: shapeOf(volume, part.cells), cubes: model.cubes.map((cube) => flip(cube, middle)) });
	}
	return out;
}
/** Middle of a part that is the same left and right by itself, or null. */
function evenAbout(volume: Volume, cells: number[], shape: Shape): number | null {
	const middle = Math.round(shape.min[0] + shape.max[0]) / 2, own = new Set(cells), { n, res, lo } = volume;
	const sum = Math.round((2 * middle - 2 * lo[0]) * res) - 1;
	let same = 0;
	for (const i of cells) {
		const x = i % n[0];
		if (own.has(i - x + sum - x)) same++;
	}
	return same / cells.length > 0.86 ? middle : null;
}
const round = (v: number) => Math.round(v * 10) / 10;

export function flip({ frame, box }: Cast['cubes'][number], middle: number): Cast['cubes'][number] {
	const { pivot: p, rotation: r } = frame;
	return {
		frame: { pivot: [2 * middle - p[0], p[1], p[2]], rotation: [r[0], -r[1] || 0, -r[2] || 0] },
		box: { from: [2 * middle - box.from[0] - box.size[0], box.from[1], box.from[2]], size: box.size },
	};
}
