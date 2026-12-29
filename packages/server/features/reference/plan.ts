import { createHash } from 'node:crypto';
import { FACES, resolveRef, ToolError, type FaceName, type Palette, type Snapshot, type Texture, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';
import { LEVELS, slim, type DETAIL } from '@bbmcp/quality';
import type { Sketch } from '../../../plugin/features/flat/wire.ts';
import { Colors, parseHex, toHex, type Rgba } from '../../../plugin/features/texture/color.ts';
import { blank, cut, flip, trim, type Picture } from '../flat/drawing.ts';
import { layOut, type Skin } from '../flat/sheet.ts';
import { Draft, type DraftBone, type DraftCube } from '../modeling/draft.ts';
import { checkBounds, limitsOf } from '../modeling/snap.ts';
import { tidy } from '../modeling/space.ts';
import { outline, sample, toGrid, toPicture, turned, type Frame } from './grid.ts';
import { accents, acrossOf, finish, isTall, litSide, type Finish, type Surface } from './finish.ts';
import { apart, depthInside, groups, hexOf, holds, toLab, toRgb, type Lab } from './picture.ts';
import { ramp as makeRamp } from './palette.ts';
import { segments, spine, widerEnd, type Segment } from './spine.ts';
import { boxes, thickness, type Block, type Body, type Side } from './relief.ts';
import type { PartInput, Role } from './schema.ts';
import { around, shadesOf, spanOf, type Tone } from './shade.ts';
import { roundOf } from './round.ts';
import { REACH, slabsOf } from './slabs.ts';
import { tonesOf, type Note, type Reading } from './state.ts';

type Detail = (typeof DETAIL)[number];
export interface TracePlan {
	sketch: Sketch;
	lines: string[];
	note: Note;
	palette: Palette;
	/** Cubes made in this call. */
	uuids: string[];
	/** What each built part shows from the front, with the shade of every pixel as text. */
	/** `picture` is as fine as the texture, `rows` have one character per model pixel. */
	drawings: { name: string; picture: Picture; rows: string[]; x: number; y: number; angle: number; piece?: number }[];
}

export interface TraceOptions {
	label: string;
	detail: Detail;
	at?: Vec3;
	texture?: string;
	/** Parts of this call. The others are built again only when their pixels have changed. */
	named: readonly string[];
	/** Texture pixels per model pixel for a new texture. An existing one keeps its own. */
	pixels?: number;
	/** smooth: slanted boxes along the drawn outline. pixel: boxes on the pixel grid. Sprites are always pixel. */
	style?: 'smooth' | 'pixel';
	/** Number of cubes agreed in the brief. */
	cubes?: number;
}

/** How finely each level of detail follows the thickness, and the smallest box worth having. */
const FINE: Record<Detail, { steps: number; least: number; deep: number }> = {
	plain: { steps: 2, least: 7, deep: 0.8 }, standard: { steps: 2, least: 4, deep: 1 }, detailed: { steps: 3, least: 3, deep: 1.1 }, showpiece: { steps: 4, least: 2, deep: 1.2 },
};
/** The same for slanted boxes: cubes for the whole thing, what one has to add, how far a straight run may leave the outline, thicknesses. */
export const SMOOTH: Record<Detail, { most: number; least: number; tolerance: number; layers: number }> = {
	plain: { most: 26, least: 4, tolerance: 0.8, layers: 2 }, standard: { most: 50, least: 2.5, tolerance: 0.65, layers: 2 }, detailed: { most: 90, least: 1.6, tolerance: 0.55, layers: 3 }, showpiece: { most: 140, least: 1.2, tolerance: 0.45, layers: 3 },
};
const LETTERS = '1234567';

/** One part on its own pixel grid: that of the whole picture, or one that is turned with the part. */
interface Work {
	item: PartInput & { role: Role };
	w: number;
	h: number;
	on: Uint8Array;
	joined: Uint8Array;
	tones: (Tone | null)[];
	/** Degrees clockwise against the picture. */
	angle: number;
	/** Where the corner 0,0 of its grid lies: in the grid of the picture for a straight part, else counted from `about`. */
	x: number;
	y: number;
	about: Vec2;
	/** One of the boxes along a claw: filled to its corners, as thick as it is wide. */
	piece?: boolean;
	/** Which stretch of the claw a piece is, 0 at the root to 1 at the tip, and which way it grows on its own grid: up, right, down, left. */
	stretch?: { from: number; to: number; quarter: number };
	blocks: Block[];
	rest: Uint8Array;
	depths: Float32Array;
	picture: Picture;
	/** Where its grid lies in the picture, to look closer than one model pixel. */
	frame: Frame;
	keep?: (picture: number) => boolean;
	/** The same with as many pixels as the texture has. */
	fine: Picture;
	shades: string[];
	/** Where its rows start. */
	corner?: Vec2;
	/** One slanted box of a smooth part, and the part it shows. */
	slab?: { master: Work; first: boolean; pivot: Vec2 };
	/** 1 where another part begins: a drawn line there is the outline of one of the two. */
	seam?: Uint8Array;
	/** Picture pixels that belong to what lies below it: a rivet of 2 px is mostly the plate around it. */
	strange?: Uint8Array;
	/** Its pixels before rows changed them. */
	before?: Uint8Array;
}

export function planTrace(snapshot: Snapshot, reading: Reading, parts: readonly PartInput[], options: TraceOptions): TracePlan {
	return new Tracer(snapshot, reading, parts, options).run();
}

class Tracer {
	readonly #snapshot: Snapshot;
	readonly #reading: Reading;
	readonly #parts: readonly PartInput[];
	readonly #options: TraceOptions;
	readonly #draft: Draft;
	readonly #java: boolean;
	readonly #palette: Palette;
	readonly #lines: string[] = [];
	readonly #uuids: string[] = [];
	/** Parts that are not on the grid of the picture. */
	readonly #slanted = new Set<number>();
	/** The pixels of parts that lie on top of others. */
	#over: number[][] = [];
	/** Picture pixels in the area of a small part on top that belong to what it lies on, and those that are its own. */
	readonly #below = new Set<number>();
	readonly #above = new Set<number>();
	/** Pixels that went to a neighbour of their own colour. */
	readonly #moved = new Map<number, number>();
	/** Texture pixels per model pixel. */
	readonly #fine: number;
	readonly #w: number;
	readonly #h: number;

	constructor(snapshot: Snapshot, reading: Reading, parts: readonly PartInput[], options: TraceOptions) {
		[this.#snapshot, this.#reading, this.#parts, this.#options] = [snapshot, reading, parts, options];
		if (snapshot.project.boxUv && !snapshot.project.optionalBoxUv) throw new ToolError('TARGET_LIMIT', 'This format lays out whole boxes only, so a picture cannot be cut into parts with their own pixels.', 'Use a java_block or geckolib4 target for things traced from a picture, or build the model with bb_build and lay the picture over it with bb_skin.');
		this.#draft = new Draft(snapshot);
		this.#java = snapshot.project.format === 'java_block';
		this.#palette = structuredClone(snapshot.meta.palette ?? { ramps: [], locked: false });
		[this.#w, this.#h] = [reading.frame.w, reading.frame.h];
		const { known } = this.#texture();
		this.#fine = known ? Math.max(1, Math.round(known.width / snapshot.project.uvWidth)) : options.pixels ?? 1;
	}

	run(): TracePlan {
		const works = this.#cutUp();
		if (!works.length) throw new ToolError('BAD_INPUT', 'No part has any pixels.', 'Give parts with an area, or one with area "rest".');
		for (const work of works) if (this.#isSmooth(work.item)) work.before = work.on.slice();
		this.#paint(works);
		return this.#build(this.#deepen(works));
	}

	/* ---------- which pixels belong to whom ---------- */

	#cutUp(): Work[] {
		const { on } = this.#reading, size = this.#w * this.#h, owner = new Int16Array(size).fill(-1);
		const over: number[][] = [], stolen: { from: number; by: number; count: number }[] = [];
		this.#parts.forEach((item, n) => {
			if (item.area === undefined) throw new ToolError('BAD_INPUT', `"${item.name}" has no area.`, 'Give its outline in grid coordinates, or "rest".');
			if (item.area === 'rest') return;
			const own = this.#claimed(item);
			// On the grid a part that stands out is simply thicker there. Only one that leaves the grid has something behind it.
			if (item.over && (this.#leaves(item) || this.#isSmooth(item))) over[n] = own;
			else {
				const taken = new Map<number, number>();
				for (const k of own) {
					if (owner[k] >= 0) taken.set(owner[k], (taken.get(owner[k]) ?? 0) + 1);
					owner[k] = n;
				}
				for (const [other, count] of taken) stolen.push({ from: other, by: n, count });
			}
		});
		// Meant where a claw sits on an arm, a slip where the arm falls apart.
		for (const { from, by, count } of stolen) {
			const left = owner.reduce((sum, v) => sum + Number(v === from), 0);
			if (count >= 4 && count > left * 0.35) this.#lines.push(`${this.#parts[by].name} took ${count} px that lay in ${this.#parts[from].name} as well, which keeps ${left}. If that is too much, draw its area tighter.`);
		}
		const rest = this.#parts.findIndex(({ area }) => area === 'rest');
		if (rest >= 0) on.forEach((v, k) => v && owner[k] < 0 && this.#allows(this.#parts[rest], k) && (owner[k] = rest));
		// An area is drawn roughly: a smooth part also gets what lies just outside it, painted like its own edge. No word about that.
		const near = owner.slice();
		for (let step = 0; step < REACH; step++) {
			const from = near.slice();
			on.forEach((v, k) => {
				if (!v || from[k] >= 0) return;
				const x = k % this.#w, next = [x ? k - 1 : -1, x < this.#w - 1 ? k + 1 : -1, k - this.#w, k + this.#w].find((n) => n >= 0 && n < on.length && from[n] >= 0 && !this.#parts[from[n]].only && this.#isSmooth(this.#parts[from[n]]));
				if (next !== undefined) near[k] = from[next];
			});
		}
		this.#toColours(owner);
		const left = on.reduce((sum, v, k) => sum + Number(v && near[k] < 0), 0);
		if (left) {
			const spots: string[] = [];
			on.forEach((v, k) => v && near[k] < 0 && spots.length < 6 && spots.push(`${k % this.#w},${Math.floor(k / this.#w)}`));
			this.#lines.push(`${left} px of the thing belong to no part yet, e.g. at ${spots.join(' ')}. A part with area "rest" takes them.`);
		}
		// Slanted parts first: the others have to know where their neighbours leave the grid.
		this.#over = over;
		over.forEach((own) => this.#sort(own));
		const found: Work[][] = [], order = [...this.#parts.keys()].sort((a, b) => Number(this.#leaves(this.#parts[b])) - Number(this.#leaves(this.#parts[a])));
		for (const n of order) found[n] = this.#shape(n, over[n], owner);
		return found.flat();
	}
	/** Two smooth parts of different stuff meet where the picture changes, not where the area was drawn, if the two are close. */
	#toColours(owner: Int16Array): void {
		const { material, materials } = this.#reading, usual = this.#parts.map((_, n) => {
			const votes = materials.map(() => 0);
			let all = 0;
			owner.forEach((v, k) => v === n && material[k] >= 0 && (votes[material[k]]++, all++));
			const most = votes.indexOf(Math.max(...votes));
			return all > 11 && votes[most] > all * 0.55 ? most : -1;
		});
		for (let round = 0; round < 2; round++) {
			const from = owner.slice();
			from.forEach((n, k) => {
				if (n < 0 || usual[n] < 0 || material[k] === usual[n] || !this.#isSmooth(this.#parts[n]) || this.#parts[n].only) return;
				const x = k % this.#w, next = [x ? k - 1 : -1, x < this.#w - 1 ? k + 1 : -1, k - this.#w, k + this.#w].find((i) => i >= 0 && i < from.length && from[i] >= 0 && from[i] !== n && usual[from[i]] === material[k] && this.#isSmooth(this.#parts[from[i]]) && !this.#parts[from[i]].only);
				if (next !== undefined) (owner[k] = from[next]), this.#moved.set(k, from[next]);
			});
		}
	}
	/** Is it built of slanted boxes along its outline? */
	#isSmooth({ role }: PartInput): boolean {
		return this.#options.style === 'smooth' && this.#reading.note.kind === 'picture' && role !== 'drawing';
	}
	/** Might it leave the grid of the picture? */
	#leaves({ turn, role }: PartInput): boolean {
		return turn ? turn !== 'none' : role === 'spike';
	}
	#shape(n: number, over: number[] | undefined, owner: Int16Array): Work[] {
		const item = this.#parts[n], own = over ?? [...owner.keys()].filter((k) => owner[k] === n);
		if (!own.length) {
			this.#lines.push(`${item.name}: no pixel is left for it. Later parts took them, or its area lies beside the thing.`);
			return [];
		}
		if (this.#isSmooth(item)) return [this.#straight(item, own, owner)];
		const pieces = this.#follow(item, own, owner, n);
		if (pieces) return pieces;
		const angle = this.#angle(item, own);
		if (angle) this.#slanted.add(n);
		if (angle) return [this.#turned(item, own, owner, n, angle)];
		if (over) for (const k of own) owner[k] = n;
		return [this.#straight(item, own, owner)];
	}
	#allows({ only, name }: PartInput, k: number): boolean {
		if (!only) return true;
		const { materials, material } = this.#reading;
		const known = materials.map((m) => m.name), wrong = only.find((m) => !known.includes(m));
		if (wrong) throw new ToolError('BAD_INPUT', `"${name}": the picture has no material "${wrong}".`, `It has: ${known.join(', ')}.`);
		return only.includes(known[material[k]]);
	}
	#claimed(item: PartInput): number[] {
		const area = item.area as [number, number][] | [number, number][][], polygons = (typeof area[0][0] === 'number' ? [area] : area) as [number, number][][];
		const out: number[] = [];
		this.#reading.on.forEach((v, k) => {
			const [x, y] = [(k % this.#w) + 0.5, Math.floor(k / this.#w) + 0.5];
			if (v && polygons.some((polygon) => holds(polygon, x, y)) && this.#allows(item, k)) out.push(k);
		});
		return out;
	}

	#angle(item: PartInput, own: number[]): number {
		if (!item.turn || item.turn === 'none' || item.turn === 'follow') return 0;
		if (this.#reading.note.kind === 'sprite') {
			this.#lines.push(`${item.name}: not turned, because the pixels of a sprite stay where they are.`);
			return 0;
		}
		let wish = item.turn === 'auto' ? 0 : item.turn;
		if (item.turn === 'auto') {
			const xs = own.map((k) => k % this.#w), ys = own.map((k) => Math.floor(k / this.#w)), mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length, [mx, my] = [mean(xs), mean(ys)];
			let [xx, yy, xy] = [0, 0, 0];
			own.forEach((_, i) => {
				const [x, y] = [xs[i] - mx, ys[i] - my];
				[xx, yy, xy] = [xx + x * x, yy + y * y, xy + x * y];
			});
			wish = (Math.atan2(2 * xy, xx - yy) * 90) / Math.PI;
		}
		// A quarter turn gives the same grid.
		let near = Math.round(wish / 22.5) * 22.5;
		near = ((((near + 45) % 90) + 90) % 90) - 45;
		if (own.length < 12) {
			this.#lines.push(`${item.name}: ${own.length} px are too few for a grid of its own, so it stays straight.`);
			return 0;
		}
		return near;
	}
	/** Boxes along a claw. null: the part stays on the grid. */
	#follow(item: PartInput, own: number[], owner: Int16Array, n: number): Work[] | null {
		const { note, cut, frame, on } = this.#reading, { detail } = this.#options, w = this.#w;
		const wish = item.turn ?? (item.role === 'spike' && (detail === 'detailed' || detail === 'showpiece') ? 'follow' : 'none');
		if (wish !== 'follow' || note.kind === 'sprite' || item.rows) return null;
		const asked = item.turn === 'follow', refuse = (why: string) => {
			if (asked) this.#lines.push(`${item.name}: ${why}, so it stays on the grid.`);
			return null;
		};
		const swell = item.swell ?? 1;
		if (own.length < (asked ? 3 : 5)) return refuse('too small to follow a curve');
		const cells = new Set(own), width = cut.source.w, pixels: number[] = [], roots = new Map<number, number[]>();
		// The outermost pixels of a tip may lie in a pixel of the grid that is mostly empty.
		const mine = (k: number) => cells.has(k) || (!on[k] && [k - 1, k + 1, k - w, k + w].some((next) => cells.has(next)));
		cut.solid.forEach((v, i) => {
			if (!v) return;
			const [gx, gy] = toGrid(frame, [(i % width) + 0.5, Math.floor(i / width) + 0.5]), [cx, cy] = [Math.floor(gx), Math.floor(gy)];
			if (cx < 0 || cy < 0 || cx >= w || cy >= this.#h || !mine(cy * w + cx)) return;
			pixels.push(i);
			const beside = [[gx - 0.25, gy], [gx + 0.25, gy], [gx, gy - 0.25], [gx, gy + 0.25]].map(([x, y]) => (x < 0 || y < 0 || x >= w || y >= this.#h ? -1 : Math.floor(y) * w + Math.floor(x)));
			for (const other of new Set(beside.map((k) => (k >= 0 ? owner[k] : -1)))) if (other >= 0 && other !== n) roots.set(other, [...(roots.get(other) ?? []), i]);
		});
		const free = !!item.over || !roots.size;
		// Of several neighbours it grows from the largest: an arm from the guard, not from its own claws.
		const sizeOf = (part: number) => owner.reduce((sum, v) => sum + Number(v === part), 0), [root] = [...roots.keys()].sort((a, b) => sizeOf(b) - sizeOf(a));
		const line = pixels.length ? spine(pixels, width, free ? widerEnd(pixels, width) : roots.get(root)!) : null;
		if (!line || (line.length / frame.cell) * swell < (asked ? 2.5 : 4)) return refuse('too short to follow a curve');
		const mean = pixels.length / line.length / frame.cell;
		// Two pixels wide, turned boxes look like broken bars. Broad ones are no claws.
		if (!asked && (mean < 2.2 || line.length / frame.cell / mean < 2)) return null;
		if (line.reached < 0.88) return refuse('its pixels do not hang together, other parts cut through it');
		// Larger than in the picture: it grows from its root.
		const from = toGrid(frame, line.points[0]), larger = ([x, y]: readonly [number, number]): [number, number] => [from[0] + (x - from[0]) * swell, from[1] + (y - from[1]) * swell];
		const list = segments({ points: line.points.map((p) => larger(toGrid(frame, p))), widths: line.widths.map((v) => (v / frame.cell) * swell) }, detail === 'showpiece' ? 4 : 3);
		if (!list.length) return refuse('it has no clear direction');
		const kept = new Set(pixels), fit = swell > 1 ? 1 : this.#fit(list, kept);
		if (!asked && fit < 0.64) return null;
		if (asked && fit < 0.5) this.#lines.push(`${item.name}: its boxes cover the outline badly. For a broad or branching shape use turn "none", or split it into parts.`);
		this.#slanted.add(n);
		const total = list.reduce((sum, { length }) => sum + length, 0);
		let before = 0;
		return list.map(({ at, direction, length, width: wide }): Work => {
			const angle = ((((direction + 45) % 90) + 90) % 90) - 45, quarter = ((Math.round((direction - angle) / 90) % 4) + 4) % 4;
			const box = quarter % 2 ? { x: quarter === 1 ? 0 : -length, y: -wide / 2, w: length, h: wide } : { x: -wide / 2, y: quarter === 0 ? -length : 0, w: wide, h: length };
			const own_ = turned(frame, at, angle, box), still = line.points[0];
			if (swell > 1) Object.assign(own_, { cell: own_.cell / swell, at: own_.at.map((v, i) => still[i] + (v - still[i]) / swell) });
			const keep = (i: number) => kept.has(i), sampled = sample(cut, own_, keep), full = new Uint8Array(box.w * box.h).fill(1);
			return { ...this.#work(item, { w: box.w, h: box.h, on: full, joined: new Uint8Array(full.length), tones: tonesOf(this.#reading, sampled, full, item.streaks), angle, x: box.x, y: box.y, about: [at[0], at[1]], frame: own_, keep }), piece: true, stretch: { from: before / total, to: (before += length) / total, quarter } };
		});
	}
	/** How well boxes along a curve fill its outline: shared area by the area of both. */
	#fit(list: readonly Segment[], pixels: ReadonlySet<number>): number {
		const { cut, frame } = this.#reading, width = cut.source.w, step = 0.25;
		const covered = new Set<string>();
		let shared = 0;
		for (const { at, direction, length, width: wide } of list) {
			const c = Math.cos((direction * Math.PI) / 180), s = Math.sin((direction * Math.PI) / 180);
			for (let along = step / 2; along < length; along += step) for (let side = -wide / 2 + step / 2; side < wide / 2; side += step) {
				const [x, y] = [at[0] + s * along + c * side, at[1] - c * along + s * side], key = `${Math.floor(x / step)},${Math.floor(y / step)}`;
				if (covered.has(key)) continue;
				covered.add(key);
				const [px, py] = toPicture(frame, [x, y]).map(Math.floor);
				if (pixels.has(py * width + px)) shared++;
			}
		}
		const area = step * step, own = pixels.size / frame.cell ** 2;
		return (shared * area) / (own + (covered.size - shared) * area);
	}
	#straight(item: PartInput, own: number[], owner: Int16Array): Work {
		const { sampled } = this.#reading, on = new Uint8Array(this.#w * this.#h);
		for (const k of own) on[k] = 1;
		if (item.role === 'grip' && this.#reading.note.kind === 'picture' && !this.#isSmooth(item)) this.#even(on, owner);
		const joined = Uint8Array.from(owner, (n, k) => Number(!on[k] && n >= 0 && !this.#slanted.has(n)));
		let strange: Uint8Array | undefined;
		const seam = this.#isSmooth(item) ? new Uint8Array(on.length) : undefined;
		if (seam) {
			const other = Uint8Array.from(this.#reading.on, (v, k) => Number(v && !on[k]));
			this.#over.forEach((list, n) => this.#parts[n] !== item && list.forEach((k) => (other[k] = 1)));
			const wrong = item.over ? this.#below : this.#above;
			if (wrong.size) (strange = new Uint8Array(this.#reading.cut.solid.length)), wrong.forEach((i) => (strange![i] = 1));
			other.forEach((v, k) => { if (v) for (const near of [k, ...around(k, this.#w, this.#h)]) if (on[near]) seam[near] = 1; });
		}
		return this.#work(item, { w: this.#w, h: this.#h, on, joined, tones: tonesOf(this.#reading, sampled, on, item.streaks, seam && ((k) => seam[k] === 1), strange), angle: 0, x: 0, y: 0, about: [0, 0], frame: this.#reading.frame, ...(seam ? { seam } : {}), ...(strange ? { strange } : {}) });
	}
	/** Small things that lie on top, a rivet of 2 px: which picture pixels in their areas show what is around them, and which are theirs. */
	#sort(own: number[]): void {
		const { cut, sampled, ink, strokes, on } = this.#reading, lab = (i: number): Lab => [cut.lab[i * 3], cut.lab[i * 3 + 1], cut.lab[i * 3 + 2]], seen = (k: number) => sampled.inside[k].filter((i) => !ink[i] && !strokes[i]), all = new Set(own);
		for (const list of groups(this.#w, this.#h, (k) => all.has(k))) {
			if (list.length > 30) continue;
			const beside = new Set(list.flatMap((k) => around(k, this.#w, this.#h)).filter((k) => on[k] && !all.has(k))), ground = [...beside].flatMap(seen).map(lab), mine = list.flatMap(seen);
			if (ground.length < 8 || !mine.length) continue;
			const middle = [0, 1, 2].map((n) => ground.map((c) => c[n]).sort((a, b) => a - b)[ground.length >> 1]) as unknown as Lab, below = mine.filter((i) => apart(lab(i), middle) < 0.06);
			// All of it alike: then it only stands out, and has no colour of its own.
			if (below.length > mine.length * 0.9 || !below.length) continue;
			for (const i of below) this.#below.add(i);
			for (const k of [...list, ...beside]) for (const i of seen(k)) if (apart(lab(i), middle) >= 0.06) this.#above.add(i);
		}
	}
	/** A stick has straight sides. What sticks out by a pixel here and there comes from the drawn outline and the grid. */
	#even(on: Uint8Array, owner: Int16Array): void {
		const w = this.#w, h = this.#h, tall = isTall({ w, h, on }), [long, wide] = tall ? [h, w] : [w, h], at = (i: number, j: number) => (tall ? i * w + j : j * w + i);
		const runs = Array.from({ length: long }, (_, i) => {
			const own = Array.from({ length: wide }, (_v, j) => j).filter((j) => on[at(i, j)]);
			return own.length ? ([own[0], own[own.length - 1]] as const) : null;
		});
		const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1], mine = [...on.keys()].find((k) => on[k])!, self = owner[mine];
		runs.forEach((run, i) => {
			if (!run) return;
			const near = runs.slice(Math.max(0, i - 5), i + 6).filter((v) => v !== null);
			if (near.length < 6) return;
			const [from, to] = [middle(near.map((v) => v[0])), middle(near.map((v) => v[1]))];
			for (let j = Math.min(from, run[0]); j <= Math.max(to, run[1]); j++) {
				const k = at(i, j), wanted = j >= from && j <= to;
				if (!wanted && on[k]) on[k] = 0;
				else if (wanted && !on[k] && (owner[k] < 0 || owner[k] === self)) on[k] = 1;
			}
		});
	}
	/** The part is sampled again from the picture, on a grid that follows its own direction. */
	#turned(item: PartInput, own: number[], owner: Int16Array, n: number, angle: number): Work {
		const { cut, frame } = this.#reading, w = this.#w;
		const about: Vec2 = [Math.round(own.reduce((sum, k) => sum + (k % w) + 0.5, 0) / own.length), Math.round(own.reduce((sum, k) => sum + Math.floor(k / w) + 0.5, 0) / own.length)];
		// Its root reaches one pixel into what it grows from. Otherwise a gap would open between two grids.
		const wanted = new Set(own);
		for (const k of own) for (const next of [k - 1, k + 1, k - w, k + w]) if (owner[next] >= 0 && owner[next] !== n && Math.abs((next % w) - (k % w)) < 2) wanted.add(next);
		const c = Math.cos((angle * Math.PI) / 180), s = Math.sin((angle * Math.PI) / 180);
		let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
		for (const k of wanted) {
			const [dx, dy] = [(k % w) + 0.5 - about[0], Math.floor(k / w) + 0.5 - about[1]], [x, y] = [dx * c + dy * s, dy * c - dx * s];
			[x1, y1, x2, y2] = [Math.min(x1, x), Math.min(y1, y), Math.max(x2, x), Math.max(y2, y)];
		}
		const box = { x: Math.floor(x1) - 1, y: Math.floor(y1) - 1, w: Math.ceil(x2) - Math.floor(x1) + 2, h: Math.ceil(y2) - Math.floor(y1) + 2 };
		const own_ = turned(frame, about, angle, box), width = cut.source.w;
		const keep = (at: number) => {
			const [gx, gy] = toGrid(frame, [(at % width) + 0.5, Math.floor(at / width) + 0.5]).map(Math.floor);
			if (gx < 0 || gy < 0 || gx >= w || gy >= this.#h) return false;
			// Tips that the straight grid could not show count as well, as long as nobody else has them.
			return wanted.has(gy * w + gx) || (owner[gy * w + gx] < 0 && [gy * w + gx - 1, gy * w + gx + 1, gy * w + gx - w, gy * w + gx + w].some((k) => owner[k] === n));
		};
		const sampled = sample(cut, own_, keep);
		const on = outline(sampled);
		return this.#work(item, { w: box.w, h: box.h, on, joined: new Uint8Array(on.length), tones: tonesOf(this.#reading, sampled, on, item.streaks), angle, x: box.x, y: box.y, about, frame: own_, keep });
	}
	#work(item: PartInput, rest: Omit<Work, 'item' | 'blocks' | 'rest' | 'depths' | 'picture' | 'fine' | 'shades'>): Work {
		return { ...rest, item: { ...item, role: item.role ?? 'mass' }, blocks: [], rest: new Uint8Array(rest.on.length), depths: new Float32Array(rest.on.length), picture: blank(rest.w, rest.h), fine: blank(0, 0), shades: [] };
	}

	/* ---------- colours ---------- */

	#paint(works: Work[]): void {
		const { note, cut } = this.#reading, photo = note.kind === 'picture', F = this.#fine;
		const pools = new Map<string, Work[]>(), looks = new Map<Work, Look>();
		for (const work of works) {
			const name = work.item.ramp ?? work.item.name.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '').slice(0, 24);
			pools.set(name, [...(pools.get(name) ?? []), work]);
		}
		const lightsOf = (own: Work[]) => own.flatMap(({ tones }) => tones.filter((tone): tone is Tone => !!tone && !Number.isNaN(tone.light)));
		if (photo) for (const [name, own] of pools) {
			if (this.#palette.ramps.some((ramp) => ramp.name === name)) continue;
			const cells = oneMaterial(lightsOf(own)), count = own.find(({ item }) => item.shades)?.item.shades ?? (cells.length < 40 ? 4 : 5);
			const known = { name, colors: rampFrom(cells.map(({ color }) => color), count, spanOf(cells.map(({ light }) => light))) };
			this.#palette.ramps.push(known);
			this.#lines.push(`New ramp ${name}: ${known.colors.join(' ')}.`);
		}
		const colors = new Colors(this.#palette), ramps = photo ? [...pools.keys()].map((name) => ({ name, shades: colors.ramp(name) })) : [];
		if (photo) for (const [name, own] of pools) {
			const span = spanOf(oneMaterial(lightsOf(own)).map(({ light }) => light));
			for (const part of new Set(own.map(({ item }) => item.name))) {
				const mine = own.filter(({ item }) => item.name === part);
				for (const [work, look] of this.#looks(mine, ramps.find((ramp) => ramp.name === name)!, ramps.filter((ramp) => ramp.name !== name), span)) looks.set(work, look);
			}
		}
		for (const [name, own] of pools) for (const work of own) {
			const { on, w, h, item, picture } = work;
			const legend = new Map<string, Rgba>(), look = looks.get(work);
			if (look) {
				colors.ramp(name).forEach(({ color }, i) => legend.set(LETTERS[i], color));
				look.near.forEach((shade, k) => shade && picture.data.set(shade.color, k * 4));
				work.shades = look.near.map((shade) => (!shade ? '_' : shade.ramp === name ? LETTERS[shade.step - 1] : shade.letter ?? '#'));
			} else {
				const { data } = cut.source;
				on.forEach((v, k) => v && picture.data.set(data.subarray(k * 4, k * 4 + 4), k * 4));
				work.shades = [...on].map((v) => (v ? '#' : '_'));
			}
			const fine = (work.fine = larger(picture, F));
			look?.close?.forEach((shade, k) => shade && fine.data.set(shade.color, k * 4));
			const first = trim(picture), [x, y] = item.rows_at ?? [first.x + (work.angle ? work.x : 0), first.y + (work.angle ? work.y : 0)];
			work.corner = [x, y];
			if (!item.rows) continue;
			const [ox, oy] = work.angle ? [work.x, work.y] : [0, 0];
			item.rows.forEach((row, dy) => [...row].forEach((char, dx) => {
				if (char === '.' || char === ' ') return;
				const [px, py] = [x + dx - ox, y + dy - oy], k = py * w + px;
				if (px < 0 || py < 0 || px >= w || py >= h) {
					if (char === '_') return;
					throw new ToolError('BAD_INPUT', `"${item.name}" row ${dy + 1} runs out of the grid at ${x + dx},${y + dy}.`, `The grid is ${w}x${h}. Rows start at rows_at, here ${x},${y}.`);
				}
				// Pixels that a later part has taken since.
				if (!work.angle && work.joined[k]) return;
				if (char === '_') {
					on[k] = 0;
					picture.data.fill(0, k * 4, k * 4 + 4);
				} else {
					const color = legend.get(char) ?? (/[a-zA-Z]/.test(char) ? colors.parse(char) : undefined);
					if (!color) throw new ToolError('BAD_INPUT', `"${item.name}" row ${dy + 1} uses "${char}", which stands for no colour.`, `Known: ${[...legend.keys()].join('')} for ramp ${name}, letters of the palette, . and _.`);
					on[k] = 1;
					picture.data.set(color, k * 4);
				}
				work.shades[k] = char;
				for (let i = 0; i < F * F; i++) fine.data.set(picture.data.subarray(k * 4, k * 4 + 4), ((py * F + Math.floor(i / F)) * fine.w + px * F + (i % F)) * 4);
			}));
		}
	}

	/** The colour of every model pixel of a part, and of every texture pixel where the texture is finer. The outline stays that of the boxes. */
	#looks(works: Work[], own: Ramp, others: Ramp[], span: [number, number]): Map<Work, Look> {
		const { item } = works[0], wish = item.finish ?? USUAL[item.role], hoop = works.length === 1 && this.#isSmooth(item) && roundOf(works[0].on, { w: works[0].w, s: 1, x0: 0, y0: 0 })?.hole,
			// The sides of a hoop get their borders one by one, along the boxes.
			kind: Finish = hoop && wish === 'planes' ? 'soft' : wish, steps = own.shades.length, labs = (ramp: Ramp) => ramp.shades.map(({ color: [r, g, b] }) => toLab(r, g, b));
		const at = (F: number) => {
			const surfaces = works.map((work): Surface & { tones: (Tone | null)[] } => {
				const [w, h] = [work.w * F, work.h * F], on = F === 1 ? work.on : Uint8Array.from({ length: w * h }, (_, k) => work.on[Math.floor(k / w / F) * work.w + Math.floor((k % w) / F)]);
				const tones = F === 1 ? work.tones : tonesOf(this.#reading, sample(this.#reading.cut, { ...work.frame, cell: work.frame.cell / F, w, h }, work.keep), on, item.streaks, work.seam && ((k) => work.seam![Math.floor(k / w / F) * work.w + Math.floor((k % w) / F)] === 1), work.strange);
				// A part uses its whole ramp, or nearly: parts of one material in one picture differ less than their drawing may.
				const lights = tones.flatMap((tone) => (tone && !Number.isNaN(tone.light) ? [tone.light] : [])), mine = lights.length > 8 ? spanOf(lights) : span, [low, high] = [0, 1].map((i) => span[i] * 0.4 + mine[i] * 0.6);
				const light = Float32Array.from(on, (v, k) => {
					const tone = tones[k];
					return !v ? 0 : !tone || Number.isNaN(tone.light) ? 0.4 : Math.max(0, Math.min(1, (tone.light - low) / Math.max(0.02, high - low)));
				});
				const inside = kind === 'blade' ? depthInside(w, h, F === 1 ? both(work) : larger1(both(work), work.w, F)).map((d) => (d - 0.5) / F + 0.5) : undefined;
				return { w, h, on, light, fine: F, tones, ...(inside ? { inside, along: alongOf(work, F).along } : {}), ...(kind === 'horn' || (kind === 'plates' && work.stretch) ? { ...alongOf(work, F), across: turnedAcross(work, w, h, on) } : {}) };
			});
			// One side of a claw is lit from its root to its tip, not each piece as it likes.
			const lit = kind === 'horn' && works[0].stretch ? Math.sign(surfaces.reduce((sum, s) => sum + litSide(s, s.across!) * s.w * s.h, 0)) || -1 : undefined;
			return surfaces.map((surface): (Shade | null)[] => {
				const { w, h, on, tones } = surface;
				const shades = kind === 'picture' ? shadesOf(tones.flatMap((tone, k) => (tone && !Number.isNaN(tone.light) ? [{ k, light: tone.light }] : [])), w, h, steps, span, 2, F > 1 ? 3 : 2) : finish(kind, lit ? { ...surface, lit } : surface, steps);
				const strange = accents(surface, tones.map((tone) => (tone && !Number.isNaN(tone.light) ? tone.color : null)), labs(own), others.map(labs));
				return [...on].map((v, k) => {
					if (!v) return null;
					const other = others[strange[k]];
					if (!other) return own.shades[(shades instanceof Map ? shades.get(k) : shades[k]) ?? 0];
					const list = labs(other), color = tones[k]!.color;
					return other.shades[list.reduce((best, lab, i) => (apart(lab, color) < apart(list[best], color) ? i : best), 0)];
				});
			});
		};
		const near = at(1), close = this.#fine > 1 ? at(this.#fine) : undefined;
		return new Map(works.map((work, i) => [work, { near: near[i], close: close?.[i] }]));
	}

	/* ---------- thickness ---------- */

	#deepen(all: Work[]): Work[] {
		const { detail: level } = this.#options, smooth = all.filter(({ item }) => this.#isSmooth(item));
		if (smooth.length) {
			const drawn = all.filter((work) => !smooth.includes(work));
			this.#boxes(drawn, all, drawn.length * 3 + 1);
			return [...this.#slabs(smooth, all, SMOOTH[level]), ...drawn];
		}
		this.#boxes(all, all);
		return all;
	}
	/** What each part should be like, seen from the side. */
	#bodies(works: Work[]): Body[] {
		const bodies = works.map((work) => this.#body(work, works));
		// A guard that is as thin as the blade looks cut from the same sheet. Half a pixel proud on each side is enough.
		const blade = Math.max(0, ...bodies.filter((_, i) => works[i].item.role === 'blade').map((body) => body.depth));
		works.forEach(({ item }, i) => item.role === 'mass' && item.depth === undefined && blade && (bodies[i].depth = Math.max(bodies[i].depth, blade + 1)));
		// The end of a grip is no guard.
		const grips = bodies.filter((_, i) => works[i].item.role === 'grip').map((body) => body.depth);
		if (blade && grips.length) works.forEach(({ item }, i) => /pommel|butt/i.test(item.name) && item.depth === undefined && (bodies[i].depth = Math.min(bodies[i].depth, Math.max(...grips))));
		return bodies;
	}
	#boxes(works: Work[], all: Work[], room?: number): void {
		const { detail } = this.#options, fine = FINE[detail], flat = works.filter(({ item, angle, piece }) => !angle && !piece && !item.over);
		const kind = this.#java || /item/.test(this.#snapshot.meta.target ?? '') ? 'item' : 'entity';
		const most = this.#options.cubes ?? LEVELS[detail].most[kind], budget = room ?? Math.max(works.length, most - Math.ceil(works.length * 1.6));
		const every = this.#bodies(all), bodies = works.map((work) => every[all.indexOf(work)]);
		this.#warn(works, bodies);
		const plain = works.map((work, i) => thickness(work, bodies[i]));
		const ground = new Uint8Array(this.#w * this.#h);
		flat.forEach((work) => plain[works.indexOf(work)].forEach((d, k) => d && (ground[k] = d)));
		works.forEach((work, i) => {
			if (!work.item.over) return;
			// On top of the thickest place it covers.
			const under = Math.max(0, ...ground.filter((_, k) => (work.angle || work.piece ? Math.hypot((k % this.#w) - work.about[0], Math.floor(k / this.#w) - work.about[1]) < 4 : touches(work, k))));
			const high = Math.max(...plain[i]);
			plain[i] = plain[i].map((d, k) => (work.on[k] ? Math.max(1, d - high + under + 2 * work.item.over!) : 0));
		});
		for (const work of works) if (work.piece) Object.assign(work, { blocks: [{ x: 0, y: 0, w: work.w, h: work.h, depth: work.item.over ? Math.max(...plain[works.indexOf(work)]) : this.#clawDepth(work, bodies[works.indexOf(work)].depth) }] });
		let least = fine.least;
		for (; ; least++) {
			works.forEach((work, i) => !work.piece && Object.assign(work, boxes(work.w, work.h, work.on, plain[i], Math.min(work.item.depth ? Math.max(fine.least, Math.ceil(least / 3)) : work.item.role === 'blade' ? Math.min(least, 8) : least, Math.max(2, Math.floor(work.on.reduce((a, b) => a + b, 0) / 5))))));
			const count = works.reduce((sum, { blocks }) => sum + blocks.length, 0);
			if (count <= budget || least >= 24) {
				if (least > fine.least + 3) this.#lines.push(`To stay near ${most} cubes, boxes below ${least} px were left to the flat drawing in the middle. If small claws or tips became flat, give them a depth, or agree on more cubes in the brief (limits.cubes).`);
				break;
			}
		}
		for (const work of works) for (const { x, y, w, h, depth } of work.blocks) for (let row = y; row < y + h; row++) work.depths.fill(depth, row * work.w + x, row * work.w + x + w);
	}
	/** Smooth parts become slanted boxes. All of them show one drawing, the one the part was painted as, so nothing breaks off at their edges. */
	#slabs(works: Work[], all: Work[], { most, least, tolerance, layers }: (typeof SMOOTH)[Detail]): Work[] {
		const every = this.#bodies(all), bodies = works.map((work) => every[all.indexOf(work)]), F = this.#fine, limits = limitsOf(this.#snapshot);
		this.#warn(works, bodies);
		const edited = (work: Work) => new Map([...[...this.#moved].filter(([, n]) => this.#parts[n] === work.item).map(([k]) => [k, true] as const), ...[...work.on.keys()].filter((k) => work.on[k] !== work.before![k]).map((k) => [k, work.on[k] === 1] as const)]);
		const { slabs, roots, lines } = slabsOf(this.#reading, works.map((work, i) => ({ item: work.item, body: bodies[i], edited: edited(work) })), {
			budget: this.#options.cubes ?? most, least, tolerance, layers, ...(limits.angles ? { step: 22.5, slack: 0.35 } : {}),
		});
		this.#lines.push(...lines);
		return works.flatMap((master, i) => slabs[i].map((slab, n): Work => {
			const w = Math.max(1, Math.ceil(slab.w - 0.01)), h = Math.max(1, Math.ceil(slab.h - 0.01)), on = new Uint8Array(w * h).fill(1), fine = blank(w * F, h * F), picture = blank(w, h), c = Math.cos((slab.angle * Math.PI) / 180), s = Math.sin((slab.angle * Math.PI) / 180), grow = master.item.swell ?? 1, root = roots[i];
			const kind = master.item.finish ?? USUAL[master.item.role], shades = kind === 'picture' || kind === 'soft' || Math.min(slab.w, slab.h) < 2.4 ? undefined : this.#palette.ramps.find(({ name }) => name === master.item.ramp)?.colors.map((color) => parseHex(color)!), off = (a: ArrayLike<number>, b: ArrayLike<number>) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
			const framed = shades && ((color: Uint8Array | Uint8ClampedArray, by: number) => shades[Math.max(0, Math.min(shades.length - 1, shades.reduce((best, shade, i) => (off(shade, color) < off(shades[best], color) ? i : best), 0) + by))]);
			picture.data.fill(255);
			for (let k = 0; k < fine.w * fine.h; k++) {
				const u = ((k % fine.w) + 0.5) / F - slab.w / 2, v = (Math.floor(k / fine.w) + 0.5) / F - slab.h / 2, [x, y] = [slab.x + u * c - v * s, slab.y + v * c + u * s];
				const from = nearestOn(master, F, (root[0] + (x - root[0]) / grow) * F, (root[1] + (y - root[1]) / grow) * F);
				fine.data.set(master.fine.data.subarray(from * 4, from * 4 + 4), k * 4);
				if (!fine.data[k * 4 + 3]) fine.data[k * 4 + 3] = 255;
				// The rim of a shield, a hoop: each side has a lit and a dark border of its own, straight along the box.
				if (!slab.out || !framed) continue;
				const way = (x - slab.x) * slab.out[0] + (y - slab.y) * slab.out[1], deep = Math.min(slab.w, slab.h), side = way > deep / 2 - 1 ? 1 : way < 1 - deep / 2 ? -1 : 0;
				if (side) fine.data.set(framed(fine.data.subarray(k * 4, k * 4 + 4), side * (slab.out[1] < 0.4 ? 1 : -1)), k * 4);
			}
			return {
				...master, w, h, on, joined: new Uint8Array(w * h), tones: [], angle: slab.angle, x: -slab.w / 2, y: -slab.h / 2, about: [slab.x, slab.y], blocks: [{ x: 0, y: 0, w: slab.w, h: slab.h, depth: slab.depth }], rest: new Uint8Array(w * h), depths: new Float32Array(w * h).fill(slab.depth),
				picture, fine, shades: new Array<string>(w * h).fill('#'), piece: true, slab: { master, first: n === 0, pivot: root },
			};
		}));
	}
	#asDrawn(work: Work): TracePlan['drawings'][number] {
		const shown = trim(work.picture), F = this.#fine;
		return {
			name: work.item.name, picture: cut(work.fine, shown.x * F, shown.y * F, shown.picture.w * F, shown.picture.h * F), x: shown.x, y: shown.y, angle: 0,
			rows: Array.from({ length: shown.picture.h }, (_, y) => work.shades.slice((shown.y + y) * work.w + shown.x, (shown.y + y) * work.w + shown.x + shown.picture.w).join('')),
		};
	}
	/** A weapon that cuts, seen flat: everything about it is thin, however broad it is in the picture. */
	#cuts(works: Work[]): boolean {
		return works.some(({ item }) => item.role === 'blade') && Math.max(this.#w, this.#h) > 1.4 * Math.min(this.#w, this.#h);
	}
	#body(work: Work, works: Work[]): Body {
		const { item, on, w, h } = work, { role } = item, fine = FINE[this.#options.detail], long = Math.max(this.#w, this.#h);
		const wide = widthOf(on, w, h), whole = Math.max(...works.map((other) => widthOf(other.on, other.w, other.h))), big = long / 48;
		const limit = (v: number, low: number, high: number) => Math.max(low, Math.min(high, Math.round(v * 2) / 2));
		const plate = limit(whole > 10 ? 2 : 1, 1, 2);
		// Broad in the picture says nothing about how deep it is: a guard as wide as a hand is still a plate.
		const broad = Math.max(...Array.from({ length: h }, (_, y) => on.subarray(y * w, y * w + w).reduce((sum, v) => sum + v, 0))), body = limit(Math.max(wide * 1.6, broad), 2, 48), bodied = works.some((other) => other.item.role === 'body');
		const usual: Record<Role, number> = this.#cuts(works) ? {
			body,
			blade: limit(wide * 0.35, 1, slim('blade', long).usual), mass: limit(wide * 0.6, 1.5, slim('guard', long).usual), grip: limit(wide, 1, slim('grip', long).usual),
			spike: limit(wide * 0.7, 1, slim('claw', long).usual), gem: slim('guard', long).usual, plate: Math.min(plate, slim('blade', long).usual), drawing: 0,
		} : {
			body,
			blade: limit(wide * 0.22 * fine.deep, 1, 2 + big), mass: bodied ? limit(wide * 0.9, 2, 48) : limit(wide * 0.6 * fine.deep, 2, 6 * Math.max(1, big)), grip: limit(wide, 1, 4 * Math.max(1, big)),
			spike: limit(wide * 0.8, 1, 4 * Math.max(1, big)), gem: limit(wide * 0.8, 2, 6), plate, drawing: 0,
		};
		const depth = item.depth ?? usual[role], form = role === 'drawing' || !depth ? 'flat' : role === 'blade' ? 'sharp' : role === 'plate' ? 'plate' : role === 'body' && item.cross === 'square' ? 'square' : 'round';
		const sides: Side[] | undefined = item.sharp;
		return { form, depth, edge: Math.min(1, depth), exact: item.depth !== undefined || (role !== 'body' && this.#cuts(works)), own: role === 'body', wide, bevel: item.bevel ?? Math.max(1, Math.min(3, Math.round(wide / 5))), steps: Math.max(fine.steps, role === 'body' ? 5 : depth >= 6 ? 3 : 2, item.bevel ? 5 : 0), ...(sides ? { sides } : {}) };
	}
	/** The boxes along a claw get thinner with it, down to one pixel at the tip. */
	#clawDepth({ item, w, h, stretch }: Work, depth: number): number {
		const wide = stretch && stretch.quarter % 2 ? h : w, at = stretch ? (stretch.from + stretch.to) / 2 : 0;
		const full = Math.min(depth, item.depth === undefined ? wide : depth);
		return Math.max(1, Math.round(full * (1 - 0.6 * Math.max(0, at - 0.25)) * 2) / 2);
	}
	/** Whoever asks for more than hand-made weapons have should know it before the first look. */
	#warn(works: Work[], bodies: Body[]): void {
		if (!this.#cuts(works)) return;
		const long = Math.max(this.#w, this.#h), kinds = { blade: 'blade', mass: 'guard', gem: 'guard', grip: 'grip', spike: 'claw' } as const;
		const thick = new Map<string, string>();
		works.forEach(({ item }, i) => {
			const kind = kinds[item.role as keyof typeof kinds];
			if (kind && item.depth !== undefined && bodies[i].depth > slim(kind, long).most) thick.set(item.name, `${item.name} ${bodies[i].depth} (usual ${slim(kind, long).usual}, at most ${slim(kind, long).most})`);
		});
		if (thick.size) this.#lines.push(`Thicker than on hand-made weapons of this length: ${[...thick.values()].join(', ')}. Leave depth out and it follows from the length.`);
	}

	/* ---------- cubes ---------- */

	#build(works: Work[]): TracePlan {
		const { note } = this.#reading, limits = limitsOf(this.#snapshot);
		const at: Vec3 = [...(this.#options.at ?? note.at ?? (this.#java ? [8, this.#h <= 32 ? 0 : Math.max(-16, 32 - this.#h), 8] : [0, 0, 0]))];
		// A turned box begins outside the picture before it is turned, and the room of a Java model counts that.
		if (this.#java && !this.#options.at && !note.at) {
			const turned = works.filter(({ slab }) => slab), high = Math.max(...turned.map(({ about, blocks }) => this.#h - about[1] + blocks[0].h / 2)), low = Math.min(...turned.map(({ about, blocks }) => this.#h - about[1] - blocks[0].h / 2));
			if (at[1] + high > 32) at[1] = Math.floor((32 - high) * 2) / 2;
			if (at[1] + low < -16) at[1] = Math.ceil((-16 - low) * 2) / 2;
		}
		const corner: Vec2 = [at[0] + this.#w / 2, at[1] + this.#h];
		const moved = !!note.at && note.at.some((v, i) => Math.abs(v - at[i]) > 1e-4);
		const built: Record<string, string> = {}, skins: Skin[] = [], freed = new Set<string>(), after: (() => void)[] = [], drawings: TracePlan['drawings'] = [];
		const texture = this.#texture();
		let turn = 0, sheets = 0;
		const F = this.#fine, part = ({ fine }: Work, { x, y, picture }: ReturnType<typeof trim>) => cut(fine, x * F, y * F, picture.w * F, picture.h * F);
		for (const item of new Set(works.map((work) => work.item.name))) {
			const own = works.filter((work) => work.item.name === item), [first] = own;
			const made = own.map((work) => {
				const { angle, blocks, rest, picture, fine, w } = work, lift = !work.slab && (angle || work.piece) ? SHIFTS[turn++ % SHIFTS.length] : 0;
				const shown = trim(picture), sides = blocks.map((block) => this.#sides(work, { ...block, w: Math.ceil(block.w - 0.01), h: Math.ceil(block.h - 0.01) }));
				const rows = Array.from({ length: shown.picture.h }, (_, y) => work.shades.slice((shown.y + y) * w + shown.x, (shown.y + y) * w + shown.x + shown.picture.w).join(''));
				return { work, lift, shown, sides, rows, print: [angle, work.about, work.x, work.y, lift, blocks, sides.map((s) => Object.entries(s).map(([face, p]) => [face, Buffer.from(p!.data).toString('base64')])), Buffer.from(rest).toString('base64'), Buffer.from(fine.data).toString('base64')] };
			});
			const hash = (what: unknown) => createHash('sha1').update(JSON.stringify(what)).digest('base64').slice(0, 10);
			// Which pixels it has, and what became of them. Only the first decides whether a part nobody named has to follow.
			const [place_, look] = [hash([at, own.map(({ angle, about, x, y, w, on }) => [angle, about, x, y, w, Buffer.from(on).toString('base64')])]), hash(made.map((m) => m.print))];
			made.forEach(({ work, shown, rows }, i) => work.slab ? work.slab.first && drawings.push(this.#asDrawn(work.slab.master)) : drawings.push({ name: item, picture: part(work, shown), rows, x: shown.x + (work.angle ? work.x : 0), y: shown.y + (work.angle ? work.y : 0), angle: work.angle, ...(work.piece ? { piece: i + 1 } : {}) }));
			const bone = this.#draft.taken('bone', item) as DraftBone | undefined;
			const [placeBefore, lookBefore] = (note.built[item] ?? '').split(' '), asked = this.#options.named.includes(item);
			if (bone && !moved && placeBefore === place_ && (!asked || lookBefore === look)) {
				built[item] = note.built[item];
				continue;
			}
			built[item] = `${place_} ${look}`;
			if (bone && !asked && !moved) this.#lines.push(`${item} was built again too, because its pixels changed. Paint and edits on it are gone.`);

			const loose = first.angle || first.piece, pivot = first.slab ? tidy([corner[0] - first.slab.pivot[0], corner[1] - first.slab.pivot[1], at[2]]) : tidy([corner[0] - (loose ? first.about[0] : made[0].shown.x + made[0].shown.picture.w / 2), corner[1] - (loose ? first.about[1] : made[0].shown.y + made[0].shown.picture.h), at[2]]);
			let holder = bone;
			if (holder) {
				const mine = new RegExp(`^${item.replace(/[^\w]/g, '\\$&')}(_\\d+|_rim)?$`);
				for (const cube of this.#draft.childrenOf(holder.uuid)) if (cube.kind === 'cube' && mine.test(cube.name)) {
					freed.add(cube.uuid);
					this.#draft.remove(cube);
				}
				holder.pivot = pivot;
			} else holder = this.#draft.insert(this.#draft.newBone({ name: item, pivot }));
			const count = own.reduce((sum, { blocks }) => sum + blocks.length, 0);
			let number = 0;
			for (const { work, lift, shown, sides } of made) {
				const { angle, piece, blocks, rest, fine, about } = work, free = angle !== 0 || !!piece;
				const hinge = tidy([corner[0] - about[0], corner[1] - about[1], at[2]]);
				const place = (x: number, y: number, bw: number, bh: number, depth: number, name: string, aside = 0): DraftCube => {
					const [left, top] = free ? [hinge[0] - work.x - x, hinge[1] - work.y - y] : [corner[0] - x, corner[1] - y];
					const from = tidy([left - bw, top - bh, at[2] - depth / 2 + lift + aside]), to = tidy([left, top, at[2] + depth / 2 + lift + aside]);
					checkBounds(name, from, to, limits);
					const cube = this.#draft.insert(this.#draft.newCube({ name, parent: holder!.uuid, from, to, rotation: [0, 0, angle], origin: angle ? hinge : tidy([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2]), boxUv: false }));
					for (const face of FACES) cube.faces[face] = { ...cube.faces[face], uv: [0, 0, 0, 0], texture: null, rotation: 0, cullface: '' };
					this.#uuids.push(cube.uuid);
					return cube;
				};
				// The picture of the part stays in one piece on the texture, so that it can be repainted like any sprite.
				const sheet = dummy(part(work, shown));
				skins.push(sheet);
				blocks.forEach((block, i) => {
					const cube = place(block.x, block.y, block.w, block.h, block.depth, count > 1 ? `${item}_${++number}` : item);
					after.push(() => {
						// A part that is the mirror image of another one shares its drawing, and counts from the other corner.
						const [x, y, x2, y2] = sheet.cube.faces.north.uv, [sx, sy] = [Math.sign(x2 - x) || 1, Math.sign(y2 - y) || 1], [l, t] = [x + sx * (block.x - shown.x), y + sy * (block.y - shown.y)], [r, b] = [l + sx * block.w, t + sy * block.h];
						cube.faces.north = { ...cube.faces.north, uv: [l, t, r, b], texture: texture.uuid };
						cube.faces.south = { ...cube.faces.south, uv: [r, t, l, b], texture: texture.uuid };
					});
					for (const [face, side] of Object.entries(sides[i]) as [FaceName, Picture][]) {
						const skin = dummy(side);
						skins.push(skin);
						after.push(() => {
							// Of half a pixel only half is shown, so that its pixels stay as large as all others.
							const uv = [...skin.cube.faces.north.uv] as Vec4, lying = face === 'up' || face === 'down', short = Math.ceil(block.depth) - block.depth, off = lying ? Math.ceil(block.w - 0.01) - block.w : Math.ceil(block.h - 0.01) - block.h;
							// A side that is the mirror image of another one shares its pixels, and its corners are the other way round.
							const way = [Math.sign(uv[2] - uv[0]) || 1, Math.sign(uv[3] - uv[1]) || 1];
							if (short) uv[lying ? 3 : 2] -= short * way[lying ? 1 : 0];
							// A slanted box is as long as its edge, not a number of whole pixels. These two sides are drawn from its other end.
							if (off > 0) lying ? (uv[0] += off * way[0]) : (uv[3] -= off * way[1]);
							cube.faces[face] = { ...cube.faces[face], uv, texture: texture.uuid };
						});
					}
				});
				if (!rest.some(Boolean)) continue;
				// Straight parts share no pixel, so their drawings share one plane. A step between two of them would be a slit seen from the side.
				const small = blank(fine.w, fine.h);
				for (let k = 0; k < fine.w * fine.h; k++) if (rest[Math.floor(k / fine.w / F) * work.w + Math.floor((k % fine.w) / F)]) small.data.set(fine.data.subarray(k * 4, k * 4 + 4), k * 4);
				const { picture: flat, x: fx, y: fy } = trim(small), cube = place(fx / F, fy / F, flat.w / F, flat.h / F, 0, count ? `${item}_rim` : item, free ? SHIFTS[sheets++ % SHIFTS.length] : 0);
				if (this.#java && !count) cube.shade = false;
				const skin = dummy(flat);
				skins.push(skin);
				after.push(() => {
					const uv = skin.cube.faces.north.uv as Vec4;
					cube.faces.north = { ...cube.faces.north, uv: [...uv], texture: texture.uuid };
					cube.faces.south = { ...cube.faces.south, uv: [uv[2], uv[1], uv[0], uv[3]], texture: texture.uuid };
				});
			}
			const deep = [...new Set(own.flatMap(({ blocks }) => blocks.map(({ depth }) => depth)))].sort((a, b) => a - b), spare = own.reduce((sum, { rest }) => sum + rest.reduce((a, b) => a + b, 0), 0);
			this.#lines.push(`${item}: ${count} box${count === 1 ? '' : 'es'}${first.slab ? ' along its outline' : first.piece ? ' along its curve' : ''}${deep.length ? `, ${first.slab && deep.length > 3 ? `${deep[0]} to ${deep[deep.length - 1]}` : deep.join('/')} px thick` : ''}${spare ? `, ${spare} px as a flat drawing${count ? ' in their middle plane' : ''}` : ''}${first.angle && !first.piece && !first.slab ? `, turned by ${first.angle} degrees` : ''}.`);
		}
		this.#clear(works, freed);
		// Tall pictures first: they fill the sheet best.
		skins.sort((a, b) => b.faces.north!.h - a.faces.north!.h || b.faces.north!.w - a.faces.north!.w);
		const layout = layOut(this.#snapshot, texture.known, skins, freed, this.#java, F);
		for (const set of after) set();
		const { uvWidth, uvHeight } = this.#snapshot.project, grown = layout.size[0] !== uvWidth || layout.size[1] !== uvHeight;
		const change = this.#draft.change(this.#options.label);
		return {
			sketch: {
				label: this.#options.label, basis: change.basis, create: change.create, update: change.update, remove: change.remove, patches: layout.patches,
				texture: { uuid: texture.uuid, ...(texture.known ? {} : { create: { name: texture.name, width: layout.size[0] * F, height: layout.size[1] * F } }) },
				...(grown ? { size: layout.size } : {}),
			},
			lines: this.#lines, palette: this.#palette, uuids: this.#uuids, drawings,
			note: { ...note, parts: this.#parts.map((part) => (part.rows && !part.rows_at ? { ...part, rows_at: works.find(({ item }) => item.name === part.name)?.corner } : part)), at, built },
		};
	}
	/** Parts that were traced before and are gone from the list. */
	#clear(works: Work[], freed: Set<string>): void {
		for (const name of Object.keys(this.#reading.note.built)) {
			if (works.some(({ item }) => item.name === name)) continue;
			const bone = this.#draft.taken('bone', name) as DraftBone | undefined;
			if (!bone) continue;
			for (const node of this.#draft.subtree(bone)) if (node.kind === 'cube') freed.add(node.uuid);
			this.#draft.remove(bone);
			this.#lines.push(`${name} was taken away.`);
		}
	}

	/**
	 * The narrow sides of a box that stand out from the rest of its part, each as seen from outside. Where another part begins
	 * the side is painted as well: that part may be changed or moved, and then a missing side would be a hole.
	 */
	#sides({ w, h, fine, on, depths }: Work, { x, y, w: bw, h: bh, depth }: Block): Partial<Record<FaceName, Picture>> {
		const out: Partial<Record<FaceName, Picture>> = {};
		const lower = (px: number, py: number) => (px < 0 || py < 0 || px >= w || py >= h ? 0 : depths[py * w + px]) < depth;
		const range = (n: number) => Array.from({ length: n }, (_, i) => i);
		// From here on everything counts in texture pixels. The sheet has room for whole model pixels only.
		const F = this.#fine, [left, top, wide, tall, D] = [x * F, y * F, bw * F, bh * F, Math.ceil(depth) * F];
		/** Pixel at this place along the side, `deep` pixels behind the front. Both flat sides look alike, so it counts from the nearer one. */
		const show = (px: number, py: number, dx: number, dy: number, deep: number): number => {
			for (let n = Math.min(deep, D - 1 - deep); n > 0; n--) {
				const [nx, ny] = [px + dx * n, py + dy * n];
				if (nx >= 0 && ny >= 0 && nx < w * F && ny < h * F && on[Math.floor(ny / F) * w + Math.floor(nx / F)]) return ny * fine.w + nx;
			}
			return py * fine.w + px;
		};
		const side = (face: FaceName, sw: number, sh: number, from: (tx: number, ty: number) => number) => {
			const target = (out[face] = blank(sw, sh));
			for (let ty = 0; ty < sh; ty++) for (let tx = 0; tx < sw; tx++) {
				const k = from(tx, ty) * 4;
				target.data.set(fine.data.subarray(k, k + 4), (ty * sw + tx) * 4);
			}
		};
		if (range(bh).some((i) => lower(x + bw, y + i))) side('west', D, tall, (n, i) => show(left + wide - 1, top + i, -1, 0, n));
		if (range(bh).some((i) => lower(x - 1, y + i))) side('east', D, tall, (n, i) => show(left, top + i, 1, 0, D - 1 - n));
		if (range(bw).some((i) => lower(x + i, y - 1))) side('up', wide, D, (i, n) => show(left + wide - 1 - i, top, 0, 1, n));
		if (range(bw).some((i) => lower(x + i, y + bh))) side('down', wide, D, (i, n) => show(left + wide - 1 - i, top + tall - 1, 0, -1, D - 1 - n));
		return out;
	}

	#texture(): { uuid: string; name: string; known?: Texture } {
		const { textures, project } = this.#snapshot, asked = this.#options.texture;
		const plain = textures.filter((t) => !/_(glowmask|eyes|emissive)(\.png)?$/i.test(t.name) && t.frameTime === undefined);
		const known = asked ? resolveRef(textures, asked, 'texture') : plain.length > 1 && !project.singleTexture ? plain.find((t) => this.#used(t)) ?? plain[0] : plain[0];
		if (known) return { uuid: known.uuid, name: known.name, known };
		return { uuid: crypto.randomUUID(), name: project.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'texture' };
	}
	#used(texture: Texture): boolean {
		const traced = Object.keys(this.#reading.note.built), bones = new Set(this.#snapshot.bones.filter(({ name }) => traced.includes(name)).map(({ ref }) => ref));
		return this.#snapshot.cubes.some((cube) => cube.parent && bones.has(cube.parent) && FACES.some((face) => cube.faces[face].texture === texture.ref));
	}
}
type Shade = Colors['shades'][number];
interface Ramp {
	name: string;
	shades: Shade[];
}
interface Look {
	near: (Shade | null)[];
	close?: (Shade | null)[];
}
const USUAL: Record<Role, Finish> = { blade: 'blade', body: 'planes', mass: 'planes', grip: 'round', spike: 'horn', gem: 'planes', plate: 'planes', drawing: 'picture' };

const both = ({ on, joined }: Pick<Work, 'on' | 'joined'>) => Uint8Array.from(on, (v, k) => v | joined[k]);
const larger1 = (map: Uint8Array, w: number, by: number) => Uint8Array.from({ length: map.length * by * by }, (_, k) => map[Math.floor(k / (w * by) / by) * w + Math.floor((k % (w * by)) / by)]);

/** Without the few pixels of quite another colour, a glowing crack in black armour. They would give the ramp a shade that does not belong to it. */
function oneMaterial(cells: Tone[]): Tone[] {
	const middle = (n: 1 | 2) => cells.map(({ color }) => color[n]).sort((a, b) => a - b)[cells.length >> 1], [a, b] = [middle(1), middle(2)];
	const kept = cells.filter(({ color }) => Math.hypot(color[1] - a, color[2] - b) < 0.055);
	return kept.length > cells.length * 0.65 ? kept : cells;
}
/** How far every pixel is from where the part grows out of the rest. */
function alongOf({ w, h, on, joined, stretch, tones }: Work, F: number): { along: Float32Array; reach: number } {
	const out = new Float32Array(w * F * h * F), coarse = new Float32Array(w * h).fill(-1);
	if (stretch) {
		const [W, H] = [w * F, h * F];
		const reach = [H, W, H, W][stretch.quarter] / (stretch.to - stretch.from);
		return { reach, along: out.map((_, k) => {
			const x = (k % W) + 0.5, y = Math.floor(k / W) + 0.5, t = [(H - y) / H, x / W, y / H, (W - x) / W][stretch.quarter];
			return stretch.from + t * (stretch.to - stretch.from);
		}) };
	}
	let list = [...on.keys()].filter((k) => on[k] && [k - 1, k + 1, k - w, k + w].some((n) => joined[n]));
	if (!list.length) {
		// Nothing to grow out of: the darker end is the root.
		const tall = isTall({ w, h, on }), place = (k: number) => (tall ? Math.floor(k / w) : k % w), own = [...on.keys()].filter((k) => on[k]), ends = [Math.min(...own.map(place)), Math.max(...own.map(place))];
		const light = (end: number) => own.filter((k) => Math.abs(place(k) - end) <= (ends[1] - ends[0]) / 4).reduce((sum, k, _, all) => sum + (tones[k]?.light || 0) / all.length, 0);
		list = own.filter((k) => place(k) === (light(ends[0]) <= light(ends[1]) ? ends[0] : ends[1]));
	}
	for (const k of list) coarse[k] = 0;
	for (const k of list) for (const n of [k % w ? k - 1 : -1, k % w < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && on[n] && coarse[n] < 0) (coarse[n] = coarse[k] + 1), list.push(n);
	const far = Math.max(1, ...coarse);
	return { reach: far * F, along: out.map((_, k) => Math.max(0, coarse[Math.floor(k / (w * F) / F) * w + Math.floor((k % (w * F)) / F)]) / far) };
}
/** Across the way it grows, seen from its root: -1 is its left side. */
function turnedAcross({ stretch }: Work, w: number, h: number, on: Uint8Array): Float32Array {
	if (!stretch) return acrossOf({ w, h, on });
	return Float32Array.from({ length: w * h }, (_, k) => {
		const u = (((k % w) + 0.5) / w) * 2 - 1, v = ((Math.floor(k / w) + 0.5) / h) * 2 - 1;
		return [u, v, -u, -v][stretch.quarter];
	});
}
/** The painted pixel of a part that is nearest to a place, both counted in texture pixels. */
function nearestOn({ on, w, h, fine }: Work, F: number, x: number, y: number): number {
	const [cx, cy] = [Math.max(0, Math.min(w * F - 1, Math.floor(x))), Math.max(0, Math.min(h * F - 1, Math.floor(y)))];
	let [best, least] = [cy * fine.w + cx, Infinity];
	for (let r = 0; r <= 6 * F && least > r - 1; r++) for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
		if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
		const [px, py] = [cx + i, cy + j];
		if (px < 0 || py < 0 || px >= w * F || py >= h * F || !on[Math.floor(py / F) * w + Math.floor(px / F)]) continue;
		const d = Math.hypot(px + 0.5 - x, py + 0.5 - y);
		if (d < least) [best, least] = [py * fine.w + px, d];
	}
	return best;
}
/** Next to the part, or in it. */
const touches = ({ w, on }: Pick<Work, 'w' | 'on'>, k: number) => [k, k - 1, k + 1, k - w, k + w].some((n) => on[n]);
const SHIFTS = [0.05, -0.05, 0.1, -0.1, 0.075, -0.075];
export type { Rgba };

/** Every pixel as a square of pixels. */
function larger(picture: Picture, by: number): Picture {
	if (by === 1) return { ...picture, data: picture.data.slice() };
	const out = blank(picture.w * by, picture.h * by);
	for (let k = 0; k < out.w * out.h; k++) {
		const from = (Math.floor(k / out.w / by) * picture.w + Math.floor((k % out.w) / by)) * 4;
		out.data.set(picture.data.subarray(from, from + 4), k * 4);
	}
	return out;
}
/** A picture that needs a place on the texture. */
function dummy(picture: Picture): Skin {
	return { cube: { uuid: '', boxUv: false, faces: Object.fromEntries(FACES.map((f) => [f, { uv: [0, 0, 0, 0], rotation: 0, cullface: '', tint: -1 }])) } as unknown as DraftCube, faces: { north: picture } };
}

/** The usual width of a shape: how far it is across, not along. */
function widthOf(on: Uint8Array, w: number, h: number): number {
	const runs = (long: number, wide: number, at: (i: number, j: number) => number) => {
		const out: number[] = [];
		for (let i = 0; i < long; i++) for (let j = 0, n = 0; j <= wide; j++) {
			if (j < wide && on[at(i, j)]) n++;
			else if (n) (out.push(n), (n = 0));
		}
		return out.sort((a, b) => a - b)[Math.floor(out.length * 0.6)] ?? 0;
	};
	return Math.min(runs(h, w, (y, x) => y * w + x), runs(w, h, (x, y) => y * w + x));
}

/** Shades from the picture. Where it has no change of hue between light and dark, a little is added, as painters do. */
export function rampFrom(colors: readonly Lab[], count: number, span?: readonly [number, number]): string[] {
	const shades = makeRamp(colors, count, span);
	const angle = ([, a, b]: Lab) => Math.atan2(b, a), wrap = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
	const strong = shades.every(([, a, b]) => Math.hypot(a, b) > 0.02), drift = strong ? Math.abs(wrap(angle(shades[shades.length - 1]) - angle(shades[0]))) : 1;
	const out = shades.map((shade, i): Lab => {
		if (drift > 0.12) return shade;
		// Shadows towards blue, lights towards yellow, whichever way round is shorter.
		const t = i / (shades.length - 1) - 0.5, toward = t < 0 ? -1.75 : 1.75, by = Math.sign(wrap(toward - angle(shade))) * Math.abs(t) * 0.36, turn = angle(shade) + by, strength = Math.hypot(shade[1], shade[2]);
		return [shade[0], Math.cos(turn) * strength, Math.sin(turn) * strength];
	});
	const hexes = out.map((shade) => hexOf(toRgb(shade)));
	return hexes.filter((hex, i) => hexes.indexOf(hex) === i);
}
export { cut, flip, holds, toHex };
