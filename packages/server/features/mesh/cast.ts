import type { Vec3 } from '@bbmcp/contract';
import { LEVELS, type Detail } from '@bbmcp/quality';
import { align, keepInside } from './axes.ts';
import { bendOf, corners, fitBent, middleLine } from './bent.ts';
import { both, closePairs, Field, fitBoxes, isStraight, settle, straight, weigh, type Box, type Fitted, type Frame } from './fit.ts';
import { allowed, axesToAngles, columnsOf, isSheet, seat, pointOf, shapeOf, type Shape, type Turning } from './frame.ts';
import { formOf, ROLES, torso, type Role } from './forms.ts';
import { errorOf, meet, reach, Solid, trim, unflush, type Placed } from './space.ts';
import type { Volume } from './volume.ts';

export const FORMS = ['auto', 'boxes', 'bent', 'sheet', 'skip', ...ROLES, 'head'] as const;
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
	/** Its cubes go into the bone of this part: a snout moves with the head. */
	inside?: string;
	/** Name of the bone made of it last time, when it has another name now. */
	made?: string;
}
export interface Cast {
	part: Part;
	form: Exclude<Form, 'auto' | 'skip' | 'head' | Role>;
	/** Cubes with the axes they are turned to. Pairs are already written out. */
	cubes: { frame: Frame; box: Box; side?: 'left' | 'right'; name?: string }[];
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
	const owner = new Map<number, Part>();
	for (const part of parts) for (const i of part.cells) owner.set(i, part);
	/** Where a part meets what it hangs on, or what hangs on it. */
	const touching = (part: Part): Vec3 | null => {
		const { n } = volume, spots = new Map<string, { sum: Vec3; count: number }>();
		for (const i of part.cells) for (const s of [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]]) {
			const other = owner.get(i + s) ?? owner.get(i + 2 * s);
			if (!other || other === part) continue;
			const spot = spots.get(other.name) ?? { sum: [0, 0, 0] as Vec3, count: 0 }, p = pointOf(volume, i);
			spots.set(other.name, { sum: spot.sum.map((v, k) => v + p[k]) as Vec3, count: spot.count + 1 });
		}
		const best = (part.parent && spots.get(part.parent)) || [...spots.values()].sort((a, b) => b.count - a.count)[0];
		if (best) return best.sum.map((v) => v / best.count) as Vec3;
		const holder = part.parent && byName.get(part.parent);
		if (!holder || !holder.cells.length) return part.pivot ?? null;
		const middle = shapeOf(volume, holder.cells).mean;
		let near = Infinity, spot: Vec3 | null = null;
		for (const i of part.cells) {
			const p = pointOf(volume, i), d = Math.hypot(...p.map((v, k) => v - middle[k]));
			if (d < near) [near, spot] = [d, p];
		}
		return spot;
	};
	const works = active.map((part): Work => {
		const shape = shapeOf(volume, part.cells), own = symmetric && part.twin === part.name ? middle : evenAbout(volume, part.cells, shape);
		// A paw that comes out thin at this size is still a paw.
		const flat = isSheet(shape) && !(options.kind === 'entity' && !/wing|fin|ear|cape|cloth|leaf|hair|mane|sail|web|feather/.test(part.name) && (shape.extent[0] < 5 || shape.extent[1] < 3.5));
		const asked = ROLES.find((role) => role === part.form), leg = options.kind === 'entity' && own === null && shape.max[1] < floor + 0.6 * tall && Math.max(0, shape.min[1] - floor) < 0.35 * tall;
		// What a thing is decides how it is built, as far as anybody knows.
		const role = asked ?? ((part.form === 'auto') && !flat && !part.turn && !(part.boxes === 1) && detail !== 'plain' ? roleOf(part, shape, { leg, kind: options.kind, share: part.cells.length / volume.count }) : null);
		if (role) {
			const made = formOf(volume, part.cells, shape, { role, name: part.name, detail, turning, root: touching(part), middle: own, pieces: part.boxes, floor: leg ? floor : undefined });
			if (made) {
				const { missed, air } = errorOf(volume, part.cells, made);
				if (asked || missed + air * 0.7 < (role === 'grip' || role === 'pommel' ? 3 : role === 'blade' ? 0.95 : 0.75) * shape.volume + 3) return { part, shape, form: 'bent', why: `built as a ${role}`, boxes: [], middle: own, row: made };
			}
		}
		const blocks = options.kind === 'entity' && !part.parent && own !== null && part.form === 'auto' && !part.turn && (detail === 'detailed' || detail === 'showpiece') ? torso(volume, part.cells, shape, own, part.boxes ?? (detail === 'showpiece' ? 4 : 3)) : null;
		if (blocks) return { part, shape, form: 'boxes', why: '', boxes: [], middle: own, row: blocks.map((box) => ({ frame: straight, box })) };
		let form = part.form === 'auto' || part.form === 'head' || asked ? (flat ? 'sheet' : 'boxes') : (part.form as Cast['form']);
		let why = form === 'sheet' ? `${round(shape.thick)} px thin` : '';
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
	if (options.kind === 'entity') {
		if (!options.turning.singleAxis) stout(out, floor, middle, detail !== 'plain' && detail !== 'standard');
		stand(out, floor);
	}
	// Whole pixels leave gaps where the file has none: a leg has to reach its body. From the trunk outwards, so that nothing comes loose again.
	const level = (cast: Cast): number => {
		const holder = out.find(({ part }) => part.name === cast.part.parent);
		return holder && holder !== cast ? 1 + level(holder) : 0;
	};
	for (const cast of out.slice().sort((a, b) => level(a) - level(b))) {
		const holder = out.find(({ part }) => part.name === cast.part.parent);
		if (holder && holder.cubes.length && cast.cubes.length) hold(cast, holder, out, options.kind === 'entity' ? 4 : 6);
	}
	// Thighs and shoulders stand a little out of the body, as they do on every good mob. Flush, they would vanish in its side.
	if (options.kind === 'entity' && symmetric) for (const cast of out) {
		const { part, cubes } = cast, trunk = out.find((one) => one.part.name === part.parent && !one.part.parent);
		if (!trunk || cast.form === 'sheet' || !/^left_/.test(part.name) || !/leg|arm|thigh|shoulder|haunch|hip/.test(part.name)) continue;
		for (const cube of cubes) {
			if (cube.frame.rotation[1] || cube.frame.rotation[2]) continue;
			const [low, high] = [cube.box.from, cube.box.from.map((v, k) => v + cube.box.size[k])], side = Math.min(...trunk.cubes.filter(({ box, frame }) => isStraight(frame) && [1, 2].every((k) => box.from[k] < high[k] && box.from[k] + box.size[k] > low[k])).map(({ box }) => box.from[0]));
			if (side < Infinity && low[0] >= side - 0.3 && low[0] < side + 1.6) (cube.box = { from: [side - 0.5, low[1], low[2]], size: cube.box.size }), (cube.frame = isStraight(cube.frame) ? cube.frame : { ...cube.frame, pivot: [side - 0.5 + cube.box.size[0] / 2, cube.frame.pivot[1], cube.frame.pivot[2]] });
		}
	}
	// An ear one pixel wide is a stick, and its point counts though it is thinner than a pixel.
	for (const { part, cubes: [ear], shape } of out) if (ear && /(^|_)ear$/.test(part.name) && ear.box.size[1] >= 2 && isStraight(ear.frame)) {
		const { from, size } = ear.box, wide = Math.max(2, size[0]), high = detail === 'plain' ? size[1] : Math.max(size[1], Math.round(shape.max[1] - from[1]));
		ear.box = { from: [from[0] - (from[0] > middle ? wide - size[0] : 0), from[1], from[2]], size: [wide, high, size[2]] };
	}
	// A bow or a guard that is the same left and right sits in the middle, two pixels thick at least.
	if (options.kind === 'item' && detail !== 'plain') for (const { part, cubes, form, why } of out) {
		if (form !== 'bent' || why.startsWith('built as') || part.twin !== part.name) continue;
		for (const cube of cubes) if (!cube.frame.rotation[1] && !cube.frame.rotation[2]) {
			const wide = Math.max(2, cube.box.size[0]);
			cube.box = { from: [middle - wide / 2, cube.box.from[1], cube.box.from[2]], size: [wide, cube.box.size[1], cube.box.size[2]] };
		}
	}
	// Turned boxes of one row share the plane of their sides: every other one stands a hair aside.
	if (!options.turning.singleAxis) for (const { cubes, form, why } of out) if (form === 'bent' && !why.startsWith('built as')) cubes.forEach((cube, k) => {
		const last = cubes[k - 1];
		if (last && [cube, last].every(({ frame: { rotation: [, y, z] } }) => !y && !z) && Math.abs(last.box.from[0] - cube.box.from[0]) < 0.03) cube.box = { from: [cube.box.from[0] + 0.05, cube.box.from[1], cube.box.from[2]], size: cube.box.size };
	});
	if (options.kind === 'entity' && symmetric && (detail === 'detailed' || detail === 'showpiece')) out.push(...crests(volume, parts, out, middle));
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
/** Spines and a mane along the back are too fine for cubes. They become one drawn plane in the middle, standing on the back. */
function crests(volume: Volume, parts: Part[], casts: Cast[], middle: number): Cast[] {
	const solids = casts.filter(({ form }) => form !== 'sheet').flatMap(({ part, cubes }) => cubes.map((cube) => Object.assign(new Solid(cube), { cube, part }))), left: { i: number; p: Vec3; home: unknown }[] = [];
	const backs = solids.filter(({ part }) => part.twin === part.name && !/head|snout|jaw|horn|ear/.test(part.name));
	for (const part of parts) if (part.twin === part.name && part.form !== 'skip') for (const i of part.cells) {
		const p = pointOf(volume, i);
		if (Math.abs(p[0] - middle) < 0.76 && !solids.some((solid) => solid.holds(p, 0.2))) {
			let near = 6, home: unknown;
			for (const solid of backs) {
				const { from, size } = solid.cube.box, d = Math.hypot(...solid.local(p).map((v, k) => Math.max(0, from[k] - v, v - from[k] - size[k])));
				if (d < near) [near, home] = [d, solid.cube];
			}
			left.push({ i, p, home });
		}
	}
	return casts.flatMap((cast): Cast[] => {
		if (cast.part.twin !== cast.part.name || cast.form === 'sheet' || /head|snout|jaw/.test(cast.part.name)) return [];
		return cast.cubes.flatMap((cube, k): Cast[] => {
			if (cube.side || cube.box.size[2] < 4 || Math.abs(cube.frame.rotation[0]) > 50) return [];
			const solid = new Solid(cube), { from, size } = cube.box, top = from[1] + size[1], rows: number[] = [], cells: number[] = [];
			for (const { i, p, home } of left) {
				if (home !== cube) continue;
				const q = solid.local(p), z = Math.floor(q[2] - from[2]);
				if (z < 0 || z >= size[2] || q[1] < top || q[1] > top + 6) continue;
				rows[z] = Math.max(rows[z] ?? 0, q[1] - top + 0.5 / volume.res);
				cells.push(i);
			}
			const all = Array.from({ length: size[2] }, (_, z) => rows[z] ?? 0), high = Math.max(...all), low = Math.min(...all);
			// A round back that rises above its box is no comb.
			if (high < 1.7 || high - low < 1.2 || all.filter((v) => v > 1).length < 2) return [];
			const shape = shapeOf(volume, cells), name = `${cast.part.name}_crest${k ? k + 1 : ''}`;
			return [{ part: { name, cells, parent: cast.part.name, twin: name, from: [], form: 'sheet', inside: cast.part.inside ?? cast.part.name }, form: 'sheet', shape, why: 'fine points along the back, drawn', missed: 0, air: 0, cubes: [{ frame: cube.frame, box: { from: [middle + (k % 2 ? 0.03 : 0), top - 1, from[2]], size: [0, Math.ceil(high) + 1, size[2]] } }] }];
		});
	});
}
/** What a part is, from its name or, where that says nothing, from its shape. */
function roleOf(part: Part, shape: Shape, { leg, kind, share }: { leg: boolean; kind: Kind; share: number }): Role | null {
	const { extent, thick } = shape, name = part.name.replace(/^(left|right)_/, ''), slender = extent[0] / Math.max(1, Math.sqrt(shape.volume / extent[0]));
	const flat = extent[0] > 2.6 * extent[1] && thick < 0.62 * extent[1] && extent[1] >= 2 && extent[0] >= 10;
	if (/blade|katana|sword/.test(name) || (kind === 'item' && flat && !/guard|grip|handle|hilt|string|limb/.test(name) && share > 0.25)) return flat ? 'blade' : null;
	if (/horn|tusk|fang|claw|spike|spur|antler|talon|thorn/.test(name)) return slender > 1.8 ? 'horn' : null;
	if (/tail/.test(name)) return slender > 2 ? 'tail' : null;
	if (kind === 'item' && /grip|handle|hilt|haft/.test(name)) return slender > 1.6 ? 'grip' : null;
	if (kind === 'item' && /pommel|knob|finial/.test(name)) return 'pommel';
	if (kind === 'entity' && (leg || /(^|_)(leg|arm|thigh|shin|calf|limb|hand|foot)/.test(name)) && slender > 2) return 'limb';
	return null;
}
/** A foot that ends above the ground in the model while it stands in the file is pulled down. */
function stand(casts: Cast[], floor: number): void {
	for (const cast of casts) {
		if (cast.form === 'sheet' || cast.shape.min[1] > floor + 0.6) continue;
		const low = cast.cubes.filter(({ frame }) => isStraight(frame)).sort((a, b) => a.box.from[1] - b.box.from[1])[0];
		if (!low) continue;
		const gap = low.box.from[1] - floor;
		if (gap > 0 && gap <= 1.5) (low.box = { from: [low.box.from[0], floor, low.box.from[2]], size: [low.box.size[0], Math.round(low.box.size[1] + gap), low.box.size[2]] });
	}
}
/** A leg of one pixel is a wire, and a creature stands on feet: two pixels at least, and a paw that reaches a little to the front. */
function stout(casts: Cast[], floor: number, middle: number, feet: boolean): void {
	for (const cast of casts) {
		const { part, cubes, shape } = cast;
		if (cast.form === 'sheet' || !/^left_/.test(part.name) || !/leg|foot|paw|shin|calf|arm|thigh|hoof/.test(part.name)) continue;
		for (const { box } of cubes) for (const k of [0, 2]) if (box.size[k] < 2) (box.from = box.from.map((v, i) => (i === k ? Math.round((v - (2 - box.size[k]) / 2) * 2) / 2 : v)) as Vec3), (box.size = box.size.map((v, i) => (i === k ? 2 : v)) as Vec3);
		// Not into the leg on the other side.
		for (const { box, frame } of cubes) if (isStraight(frame) && box.from[0] + box.size[0] > middle - 0.5) box.from = [middle - 0.5 - box.size[0], box.from[1], box.from[2]];
		if (!feet || shape.min[1] > floor + 0.6 || cubes.some(({ name, box }) => name?.endsWith('_foot') || (box.from[1] <= floor + 0.1 && box.size[1] <= 2))) continue;
		const low = cubes.filter(({ frame }) => isStraight(frame)).sort((a, b) => a.box.from[1] - b.box.from[1])[0];
		if (!low || low.box.size[1] < 4 || low.box.size[2] > 4) continue;
		const { from, size } = low.box, bottom = Math.min(from[1], floor);
		cubes.push({ name: `${part.name}_foot`, frame: low.frame, box: { from: [from[0], bottom, from[2] - 1], size: [size[0], 1, size[2] + 1] } });
		low.box = { from: [from[0], bottom + 1, from[2]], size: [size[0], Math.round(from[1] + size[1] - bottom - 1), size[2]] };
	}
}
/** Nothing floats: what does not reach its holder by growing a little is moved there, with everything that hangs on it. */
function hold(cast: Cast, holder: Cast, all: Cast[], most: number): void {
	const plane = cast.form === 'sheet' || holder.form === 'sheet';
	if (meet(cast.cubes, holder.cubes) || (!plane && reach(cast.cubes, holder.cubes, most))) return;
	const spots = (cubes: Placed[]) => cubes.flatMap((cube) => [...new Solid(cube).points(1)]), [a, b] = [spots(cast.cubes), spots(holder.cubes)];
	let least = Infinity, way: Vec3 = [0, 0, 0];
	for (const p of a) for (const q of b) {
		const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
		if (d < least) (least = d), (way = q.map((v, k) => v - p[k]) as Vec3);
	}
	const move = way.map((v, k) => (k === 0 && cast.part.twin === cast.part.name ? 0 : Math.round(v * 2) / 2)) as Vec3, under = (one: Cast): boolean => one === cast || all.some((up) => up !== one && up.part.name === one.part.parent && up !== holder && under(up));
	for (const one of all) if (under(one)) for (const cube of one.cubes) {
		cube.box = { from: cube.box.from.map((v, k) => v + move[k]) as Vec3, size: cube.box.size };
		if (!isStraight(cube.frame)) cube.frame = { rotation: cube.frame.rotation, pivot: cube.frame.pivot.map((v, k) => v + move[k]) as Vec3 };
	}
	cast.gap = !meet(cast.cubes, holder.cubes);
	if (cast.gap && !plane) cast.gap = !reach(cast.cubes, holder.cubes, 8);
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

export function flip({ frame, box, name }: Cast['cubes'][number], middle: number): Cast['cubes'][number] {
	const { pivot: p, rotation: r } = frame;
	return {
		...(name ? { name } : {}),
		frame: { pivot: [2 * middle - p[0], p[1], p[2]], rotation: [r[0], -r[1] || 0, -r[2] || 0] },
		box: { from: [2 * middle - box.from[0] - box.size[0], box.from[1], box.from[2]], size: box.size },
	};
}
