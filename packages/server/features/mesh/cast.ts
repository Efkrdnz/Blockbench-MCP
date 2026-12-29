import type { Vec3 } from '@bbmcp/contract';
import { LEVELS, type Detail } from '@bbmcp/quality';
import { align, keepInside } from './axes.ts';
import { bendOf, corners, fitBent, middleLine } from './bent.ts';
import { both, closePairs, Field, fitBoxes, isStraight, settle, straight, weigh, type Box, type Fitted, type Frame } from './fit.ts';
import { allowed, axesToAngles, columnsOf, isSheet, seat, shapeOf, type Shape, type Turning } from './frame.ts';
import { errorOf, reach, trim, unflush } from './space.ts';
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
	/** Which one, for the movements. */
	joint?: number;
	/** Name of the bone made of it last time, when it has another name now. */
	made?: string;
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

const STEPS: Record<Detail, { most: number; least: number; bends: number; folds: number; share: number; flat: number }> = {
	plain: { most: 1, least: Infinity, bends: 2, folds: 1, share: 1, flat: 1.2 },
	standard: { most: 4, least: 5, bends: 3, folds: 2, share: 0.85, flat: 1.15 },
	detailed: { most: 9, least: 2.5, bends: 5, folds: 2, share: 0.9, flat: 0.95 },
	showpiece: { most: 16, least: 1.2, bends: 7, folds: 3, share: 0.9, flat: 0.6 },
};

export function castAll(volume: Volume, parts: Part[], options: { detail: Detail; kind: Kind; turning: Turning; middle: number; symmetric: boolean; cubes?: number; room?: [number, number] }): Cast[] {
	const { detail, turning, middle, symmetric } = options, step = { ...STEPS[detail] };
	// An item is all curves and few parts, a creature the other way round.
	if (detail === 'standard' && options.kind === 'entity') step.bends = 2;
	const member = new Uint8Array(volume.solid.length);
	const byName = new Map(parts.map((part) => [part.name, part]));
	/** The trunk and a head stand straight, unless they plainly do not. */
	const upright = (part: Part) => !part.parent || /head|body|torso|chest|hip/.test(part.name);
	const isTwin = (part: Part) => symmetric && !!part.twin && part.twin !== part.name && /^right_/.test(part.name) && byName.has(part.twin);
	const active = parts.filter((part) => part.form !== 'skip' && part.cells.length && !isTwin(part)).sort((a, b) => b.cells.length - a.cells.length);

	interface Work { part: Part; shape: Shape; form: Cast['form']; why: string; field?: Field; boxes: Fitted[]; middle: number | null; row?: Cast['cubes'] }
	const heights = active.map(({ cells }) => shapeOf(volume, cells)), floor = Math.min(...heights.map(({ min }) => min[1])), tall = Math.max(...heights.map(({ max }) => max[1])) - floor;
	const works = active.map((part): Work => {
		const shape = shapeOf(volume, part.cells), own = symmetric && part.twin === part.name ? middle : evenAbout(volume, part.cells, shape);
		const flat = isSheet(shape);
		let form = part.form === 'auto' ? (flat ? 'sheet' : 'boxes') : (part.form as Cast['form']);
		let why = form === 'sheet' ? `${round(shape.thick)} px thin` : '';
		// A leg has a knee and no more, whatever its muscles do.
		const leg = options.kind === 'entity' && own === null && shape.max[1] < floor + 0.6 * tall && Math.max(0, shape.min[1] - floor) < 0.35 * tall;
		if (form === 'sheet') {
			const row = own === null && !part.turn ? fold(volume, part.cells, shape, turning, part.boxes ?? step.folds) : [sheetOf(shape, turning, own, part.turn)];
			return { part, shape, form, why: `${why || 'flat'}${isStraight(row[0].frame) ? '' : `, turned ${row.map(({ frame }) => frame.rotation.map(round).join(', ')).join(' and ')}`}`, boxes: [], middle: own, row };
		}
		for (const i of part.cells) member[i] = 1;
		const best = part.turn
			? { frame: part.turn === 'straight' ? straight : { pivot: shape.mean.map((v) => Math.round(v * 2) / 2) as Vec3, rotation: part.turn }, field: undefined }
			: seat(volume, member, part.cells, shape, turning, { middle: own, margin: upright(part) ? 0.3 : 0.12 });
		const field = new Field(volume, member, part.cells, best.frame);
		for (const i of part.cells) member[i] = 0;
		if (!isStraight(best.frame)) why = `turned ${best.frame.rotation.map(round).join(', ')}`;
		// A horn or a tail: one row of turned boxes may say more than the same number of boxes along the axes.
		const long = shape.extent[0] > 3.2 * Math.sqrt(shape.volume / shape.extent[0]);
		if (form === 'bent' || (part.form === 'auto' && form === 'boxes' && part.boxes !== 1 && !part.turn && step.bends > 1 && long && (!upright(part) || (!part.parent && options.kind !== 'entity')))) {
			const line = middleLine(volume, part.cells, part.pivot ?? null, shape), bend = bendOf(line), oblique = Math.max(...shape.axes[0].map(Math.abs)) < 0.95;
			const row = form === 'bent' || bend > (options.kind !== 'entity' ? 0.045 : oblique ? 0.06 : 0.2) ? fitBent(volume, part.cells, line, shape, { most: part.boxes ?? (leg ? Math.min(2, step.bends) : step.bends), turning, middle: own, steps: step.folds > 1 && detail !== 'standard' ? 2 : 1 }) : [];
			const plain = row.length > 1 && form !== 'bent' ? fitBoxes(field, { most: row.length, least: 0.5, middle: own }).flatMap((box) => both(box, own)).map((box) => ({ frame: field.frame, box })) : [];
			const [bent, straightened] = [row, plain].map((cubes) => {
				const { missed, air } = errorOf(volume, part.cells, cubes);
				return missed + air * 0.8;
			});
			if (row.length && (form === 'bent' || (row.length > 1 && bent < straightened * (options.kind === 'entity' ? (bend > 0.16 && !leg ? 0.98 : leg ? 0.9 : 0.8) : detail === 'standard' ? 0.95 : 1.1)))) return { part, shape, form: 'bent', why: `bends by ${Math.round(bend * 100)}% of its length`, boxes: [], middle: own, row: row.map(({ frame, box }) => ({ frame, box })) };
			form = 'boxes';
			field.cover.fill(0);
			field.refresh();
		}
		return { part, shape, form, why, field, boxes: [], middle: own };
	});

	// First every part by itself, then the most telling extras of all parts, as many as the level has room for.
	const extras: { work: Work; at: number; weight: number }[] = [];
	const costOf = (work: Work, box: Box) => (box.pair ? 2 : 1) * (work.part.twin && work.part.twin !== work.part.name && symmetric ? 2 : 1);
	const keep = new Map(works.map((work) => [work, work.part.boxes ?? 1]));
	let used = 0;
	for (const work of works) {
		if (work.row) {
			used += work.row.length * costOf(work, { from: [0, 0, 0], size: [0, 0, 0] });
			continue;
		}
		const wanted = work.part.boxes;
		work.boxes = fitBoxes(work.field!, { most: wanted ?? step.most, least: wanted ? 0.5 : step.least, flat: wanted ? 0.5 : /head|face|skull/.test(work.part.name) ? step.flat * 0.8 : step.flat, middle: work.middle }); // The eye goes to the head first.
		work.boxes.forEach((box, at) => {
			// Without this one a good part of the shape would simply be gone: a neck, half a tail.
			const must = at === 1 && detail !== 'plain' && box.gain > 0.2 * work.shape.volume && work.shape.volume > 0.02 * volume.count / volume.res ** 3;
			if (at && !wanted && !must) extras.push({ work, at, weight: weigh(box) / costOf(work, box) ** 0.5 });
			else {
				used += costOf(work, box);
				if (must) keep.set(work, 2);
			}
		});
	}
	const room = (options.cubes ?? LEVELS[detail].usual[options.kind][1] * step.share) - used;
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
			out.push({ part, form, shape, why, cubes: work.row, ...(form === 'sheet' ? { missed: 0, air: 0 } : errorOf(volume, part.cells, work.row)) });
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
	align(out, volume, symmetric);
	// A spike that lost its foot on the way gets it back, or goes.
	for (const cast of out) if (cast.form === 'boxes') for (let i = 1; i < cast.cubes.length; i++) {
		const rest = cast.cubes.filter((_, k) => k !== i);
		const own = [cast.cubes[i]], held = reach(own, rest, 3);
		cast.cubes = [...rest.slice(0, i), ...(held ? own : []), ...rest.slice(i)];
		if (!held) i--;
	}
	// Whole pixels leave gaps where the file has none: a leg has to reach its body.
	for (const cast of out) {
		const holder = out.find(({ part }) => part.name === cast.part.parent);
		// A plane is held by its edge, it needs no more room than it has.
		if (holder && cast.form !== 'sheet' && holder.form !== 'sheet') cast.gap = !reach(cast.cubes, holder.cubes, options.kind === 'entity' ? 4 : 6);
	}
	for (const cast of out) if (cast.form === 'boxes') trim(cast.cubes);
	unflush(out.filter(({ form }) => form === 'boxes').map(({ cubes }) => cubes));
	if (options.room) keepInside(out, ...options.room);
	for (const part of parts) {
		if (part.form === 'skip' || !isTwin(part)) continue;
		const model = out.find((cast) => cast.part.name === part.twin);
		if (model) out.push({ ...model, part, mirrored: true, shape: shapeOf(volume, part.cells), cubes: model.cubes.map((cube) => flip(cube, middle)) });
	}
	return out;
}
/** A flat part that is bent, a wing or a cape, as planes one after the other. */
function fold(volume: Volume, cells: number[], shape: Shape, turning: Turning, most: number): Cast['cubes'] {
	const [along, , normal] = shape.axes, { points } = shape, bins: number[][] = [];
	const low = extentAlong(shape, along, [0, 0, 0])[0], place = (k: number) => points[k * 3] * along[0] + points[k * 3 + 1] * along[1] + points[k * 3 + 2] * along[2] - low;
	for (let k = 0; k < cells.length; k++) {
		const bin = (bins[Math.floor(place(k) / 2)] ??= [0, 0, 0, 0]);
		for (let a = 0; a < 3; a++) bin[a] += points[k * 3 + a];
		bin[3]++;
	}
	const line = bins.filter(Boolean).map(([x, y, z, n]) => [x / n, y / n, z / n]), height = line.map((p, i) => [i * 2, dot(p, normal)]);
	const cuts = corners(height, 1.2, most);
	if (cuts.length < 3) return [sheetOf(shape, turning, null)];
	return cuts.slice(1).flatMap((end, k) => {
		const from = k ? cuts[k] * 2 + 1 : -1, to = k + 2 === cuts.length ? Infinity : end * 2 + 1, own = cells.filter((_, i) => place(i) >= from && place(i) < to);
		if (own.length < volume.res ** 3 * 2) return [];
		const piece = shapeOf(volume, own), face = piece.axes[2], way = line[end].map((v, a) => v - line[cuts[k]][a]);
		const flat = way.map((v, a) => v - dot(way, face) * face[a]), l = Math.hypot(...flat) || 1, one = flat.map((v) => v / l) as Vec3;
		return [sheetOf({ ...piece, axes: [one, [face[1] * one[2] - face[2] * one[1], face[2] * one[0] - face[0] * one[2], face[0] * one[1] - face[1] * one[0]], face] }, turning, null)];
	});
}
/** A plane through the middle of a flat part, as large as the part is. Its picture gets the holes. */
function sheetOf(shape: Shape, turning: Turning, middle: number | null, turn?: Part['turn']): Cast['cubes'][number] {
	const pivot = shape.mean.map((v, k) => (k === 0 && middle !== null ? middle : Math.round(v * 2) / 2)) as Vec3;
	let rotation: Vec3 = turn === 'straight' ? [0, 0, 0] : (turn ?? allowed(axesToAngles(shape.axes, true), turning));
	if (middle !== null) {
		// The same left and right: it stands in the middle or lies across it.
		const upright = Math.abs(shape.axes[2][0]) > 0.7, flat = shape.axes[2], tilt = (Math.atan2(flat[2], flat[1]) * 180) / Math.PI;
		rotation = turn === undefined ? allowed(upright ? [0, 0, 0] : [((((tilt + 45) % 90) + 90) % 90) - 45, 0, 0], turning) : rotation;
	}
	if (turning.singleAxis && rotation.filter((v) => v).length > 1) rotation = rotation.map((v, i) => (Math.abs(v) === Math.max(...rotation.map(Math.abs)) && rotation.findIndex((q) => Math.abs(q) === Math.abs(v)) === i ? v : 0)) as Vec3;
	const columns = columnsOf(rotation), thin = [0, 1, 2].reduce((a, b) => (Math.abs(dot(columns[b], shape.axes[2])) > Math.abs(dot(columns[a], shape.axes[2])) ? b : a));
	const from: Vec3 = [0, 0, 0], size: Vec3 = [0, 0, 0];
	for (let k = 0; k < 3; k++) {
		const [low, high] = extentAlong(shape, columns[k], pivot);
		if (k === thin) {
			from[k] = pivot[k];
			continue;
		}
		from[k] = pivot[k] + Math.floor(low + 0.2);
		size[k] = Math.max(1, Math.ceil(high - 0.2) - Math.floor(low + 0.2));
		if (k === 0 && middle !== null) (size[0] = 2 * Math.max(1, Math.ceil(high - 0.2))), (from[0] = middle - size[0] / 2);
	}
	return { frame: { pivot, rotation }, box: { from, size } };
}
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function extentAlong({ points }: Shape, axis: Vec3, pivot: Vec3): [number, number] {
	let low = Infinity, high = -Infinity;
	for (let i = 0; i < points.length; i += 3) {
		const v = (points[i] - pivot[0]) * axis[0] + (points[i + 1] - pivot[1]) * axis[1] + (points[i + 2] - pivot[2]) * axis[2];
		low = Math.min(low, v);
		high = Math.max(high, v);
	}
	return [low, high];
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
