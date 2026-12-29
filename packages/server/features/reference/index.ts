import { ToolError, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { DETAIL, detailOf } from '@bbmcp/quality';
import type { Sketched } from '../../../plugin/features/flat/wire.ts';
import { defineFeature, defineTool, z, type Attachment, type ToolContext, type ToolOutput } from '../../core/api.ts';
import { asPicture, drawingSheet, inPlace } from '../flat/show.ts';
import { limitsOf } from '../modeling/snap.ts';
import { buildScene } from '../vision/scene.ts';
import { current, partsOf, remember } from '../vision/studio.ts';
import { effects } from './effects.ts';
import { toGrid } from './grid.ts';
import { describe, match } from './match.ts';
import { chroma, hexOf, toRgb } from './picture.ts';
import { planTrace } from './plan.ts';
import { matchInput, referenceInput, skinInput, traceInput, type PartInput } from './schema.ts';
import { attach, gridSheet, pictureSheet, sides } from './show.ts';
import { planSkin } from './skin.ts';
import { keep, loadPicture, read, recall, save, type Note, type Reading } from './state.ts';
import { hexes } from './palette.ts';

type Detail = (typeof DETAIL)[number];
const num = (v: number) => String(Math.round(v * 10) / 10 || 0);

/** How large a thing of this level is, longer side in model pixels, as far as the format allows. */
function usualSize({ project, meta }: Pick<Snapshot, 'project' | 'meta'>, detail: Detail): number {
	const free = { plain: 32, standard: 44, detailed: 60, showpiece: 76 }[detail], bounds = limitsOf({ project, meta }).bounds;
	return bounds ? Math.min({ plain: 32, standard: 40, detailed: 48, showpiece: 48 }[detail], bounds.max[1] - bounds.min[1]) : free;
}

const reference = defineTool({
	name: 'bb_reference',
	title: 'Read a reference picture or sprite',
	description: [
		'Start here when the user gives a picture, a drawing or a 2D texture to turn into a model. It measures what you can only guess by looking: cuts the thing out of its background, separates the shine around it, turns it upright, lays model pixels over it, finds its materials with ramps, and lines of light such as lightning.',
		'You get the picture with a ruler (is the cut right? fix it with empty, solid, up) and the thing on its grid. You are the one who sees what it is: name its parts on that grid for bb_trace.',
		'- Things seen flat from one side (swords, tools, shields, wings, icons, sprites): bb_trace cuts them into parts, each with its own thickness.',
		'- Bodies (creatures, blocks, machines): read sizes and proportions off the grid, build with bb_build, then bb_skin lays the picture over the sides it shows.',
		'- bb_match compares the model with the picture. Do it after every step.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: referenceInput,
	async run(input, ctx): Promise<ToolOutput> {
		const snapshot = await ctx.snapshot(), old = snapshot.meta.ext?.reference as Note | undefined;
		if (!input.picture && !old) throw new ToolError('BAD_INPUT', 'Which picture?', 'Give the path of the file, or "blockbench" for a reference picture in the Blockbench window.');
		const same = !input.picture || input.picture === old?.picture, before = same ? old : undefined;
		const picture = input.picture ?? old!.picture, detail = detailOf(snapshot.meta.brief);
		const source = await loadPicture(ctx, picture, !!input.picture);
		const forced = input.kind === 'auto' ? before?.forced : true, kind = input.kind === 'auto' ? before?.kind : input.kind;
		const reading = read(source, {
			picture, ...(before ? { size: before.size, angle: before.angle, at: before.at } : {}), ...(forced ? { forced } : {}), ...(kind ? { kind } : {}),
			empty: input.empty ?? before?.empty ?? [], solid: input.solid ?? before?.solid ?? [], parts: before?.parts ?? [], built: before?.built ?? {},
		}, { size: input.size ?? before?.size ?? usualSize(snapshot, detail), up: input.up });
		const changed = before && (before.size !== reading.note.size || Math.abs(before.angle - reading.note.angle) > 0.1);
		if (changed) {
			// Outlines of parts are grid coordinates. A new size only stretches them.
			if (Math.abs(before.angle - reading.note.angle) > 0.1) reading.note.parts = [];
			else reading.note.parts = before.parts.map((part) => stretch(part, reading.note.size / before.size));
			delete reading.note.at;
		}
		keep(ctx, reading);
		await save(ctx, reading.note, 'Reference picture');
		const { frame } = reading, long = Math.max(frame.w, frame.h) > 1.6 * Math.min(frame.w, frame.h);
		return {
			text: tell(reading, detail, before && changed ? before.parts.length : 0).join('\n'),
			images: [attach(pictureSheet(reading), 'the picture with its own pixels as ruler, background faded, lines of light green'), attach(gridSheet(reading), 'upright on the model grid: picture, and one colour per model pixel. Areas are given in these numbers')],
			next: `Look at the cut first. Then say what the parts are${long ? ', from the end you hold to the tip' : ''}, and trace them: bb_trace.`,
		};
	},
});
function stretch(part: PartInput, by: number): PartInput {
	const { area, rows: _rows, depth, ...rest } = part;
	const points = (list: [number, number][]) => list.map(([x, y]): [number, number] => [x * by, y * by]);
	return { ...rest, ...(area === undefined ? {} : { area: area === 'rest' ? area : typeof area[0][0] === 'number' ? points(area as [number, number][]) : (area as [number, number][][]).map(points) }), ...(depth === undefined ? {} : { depth: Math.max(1, Math.round(depth * by)) }) };
}

function tell(reading: Reading, detail: Detail, moved: number): string[] {
	const { note, cut, frame, on, materials, material, streaks, by } = reading, filled = on.reduce((a, b) => a + b, 0), out: string[] = [];
	out.push(note.kind === 'sprite'
		? `A sprite of ${frame.w}x${frame.h} px${by > 1 ? `, enlarged ${by} times in the file` : ''}, ${filled} px filled. Its pixels are kept exactly.`
		: `A picture of ${cut.source.w}x${cut.source.h}. The thing is ${frame.w} wide and ${frame.h} high on the grid (${filled} px filled, detail ${detail}), 1 model pixel = ${num(frame.cell)} picture pixels${note.angle ? `, turned by ${num(-note.angle)} degrees to stand upright` : ''}. Another size: call again with size.`);
	if (cut.background === 'busy') out.push('The background is not plain, so the cut may be wrong in places. Check it.');
	if (cut.holes.length) out.push(`Gaps through which the background shows: ${cut.holes.slice(0, 6).map(({ at, size }) => `${at.join(',')} (${size} px)`).join(', ')}. If one is part of the thing, pass it as solid.`);
	if (cut.kept.length) out.push(`Light spots kept as part of the thing: ${cut.kept.slice(0, 6).map(({ at }) => at.join(',')).join(', ')}. If one is background, pass it as empty.`);
	out.push('Materials:', ...materials.map((m, i) => {
		const own = [...material.keys()].filter((k) => material[k] === i), ys = own.map((k) => Math.floor(k / frame.w)).sort((a, b) => a - b);
		return `  ${m.name} ${Math.round(m.share * 100)}%: ${hexes(m).join(' ')}${ys.length ? `, mostly rows ${ys[Math.floor(ys.length * 0.1)]} to ${ys[Math.floor(ys.length * 0.9)]}` : ''}`;
	}));
	if (note.kind === 'picture') out.push(...profile(reading));
	if (cut.glowColor && chroma(cut.glowColor) > 0.02) out.push(`A shine of ${hexOf(toRgb(cut.glowColor))} lies around it. It is not part of the thing.`);
	if (streaks.length) out.push(`Lines of light: ${streaks.slice(0, 10).map(({ id, paths, on: share, length }) => {
		const [a, b] = [paths[0][0], paths[0][paths[0].length - 1]].map((p) => toGrid(frame, p).map(Math.round).join(','));
		return `${id.replace('streak_', 's')} grid ${a} to ${b}, ${Math.round(length / frame.cell)} px long${share < 0.3 ? ', in the air' : ''}`;
	}).join('; ')}. Lightning becomes an effect, so it is painted over on the parts; for glowing cracks or runes set streaks: "keep" on their part.`);
	if (moved) out.push(`The ${moved} parts from before were scaled along. bb_trace without parts builds them at the new size.`);
	return out;
}
/** Where the outline gets wide or narrow: usually where one part ends and the next begins. */
function profile({ on, frame: { w, h } }: Reading): string[] {
	const wide = Array.from({ length: h }, (_, y) => {
		const xs = [...Array(w).keys()].filter((x) => on[y * w + x]);
		return xs.length ? ([xs[0], xs[xs.length - 1] + 1] as const) : ([0, 0] as const);
	});
	const out: { from: number; to: number; x1: number; x2: number }[] = [];
	wide.forEach(([x1, x2], y) => {
		const last = out[out.length - 1];
		if (last && Math.abs(x2 - x1 - (last.x2 - last.x1)) <= Math.max(1, w * 0.12)) Object.assign(last, { to: y, x1: Math.min(last.x1, x1), x2: Math.max(last.x2, x2) });
		else out.push({ from: y, to: y, x1, x2 });
	});
	const long = out.filter(({ from, to }) => to - from >= Math.max(1, h * 0.04));
	return long.length > 1 && long.length < 14 ? [`Outline from top to bottom: ${long.map(({ from, to, x1, x2 }) => `rows ${from}-${to} x ${x1}-${x2}`).join(', ')}.`] : [];
}

const trace = defineTool({
	name: 'bb_trace',
	title: 'Build parts from the picture',
	description: [
		'Turns areas of the picture read by bb_reference into parts of the model: cubes with a thickness that fits what the part is, painted from the picture in clean ramps, right on both sides, in one undo step. Seen from the front the outline is exact; what is too fine for a box is a flat drawing in its middle plane.',
		'You say what is what, on the grid of bb_reference: an outline around each part, its role and its ramp. Blade, guard, grip, pommel, each claw, gem. One part for everything gives a cookie; 5 to 12 give a thing.',
		'- role decides the thickness: a blade is thin at its cutting edge, a grip is as deep as wide, a claw gets thinner to its tip. Correct with depth and sharp.',
		'- turn gives slanted claws, spikes and guards their own pixel grid, with straight sides instead of stairs. Not for sprites.',
		'- over: scales, gems and rivets stand out on both sides.',
		'- rows: repaint pixels after you have seen them. The picture is the start, not the end: close gaps, sharpen the focal point.',
		'Call it again with only the parts that should change; the others stay as they are, with your later paint. A part that is built again loses paint and edits on it.',
		'What the picture does not show: the back is the mirror image. Build what only the side would show (a second row of spikes, a strap) with bb_build.',
		'Example: {"parts":[{"name":"blade","area":[[0,0],[14,0],[14,24],[0,26]],"role":"blade","sharp":["left"],"ramp":"amethyst"},{"name":"grip","area":[[5,34],[9,34],[9,42],[5,42]],"role":"grip","ramp":"leather"},{"name":"left_claw","area":[[0,27],[4,27],[4,33],[0,33]],"role":"spike","turn":"auto","ramp":"bone","shades":4},{"name":"guard","area":"rest","role":"mass","ramp":"scales"}]}',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: { ...traceInput, texture: z.string().optional().describe('Texture to draw on, when the model has several'), grid: z.boolean().default(false).describe('Also return the pixels of each changed part as text, for `rows`') },
	async run(input, ctx): Promise<ToolOutput> {
		for (let attempt = 0; attempt < 4; attempt++) {
			const reading = await recall(ctx), snapshot = await ctx.snapshot({ pixels: true }), { note } = reading;
			const detail = input.detail ?? detailOf(snapshot.meta.brief);
			const missing = input.remove.find((name) => !note.parts.some((part) => part.name === name));
			if (missing) throw new ToolError('NOT_FOUND', `No traced part is called "${missing}".`, `There are: ${note.parts.map(({ name }) => name).join(', ') || 'none'}.`);
			const parts = note.parts.filter(({ name }) => !input.remove.includes(name)).map((part) => ({ ...part }));
			for (const item of input.parts) {
				const known = parts.findIndex(({ name }) => name === item.name);
				// A new outline makes the old pixels meaningless.
				if (known >= 0) parts[known] = { ...parts[known], ...(item.area ? { rows: undefined } : {}), ...item };
				else parts.push(item);
			}
			if (!parts.length) throw new ToolError('BAD_INPUT', 'No parts yet.', 'Say what the thing consists of, see the example.');
			const plan = planTrace(snapshot, reading, parts, { label: input.label, detail, ...(input.at ? { at: input.at as Vec3 } : {}), ...(input.texture ? { texture: input.texture } : {}) });
			if (!plan.uuids.length && !plan.sketch.remove.length) return { text: ['Nothing changed: the parts already look like this.', ...plan.lines].join('\n') };
			const { value } = await ctx.call<Sketched>('flat.apply', plan.sketch);
			if (value.stale) continue;
			reading.note = plan.note;
			keep(ctx, reading);
			await save(ctx, plan.note, 'Traced parts', plan.palette.ramps.length ? { palette: plan.palette } : {});
			const seen = await current(ctx), compared = match(seen.snapshot, seen.meshes, reading, 'front', tracedOnly(seen.snapshot, plan.note));
			remember(ctx, seen, 'compare', ['front']);
			const lines = [...plan.lines, ...describe(compared)];
			const fresh = plan.drawings.filter(({ name }) => note.built[name] !== plan.note.built[name]);
			if (input.grid) for (const { name, rows, x, y, angle, piece } of fresh) lines.push(`${name}${piece ? `_${piece}` : ''}, ${angle || piece ? `on its own grid turned by ${angle}` : `from grid ${x},${y}`}:`, ...rows.map((row) => `  ${row}`));
			lines.push(...effects(reading, seen.snapshot));
			const own = tracedOnly(seen.snapshot, plan.note);
			const images: Attachment[] = [attach(compared.image, 'the picture, the model from the front without light, and where they differ: red missing, blue too much, amber other colour'), attach(sides(buildScene(seen.snapshot, { meshes: seen.meshes, keep: own })), 'in the light of the game: front, two corners, edge')];
			if (note.kind === 'picture' && fresh.length <= 8) images.push(asPicture(drawingSheet(fresh.map(({ name, picture, piece }) => ({ name: piece ? `${name}_${piece}` : name, picture }))), 'the changed parts as painted'));
			return { text: lines.join('\n'), images, next: 'Judge it from the corner and from the edge: is it thin where it should cut and thick where it is held? Then look at every part as painted and repaint what does not read, with rows or bb_paint.' };
		}
		throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
	},
});
/** Without what was added in front of the traced parts, such as effects. */
function tracedOnly(snapshot: Snapshot, note: Note) {
	const own = new Set(snapshot.bones.filter(({ name }) => name in note.built).map(({ ref }) => ref));
	return (part: { bones: string[] }) => part.bones.some((ref) => own.has(ref));
}

const skin = defineTool({
	name: 'bb_skin',
	title: 'Lay the picture over built cubes',
	description: [
		'For bodies you built with bb_build: puts the piece of the reference picture that shows a side of a cube onto that side, in model pixels and in the shades of a ramp. Give the four corners of the side in the picture; sides seen at an angle, as in a three-quarter view, are straightened.',
		'Order: bb_reference, bb_build, bb_uv pack, a texture, then this. Sides the picture does not show: take over with also (the back) or mirror (the other flank), or paint them with bb_paint in the same ramp.',
		'It is a base coat. Eyes, mouth and the focal point are too small to come through well: repaint them with bb_paint.',
		'Example: {"faces":[{"face":"head.north","corners":[[210,80],[330,84],[326,190],[212,186]],"ramp":"fur"},{"face":"body.west","corners":[[60,120],[210,110],[212,260],[64,250]],"mirror":["body.east"],"ramp":"fur"}]}',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: skinInput,
	async run(input, ctx): Promise<ToolOutput> {
		for (let attempt = 0; attempt < 4; attempt++) {
			const reading = await recall(ctx), snapshot = await ctx.snapshot({ pixels: true });
			const plan = planSkin(snapshot, reading, input.faces, { label: input.label, ...(input.texture ? { texture: input.texture } : {}) });
			const { value } = await ctx.call<Sketched>('flat.apply', plan.sketch);
			if (value.stale) continue;
			await save(ctx, reading.note, 'Skin from the picture', plan.palette.ramps.length ? { palette: plan.palette } : {});
			const { image } = await inPlace(ctx, plan.uuids, 0);
			return { text: [`${plan.sketch.patches.length} sides painted from the picture.`, ...plan.lines].join('\n'), images: [image], next: 'Compare with bb_match, then repaint the face and other small things by hand.' };
		}
		throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
	},
});

const compare = defineTool({
	name: 'bb_match',
	title: 'Compare the model with the picture',
	description: 'Shows the reference picture and the model side by side, seen from the same side at the same scale, and marks where they part: red is missing, blue is too much, amber has another colour. Says how much of the outline agrees and where the largest differences are, in grid coordinates. Use it after each step on a model made from a picture, and before you call it finished. For a picture taken at an angle find the view first: try yaw/pitch until the outlines agree.',
	scope: 'project',
	effect: 'read',
	input: matchInput,
	async run({ view, parts }, ctx): Promise<ToolOutput> {
		const reading = await recall(ctx), take = await current(ctx), wanted = parts && partsOf(take.snapshot, parts);
		if (!buildScene(take.snapshot, { meshes: take.meshes }).faces.length) throw new ToolError('NOT_FOUND', 'There is nothing to compare yet.', 'Build first: bb_trace or bb_build.');
		const traced = Object.keys(reading.note.built).length > 0 && view === 'front';
		const result = match(take.snapshot, take.meshes, reading, view, wanted ? (part) => wanted.some(({ covers }) => covers(part)) : traced ? tracedOnly(take.snapshot, reading.note) : undefined);
		remember(ctx, take, 'compare', [view]);
		return { text: describe(result).join('\n'), images: [attach(result.image, 'picture, model, difference')], next: 'Numbers do not say whether it looks right. Is it the same thing at a glance? What would a friend miss first?' };
	},
});

export default defineFeature({ id: 'reference', tools: [reference, trace, skin, compare] });
export type { ToolContext };
