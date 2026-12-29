import { ToolError } from '@bbmcp/contract';
import type { ToolContext } from '../../core/api.ts';
import type { Loaded } from '../../../plugin/features/reference/index.ts';
import { streaks, type Streak } from './bolts.ts';
import { cutOut, type Cutout, type Spot } from './cutout.ts';
import { inkWidth, layGrid, longAxis, outline, sample, type Frame, type Sampled } from './grid.ts';
import { materials, nearest, type Material } from './palette.ts';
import type { Lab, Source } from './picture.ts';
import type { PartInput } from './schema.ts';
import { inkOf, strokesOf, tones, type Tone } from './shade.ts';
import { asSprite } from './sprite.ts';

/** Written into the .bbmodel, so that the work goes on after a restart. */
export interface Note {
	picture: string;
	kind: 'picture' | 'sprite';
	forced?: boolean;
	size: number;
	angle: number;
	/** Outline of the thing in a photo. */
	around?: Spot[];
	empty: Spot[];
	solid: Spot[];
	parts: PartInput[];
	/** Level of detail the picture asks for, used while the brief names none. */
	detail?: string;
	/** How its parts were built last. */
	style?: 'smooth' | 'pixel';
	/** Middle of the lower edge of the grid in the model, once something was traced. */
	at?: [number, number, number];
	/** What each part looked like when it was built last. */
	built: Record<string, string>;
}
export interface Reading {
	note: Note;
	cut: Cutout;
	/** Picture pixels per pixel of the source: enlarged pixel art was brought back to its size. */
	by: number;
	frame: Frame;
	sampled: Sampled;
	/** Filled model pixels. */
	on: Uint8Array;
	streaks: Streak[];
	materials: Material[];
	/** Material number of each filled model pixel. */
	material: Int8Array;
	/** Picture pixels that are the drawing's outline. */
	ink: Uint8Array;
	/** Thin lines of the same colour inside it. Between two parts they are outline too. */
	strokes: Uint8Array;
	/** Picture pixels that a streak covers. */
	light: Uint8Array;
}

interface Memory {
	sources: Map<string, { source: Source; name: string }>;
	/** Per project. */
	readings: Map<string, Reading>;
}
function memory({ session }: ToolContext): Memory {
	const own = (session.data.get('reference') as Memory | undefined) ?? { sources: new Map(), readings: new Map() };
	session.data.set('reference', own);
	return own;
}

export async function loadPicture(ctx: ToolContext, picture: string, fresh: boolean): Promise<Source> {
	const { sources } = memory(ctx), key = `${ctx.project().uuid} ${picture}`, known = sources.get(key);
	if (known && !fresh) return known.source;
	const pasted = /^blockbench(?::(.+))?$/i.exec(picture);
	let answer;
	if (pasted) answer = await ctx.call<Loaded>('reference.pasted', { name: pasted[1] });
	else {
		const file = await ctx.files.read(picture).catch((error) => {
			const { message } = ToolError.from(error);
			throw new ToolError('NOT_FOUND', message, 'Copy the picture into the project folder, or ask the user to drag it into the Blockbench window as a reference image and pass picture: "blockbench".');
		});
		answer = await ctx.call<Loaded>('reference.decode', { data: file.toString('base64'), name: picture.split(/[\\/]/).pop()! }, { project: null, instance: ctx.project().instance });
	}
	const { value, files } = answer, source: Source = { w: value.width, h: value.height, data: files[0].data };
	sources.set(key, { source, name: value.name });
	return source;
}

/** Everything that can be measured on a picture, for one grid. */
export function read(source: Source, note: Omit<Note, 'kind' | 'size' | 'angle' | 'parts' | 'built'> & Partial<Note>, wish: { size?: number; up?: 'auto' | 'as_is' | { from: Spot; to: Spot } }): Reading {
	const sprite = note.kind === 'picture' ? null : asSprite(source, note.kind === 'sprite');
	const kind = sprite ? 'sprite' : 'picture';
	const cut = cutOut(sprite?.source ?? source, { empty: shrink(note.empty, sprite?.by), solid: shrink(note.solid, sprite?.by), exact: Boolean(sprite), ...(note.around ? { around: note.around } : {}) });
	if (!cut.solid.some(Boolean)) throw new ToolError('BAD_INPUT', 'Nothing stands out from the background of this picture.', 'Name points of the thing with solid: [[x,y]], or use a picture with a plain or empty background.');
	let angle = note.angle ?? 0;
	if (wish.up === 'as_is') angle = 0;
	else if (typeof wish.up === 'object') angle = (Math.atan2(wish.up.to[0] - wish.up.from[0], wish.up.from[1] - wish.up.to[1]) * 180) / Math.PI;
	else if (wish.up === 'auto' || note.angle === undefined) {
		const axis = longAxis(cut);
		angle = !sprite && axis.ratio > 2.2 ? axis.angle : 0;
		// Somebody who drew it upright did not mean one degree less.
		if (Math.abs(angle) < 4) angle = 0;
	}
	if (sprite && angle % 90) throw new ToolError('BAD_INPUT', 'A sprite cannot be turned without losing its pixels.', 'Leave it as it is. bb_display turns the finished model.');
	let frame: Frame;
	if (sprite) frame = { at: [0, 0], angle: 0, cell: 1, w: sprite.source.w, h: sprite.source.h };
	else {
		const size = wish.size ?? note.size ?? 48, tall = layGrid(cut, angle, { height: size });
		frame = tall.w > size ? layGrid(cut, angle, { width: size }) : tall;
	}
	const sampled = sample(cut, frame), on = sprite ? Uint8Array.from(sampled.cover, (v) => Number(v > 0)) : outline(sampled);
	const lines = sprite || note.around ? [] : streaks(cut), light = new Uint8Array(cut.solid.length);
	for (const { pixels } of lines) for (const i of pixels) light[i] = 1;
	if (!sprite) grow(light, cut.source.w);
	const ink = sprite ? new Uint8Array(cut.solid.length) : inkOf(cut, inkWidth(cut)), strokes = sprite ? new Uint8Array(cut.solid.length) : strokesOf(cut, ink, inkWidth(cut));
	const colors: Lab[] = [];
	cut.solid.forEach((v, i) => v && !ink[i] && !light[i] && colors.push([cut.lab[i * 3], cut.lab[i * 3 + 1], cut.lab[i * 3 + 2]]));
	const found = materials(colors), centres = found.map(({ centre }) => centre);
	const reading: Reading = {
		note: { ...note, kind, angle, size: sprite ? Math.max(frame.w, frame.h) : (wish.size ?? note.size ?? 48), parts: note.parts ?? [], built: note.built ?? {} },
		cut, by: sprite?.by ?? 1, frame, sampled, on, streaks: lines, materials: found, ink, strokes, light, material: new Int8Array(on.length).fill(-1),
	};
	sampled.inside.forEach((list, k) => {
		if (!on[k]) return;
		const votes = new Array<number>(centres.length).fill(0);
		for (const i of list) if (!ink[i] && !light[i]) votes[nearest(centres, [cut.lab[i * 3], cut.lab[i * 3 + 1], cut.lab[i * 3 + 2]])]++;
		if (!votes.some(Boolean)) for (const i of list) votes[nearest(centres, [cut.lab[i * 3], cut.lab[i * 3 + 1], cut.lab[i * 3 + 2]])]++;
		reading.material[k] = votes.indexOf(Math.max(...votes));
	});
	return reading;
}
const shrink = (spots: readonly Spot[] = [], by = 1): Spot[] => spots.map(([x, y]) => [Math.floor(x / by), Math.floor(y / by)]);
/** The soft rim of a line of light is light too. */
function grow(map: Uint8Array, w: number): void {
	const before = map.slice();
	before.forEach((v, i) => {
		if (v) for (const n of [i - 1, i + 1, i - w, i + w, i - w - 1, i - w + 1, i + w - 1, i + w + 1]) if (n >= 0 && n < map.length) map[n] = 1;
	});
}

export function tonesOf(reading: Reading, sampled: Sampled, on: Uint8Array, streaks: 'remove' | 'keep' = 'remove', seam?: (k: number) => boolean, strange?: Uint8Array): (Tone | null)[] {
	const { cut, ink, light, strokes } = reading;
	return tones(cut, sampled, on, (i, k) => ink[i] === 1 || strange?.[i] === 1 || (strokes[i] === 1 && seam?.(k) === true) || (streaks === 'remove' && light[i] === 1));
}

export function keep(ctx: ToolContext, reading: Reading): void {
	memory(ctx).readings.set(ctx.project().uuid, reading);
}
/** The reading this project works with, read again from its notes after a restart. */
export async function recall(ctx: ToolContext): Promise<Reading> {
	const { meta } = await ctx.snapshot(), note = meta.ext?.reference as Note | undefined;
	if (!note) throw new ToolError('NOT_FOUND', 'No picture has been read for this model yet.', 'Call bb_reference with the picture first.');
	const known = memory(ctx).readings.get(ctx.project().uuid);
	if (known && JSON.stringify(known.note) === JSON.stringify(note)) return known;
	const reading = read(await loadPicture(ctx, note.picture, false), note, {});
	reading.note = note;
	keep(ctx, reading);
	return reading;
}
export async function save(ctx: ToolContext, note: Note, label: string, more: Record<string, unknown> = {}): Promise<void> {
	const { meta } = await ctx.snapshot();
	await ctx.call('core.meta', { label, patch: { ext: { ...meta.ext, reference: note }, ...more } });
}
