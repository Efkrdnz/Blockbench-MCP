import { FACES, ToolError, type Palette } from '@bbmcp/contract';
import { stepLabel, vec2, vec4 } from '@bbmcp/contract/schemas';
import { buried, gatherFacts } from '@bbmcp/quality';
import { basename } from 'node:path';
import { defineFeature, defineTool, z } from '../../core/api.ts';
import type { GridText, PaintReport, UvReport } from '../../../plugin/features/texture/index.ts';
import { MATERIALS } from '../../../plugin/features/texture/material.ts';
import { PROFILES } from '../../../plugin/features/texture/run.ts';
import { SIDES } from '../../../plugin/features/texture/side.ts';
import { fromPicture } from './lookup.ts';
import { portrait } from './portrait.ts';
import { CONTRASTS, makeRamp, paletteNotes, rampNotes } from './ramp.ts';

const point = z.tuple([z.number().int(), z.number().int()]);
const texture = z.string().optional().describe('Texture handle or name. Needed only when the model has several.');
const list = (items: readonly string[], max = 12) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));

/* ---------- bb_uv ---------- */

function describeUv(report: UvReport, detail: boolean): string {
	const lines = [`UV space ${report.size.join('x')}${report.scale === 1 ? '' : `, ${report.scale} texture pixels per unit`}${report.free === undefined ? '' : `, ${Math.round(report.free * 100)}% free`}${report.smaller ? `. It would also fit into ${report.smaller.join('x')}: pass size to shrink it` : ''}`];
	// After a change only what is wrong matters; `view` has the numbers.
	const shown = detail ? 60 : 0;
	for (const cube of report.cubes.slice(0, shown)) {
		if (cube.boxUv) lines.push(`${cube.ref} ${cube.size.join('x')} at ${cube.offset}${cube.mirror ? ' mirrored' : ''}`);
		else lines.push(`${cube.ref} ${cube.size.join('x')}: ${cube.faces.map((face) => `${face.face} ${face.uv.map((v) => Math.round(v * 100) / 100)}${face.rotation ? ` turned ${face.rotation}` : ''}`).join(' | ')}`);
	}
	if (detail && report.cubes.length > shown) lines.push(`… ${report.cubes.length - shown} more cubes`);
	if (report.shared.length) lines.push(`Share the same pixels: ${report.shared.map((group) => group.join(' = ')).join('; ')}`);
	if (report.perFace?.length) lines.push(`${report.perFace.length} cube${report.perFace.length > 1 ? 's have' : ' has'} a size that is not whole, which box UV cannot hold, and now ${report.perFace.length > 1 ? 'have' : 'has'} per-face UV: ${list(report.perFace, 6)}. The shape is unchanged`);
	if (report.skipped?.length) lines.push(`Locked by the user, left in place: ${list(report.skipped)}`);
	if (report.problems.length) lines.push('Problems:', ...report.problems.slice(0, 12).map((p) => `  ${p.message}`), ...(report.problems.length > 12 ? [`  … ${report.problems.length - 12} more`] : []));
	else lines.push(`${report.cubes.length} cubes laid out. No overlaps, everything inside the texture, one texture pixel per model pixel.${detail ? '' : ' Exact places: action view.'}`);
	return lines.join('\n');
}

const uv = defineTool({
	name: 'bb_uv',
	title: 'Lay out UVs',
	description: [
		'Decides which texture pixels each face shows. Do it when the shape is settled and before painting. Paint that exists moves along with pack.',
		'pack: gives every cube its own place at one texture pixel per model pixel, in the smallest texture that fits. Cubes with sizes such as 0.4 or 2.5 leave box UV for per-face UV where the format allows it: do not round a shape for its UV. share "mirrored" lets left/right twins use one drawing (vanilla does this for arms and legs; it saves space but then both sides look the same).',
		'project: block models only. Each face takes the part of a 16x16 picture that lies behind it, like vanilla stairs or slabs, so an ordinary block texture fits.',
		'trim: block and item models only. Switches off every face that other cubes cover completely; do it before pack. set: exact values for single cubes or faces. view: the current layout and its faults.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		action: z.enum(['view', 'pack', 'project', 'set', 'trim']),
		parts: z.array(z.string()).optional().describe('pack, project: only these cubes, the rest stays put. Default: all cubes that are not locked'),
		size: vec2.optional().describe('pack: force a texture size such as [64, 32]'),
		share: z.enum(['none', 'mirrored', 'current']).default('none').describe('pack: mirrored = left/right twins share, current = keep what is shared now'),
		groups: z.array(z.array(z.string()).min(2)).optional().describe('pack: cubes of equal size that share one drawing, e.g. [["leg1","leg2"]]'),
		move_paint: z.boolean().optional().describe('Take painted pixels along. Default: yes for pack, no otherwise'),
		items: z
			.array(z.object({
				part: z.string().describe('Cube, or cube.face for per-face UV'),
				offset: vec2.optional().describe('Box UV cube: top left corner'),
				mirror: z.boolean().optional().describe('Box UV cube: mirrored'),
				uv: vec4.optional().describe('Per-face UV: x1, y1, x2, y2. Swap x1 and x2 to mirror'),
				rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
				box_uv: z.boolean().optional().describe('Switch this cube between box and per-face UV where the format allows it'),
				enabled: z.boolean().optional().describe('false removes the face, for sides nobody can see'),
			}))
			.optional()
			.describe('set: the changes'),
		texture,
	},
	async run({ action, parts, size, share, groups, move_paint, items, texture }, ctx) {
		if (action === 'view') return { text: describeUv((await ctx.call<UvReport>('texture.uvs', { texture })).value, true) };
		if (action === 'trim') {
			const snapshot = await ctx.snapshot({ pixels: true });
			const { cubes } = gatherFacts(snapshot, { stage: 'uv' });
			const hidden = cubes.flatMap((cube) => (cube.cube.boxUv ? [] : cube.faces.filter((face) => face.data.enabled && face.exposed === 0 && buried(face, cubes)).map((face) => `${cube.ref}.${face.face}`)));
			if (!hidden.length) return { text: snapshot.cubes.some((cube) => !cube.boxUv) ? 'Every face that is on can be seen.' : 'Box UV cubes always have all six faces. Leave hidden ones unpainted.' };
			await ctx.call('texture.uv', { action: 'set', items: hidden.map((part) => ({ part, enabled: false })) });
			return { text: `Switched off ${hidden.length} covered faces: ${list(hidden.map((part) => part.replace(/~[0-9a-f]+/, '')), 40)}. If a covering part moves away, switch them on again with set.`, next: 'Run pack to free their place on the texture.' };
		}
		if (size && size.some((v) => !Number.isInteger(v) || v < 8 || v > 1024)) throw new ToolError('BAD_INPUT', 'size needs whole numbers between 8 and 1024.');
		const { value } = await ctx.call<UvReport>('texture.uv', {
			action, parts, size, share, groups, movePaint: move_paint, texture,
			items: items?.map(({ box_uv, ...item }) => ({ ...item, boxUv: box_uv })),
		});
		const { textures } = await ctx.snapshot();
		return { text: describeUv(value, false), ...(textures.length ? {} : { next: 'Choose ramps with bb_palette, then create the texture with bb_texture.' }) };
	},
});

/* ---------- bb_palette ---------- */

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must look like #a1b2c3');
interface PaletteReport {
	pixels: number;
	palette: Palette;
	shades: { ramp: string; step: number; hex: string; letter?: string; used: number }[];
	outside: { hex: string; count: number }[];
}
function describePalette(report: PaletteReport, extra: string[] = []): string {
	const lines: string[] = [];
	for (const { name, colors } of report.palette.ramps) {
		const shades = report.shades.filter((shade) => shade.ramp === name);
		lines.push(`${name}: ${shades.map((s) => `${s.letter ?? '-'}=${s.hex}${s.used ? ` (${s.used} px)` : ''}`).join('  ')}`);
		for (const note of rampNotes(colors)) lines.push(`  check: ${note}`);
	}
	for (const note of paletteNotes(report.palette.ramps)) lines.push(`check: ${note}.`);
	if (!lines.length) lines.push('The palette is empty.');
	else lines.push(`${report.palette.locked ? 'Locked: only these colours can be painted.' : 'Not locked.'} Letters are for grids in bb_paint; bark.1 is the darkest shade of ramp bark.`);
	if (report.outside.length) lines.push(`Colours in the textures that are in no ramp: ${list(report.outside.map((c) => `${c.hex} (${c.count} px)`), 16)}`);
	return [...extra, ...lines].join('\n');
}

const palette = defineTool({
	name: 'bb_palette',
	title: 'Choose colour ramps',
	description: [
		'The colours of the model, as ramps from dark to light: 5 or 6 close shades (contrast low) for each large material, 2 to 4 for accents such as eyes. Neighbouring materials need clearly different lightness. Choose bases lighter and a little redder than you imagine the result: in the game sides show 60 to 80% of the painted brightness, and yellowish browns, bone and sand turn olive there. The picture shows each shade in all three lights. Without arguments it shows the palette and where the textures leave it.',
		'Give a base colour and let it build the ramp (shadows drift to blue/purple, lights to yellow, colour strongest in the middle), or give your own colours. Contrast: low for wood, stone, fur, skin and cloth; medium for metal; high for gems and eyes.',
		'Changing a ramp repaints the pixels that used it, so you can tune colours late. lock: true refuses every other colour.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		ramps: z
			.array(z.object({
				name: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/, 'use small letters, digits and _').describe('Material, e.g. bark'),
				base: hex.optional().describe('Middle shade to build the ramp from'),
				shades: z.number().int().min(2).max(7).optional().describe('How many, default 5'),
				contrast: z.enum(Object.keys(CONTRASTS) as [keyof typeof CONTRASTS]).optional(),
				hue_shift: z.number().min(0).max(30).optional().describe('Degrees per step, default 6 at low contrast, 9 at medium, 13 at high'),
				cold_light: z.boolean().optional().describe('Ice cave or moonlight: lights drift to blue, shadows to red'),
				colors: z.array(hex).min(1).max(8).optional().describe('Your own shades instead, dark to light'),
			}))
			.optional()
			.describe('Ramps to add or replace; others stay'),
		remove: z.array(z.string()).optional().describe('Ramps to drop'),
		lock: z.boolean().optional(),
		repaint: z.boolean().default(true).describe('Let painted pixels follow when a ramp changes'),
	},
	async run({ ramps, remove, lock, repaint }, ctx) {
		if (!ramps?.length && !remove?.length && lock === undefined) {
			const { value, files } = await ctx.call<PaletteReport>('texture.colors');
			return { text: describePalette(value), images: files };
		}
		const { meta } = await ctx.snapshot();
		const old = meta.palette ?? { ramps: [], locked: false };
		const next: Palette = { ramps: old.ramps.map((ramp) => ({ ...ramp })), locked: lock ?? old.locked };
		for (const name of remove ?? []) {
			const index = next.ramps.findIndex((ramp) => ramp.name === name);
			if (index < 0) throw new ToolError('NOT_FOUND', `There is no ramp "${name}".`, `Ramps: ${next.ramps.map((r) => r.name).join(', ') || 'none'}.`);
			next.ramps.splice(index, 1);
		}
		const recolor: [string, string][] = [];
		const names = new Set<string>();
		for (const ramp of ramps ?? []) {
			if (names.has(ramp.name)) throw new ToolError('BAD_INPUT', `Ramp "${ramp.name}" is given twice.`);
			names.add(ramp.name);
			if (!ramp.base === !ramp.colors) throw new ToolError('BAD_INPUT', `Ramp "${ramp.name}" needs either base or colors.`);
			const colors = ramp.colors?.map((c) => c.toLowerCase()) ?? makeRamp({ base: ramp.base!, shades: ramp.shades, contrast: ramp.contrast, hueShift: ramp.hue_shift, coldLight: ramp.cold_light });
			if (new Set(colors).size !== colors.length) throw new ToolError('BAD_INPUT', `Ramp "${ramp.name}" repeats a colour.`);
			const before = next.ramps.find((r) => r.name === ramp.name);
			if (before) {
				before.colors.forEach((from, i) => {
					const to = colors[before.colors.length === 1 ? 0 : Math.round((i * (colors.length - 1)) / (before.colors.length - 1))];
					if (from !== to) recolor.push([from, to]);
				});
				before.colors = colors;
			} else next.ramps.push({ name: ramp.name, colors });
		}
		const { value, files } = await ctx.call<PaletteReport>('texture.palette', { palette: next, recolor: repaint ? recolor : [] });
		return { text: describePalette(value, value.pixels ? [`${value.pixels} px repainted to the new shades. bb_undo takes back the pixels, not the palette.`] : []), images: files };
	},
});

/* ---------- bb_paint ---------- */

const paint = defineTool({
	name: 'bb_paint',
	title: 'Paint pixels',
	description: [
		'Paints cube faces. Each face is upright as seen from outside, 0,0 top left; UV mirroring is handled. A call is one undo step.',
		'Work over the whole model, stage by stage: 1. Which large part is light, which middle, which dark? That order comes first, marks second. 2. material steps lay the ground on many cubes at once, with light: "hard" or "soft" for the call: shadows where parts meet, worn edges, dark undersides. 3. By hand with grid, line, shade the things that show somebody made it: a face, a sign, a split board, a scar, dirt where it stands. Keep light on in those calls too, it reaches only pixels painted in the call; without it new paint covers the shadows. bb_guide has a recipe per material.',
		'Cubes that are one surface (the pieces of a ring, a blade, a tail, a curved rim) are painted as one: material with surface, then drawing with side along. A pattern that starts again on every cube gives a generated model away first; see bb_guide surface.',
		'Two materials on a face: sketch both areas in their ramps, then material with from. Do not repeat a mark on every cube, frame every face or scatter single pixels.',
		'Returns the model from two sides, a view in three tones and the painted faces laid flat: look at all. More marks are not better: what looks grainy from 16 blocks (bb_look show game) needs fewer.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		label: stepLabel.describe('What you paint, for the undo history, e.g. "face and brow"'),
		steps: z
			.array(z.object({
				op: z.enum(['material', 'picture', 'light', 'fringe', 'planes', 'fill', 'grid', 'stamp', 'line', 'area', 'dots', 'shade', 'swap', 'copy']).describe('material: kind, ramp, level, surface, amount, along, size, shift, fade, edge, from, rows. picture: takes every pixel of all cubes in on, narrow sides and back too, from the picture read with bb_reference, seen from side (default front); ramp = only what is of this material there, such as gold ornaments on blue steel; ramps = materials to choose from. light: edges, on what is there already. fringe: size; tears the lower edge of a shell (inflated cube of moss, hair, cloth, snow) into locks, erases its underside and throws its shadow on what lies behind. planes: ramp, level. fill: color, rect. grid: rows, at. stamp: rows, points. line: points, color, width, lip, curve, taper. area: points of its outline, color or by, curve, lip; fills a shape: a patch of light, a scroll, a field between two seams. dots: points, color. shade: by, and rect, points or rows. swap: from, color. copy: from (a face), flip'),
				on: z.union([z.string(), z.array(z.string()).min(1)]).describe('cube.north / east / south / west / up / down, cube.sides, cube.around (east, north, west, south as one strip), cube.all, or "texture". * matches several cubes: leg*.all. The name of a bone means all cubes in it'),
				color: z.string().optional().describe('bark.2 (1 is the darkest) or its palette letter, #rrggbb, or none to erase'),
				ramp: z.string().optional().describe('material, planes: ramp name. A material needs 5 or 6 close shades'),
				level: z.number().int().min(1).optional().describe('material, planes: base shade of the sides, default the middle one. Tops get one lighter, undersides one darker'),
				kind: z.enum(MATERIALS).optional().describe('material: what it is made of. horn = tusk, tooth, claw, horn; blade = ground metal edge: both take all cubes of one piece in one step and draw its form along the bend. fitting = pommel, guard, cap, socket, buckle. wrap = cord or strips wound around, boulder = raw rock in two or three chipped planes, stone = one worked surface, cobble = round stones, moss also for grass and algae, skin also for slime and smooth hide, fur = hair in locks, coat = short hair that lies flat (otter, horse, cow, cat)'),
				surface: z.enum([...PROFILES, 'apart']).optional().describe('material: all cubes in on are ONE surface: the pieces of a ring, horn, curved blade, rim, chain link, trunk. Light, grain and marks then run along the bend over all of them, and no cube gets edges of its own. The word is its section: round (ring, horn, pole), bevel (flat with slanted borders), ridge (two planes meeting in the middle, blades), flat, hollow. One surface per step. Bent chains of cubes are found without it; apart keeps every cube by itself, for armour plates and vertebrae'),
				amount: z.enum(['calm', 'normal', 'rich']).optional().describe('material: calm = fewer and weaker marks, for areas beside the focal point'),
				along: z.enum(['x', 'y', 'z']).optional().describe('material: model axis that grain, hair or folds follow. Default: wood, bark and bone their length (a box gets level boards on every wall, so leave it out there), hair and cloth down the sides and along the back, wrap around y'),
				size: z.number().int().min(2).max(48).optional().describe('material: width of a board (4), height of a brick (4), turn of a wrap (3) in pixels. fringe: how many pixels of the face stay, counted from its top edge; the rest is erased. Default 60% of the face. For a hem with short locks pass nearly the whole height'),
				shift: z.number().int().min(0).max(31).optional().describe('material: another part of the drawing, for a part that looks like its neighbour'),
				edge: z.enum(SIDES).optional().describe('material horn, blade, surface, and side along: the side its light ridge or sharp edge points to, e.g. front. The root is where it meets other parts'),
				fade: z.number().int().min(0).max(3).optional().describe('material: shades darker towards the feet of everything in this step. Default 2 for fur and coat, 1 for skin, scales, feathers, else 0'),
				holes: z.boolean().optional().describe('material leaves: with gaps to look through'),
				side: z.enum([...SIDES, 'along']).optional().describe('grid, stamp, line, area, dots, shade, fill, swap: along = the cubes in "on" are one surface, rolled out into a strip: x runs along the bend (a ring starts at its lowest place and goes clockwise, everything else at its root), y across it, outer or upper border on top; the back gets the same drawing. For grooves, runes, veins and stripes that follow a ring or a curved blade. Or draw on all cubes in "on" together, as one picture seen straight from this side of the model (left = its own left). A stripe, crack or border then runs over several and turned cubes. bb_texture view with parts and side shows that picture with its size. line and area go by the true place of every pixel, turned cubes included: draw ornaments, seams, scrolls and zones of light with them, in one step over the whole part, and keep grid for straight cubes. Pixels under another cube are left out, so lay a ground over all cubes first (material or fill on cube.all), or old paint shows as specks where cubes overlap. Erasing here cuts thin parts right through'),
				both: z.boolean().optional().describe('with side: the far side gets the same drawing at the same places, so front and back are done in one step'),
				walls: z.boolean().optional().describe('with side: every narrow side gets what its own edge pixel gets, so a seam or a patch of light bends around the edges of raised scales, plates and slices instead of stopping there. With both it covers the whole thickness, without it the near half'),
				space: z.enum(['model']).optional().describe('line, area with side: points are places in the model instead of pixels of the picture: [x, y] on front and back, [z, y] on left and right, [x, z] on top and bottom. The same point means the same place whatever is in on. width stays in texture pixels'),
				edges: z.enum(['hard', 'soft', 'none']).optional().describe('light: hard = worn lit edges (wood, stone, metal, bone), soft = rounded (fur, skin, cloth, leaves), none = only shadows'),
				rows: z.array(z.string().min(1)).min(1).optional().describe('One string per pixel row, one character per pixel. Palette letters or your legend; . keeps the pixel, _ erases it. For shade and material every character except . is part of the mask'),
				at: point.optional().describe('grid, shade or material with rows: top left corner, default 0,0'),
				points: z.array(z.tuple([z.number(), z.number()])).min(1).optional().describe('dots, line: pixels. area: corners of the outline, at least 3; line and area take decimals too. stamp: top left corners. shade: pixels to shift'),
				width: z.number().min(0.5).max(12).optional().describe('line: texture pixels, default 1. Below 1 a curve gets gaps'),
				lip: z.string().optional().describe('line, area: colour of a lit edge along its lower right side. A dark line with a light lip looks engraved'),
				curve: z.boolean().optional().describe('line, area: bend smoothly through all points. For ornaments, veins, cracks'),
				taper: z.boolean().optional().describe('line: gets thinner towards its last point'),
				ramps: z.array(z.string()).optional().describe('picture: ramps to sort the colours into. Default: all with 4 shades or more'),
				rect: z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]).optional().describe('x, y, width, height on the face'),
				by: z.number().int().min(-6).max(6).optional().describe('shade, area: steps along the ramp, -1 is one darker'),
				from: z.string().optional().describe('swap: old colour. copy: source face. material: paint only over pixels that are in this ramp now'),
				flip: z.enum(['x', 'y']).optional().describe('grid, stamp, copy: mirrored'),
				legend: z.record(z.string(), z.string()).optional().describe('Extra characters for this step'),
			}))
			.min(1)
			.max(200),
		legend: z.record(z.string(), z.string()).optional().describe('Characters for all grids: {"o":"#d96a1c"}, or a whole ramp dark to light: {"1234":"bark"}. The palette letters always work'),
		light: z.enum(['hard', 'soft', 'none']).optional().describe('Light everything this call paints, after its last step. hard = worn lit edges (wood, stone, metal, bone), soft = rounded (fur, skin, cloth, leaves), none = no edges, but still shadows where parts meet. Leave it out to keep exactly the colours you draw. Pixels you draw by hand (grid, line, dots) at most fall into shadow by one shade'),
		texture,
		layer: z.string().optional().describe('Layer name. Default: the active layer'),
		frame: z.number().int().min(1).optional().describe('Animated texture: paint only this frame, from 1. Left out: all frames, except pixels that differ between them, which change on frame 1 only'),
		translucent: z.boolean().optional().describe('Allow half transparent #rrggbbaa. Only for glass, ice, slime'),
		show: z.boolean().default(true).describe('Return the picture'),
	},
	async run({ steps, ...input }, ctx) {
		const work: object[] = [], told: string[] = [];
		for (const step of steps) {
			const on = [step.on].flat();
			if (step.op !== 'picture') {
				work.push({ ...step, on });
				continue;
			}
			if (step.side === 'along') throw new ToolError('BAD_INPUT', 'picture needs the side from which the picture shows the thing.', 'Use front, left, right, back or top.');
			const { pixels, note } = await fromPicture(ctx, { on, side: step.side, ramp: step.ramp, ramps: step.ramps }, input.texture);
			work.push({ op: 'pixels', on, pixels });
			told.push(note);
		}
		const { value, files } = await ctx.call<PaintReport>('texture.paint', { ...input, steps: work });
		if (!value.pixels) return { text: ['Nothing changed: these pixels already had these colours.', ...value.notes].join('\n') };
		const lines = [`${value.pixels} px changed on ${value.texture}${value.layer ? `, layer ${value.layer}` : ''}. The texture has ${value.colors} colours.`];
		if (value.overlaps.length) lines.push(`UVs overlap: ${list(value.overlaps, 4)}. Run bb_uv with action pack.`);
		else if (value.alsoOn.length) lines.push(`Also visible on ${list(value.alsoOn, 8)}, which share these pixels.`);
		if (value.offPalette.length) lines.push(`Not in the palette: ${list(value.offPalette, 10)}`);
		const own = Object.keys(input.legend ?? {}).join('');
		if (own && /[a-z]/i.test(own)) lines.push(`Your legend letters ${own} went before palette letters of the same name.`);
		lines.push(...told, ...value.notes.slice(0, 8));
		const model = input.show ? await portrait(ctx, [...new Set(steps.flatMap((step) => step.on))]) : { images: [], values: undefined };
		if (model.values) lines.push(model.values);
		return { text: lines.join('\n'), images: [...model.images, ...files] };
	},
});

/* ---------- bb_texture ---------- */

interface LookReport {
	texture: string;
	width: number;
	height: number;
	frames: number;
	frame: number;
	layers?: { name: string; visible: boolean; opacity: number; blend: string; active: boolean }[];
	colors: { hex: string; count: number; shade?: string }[];
	colorCount: number;
	grids: GridText[];
	legend: Record<string, string>;
}

const manage = defineTool({
	name: 'bb_texture',
	title: 'Textures, layers, frames, glow',
	description: [
		'create: a new texture in the size of the UV space, put on every face that has none. view: shows a texture or faces enlarged, as text grid if you want to edit pixels exactly (the grid can go straight back into bb_paint), or repeated to judge how a block tiles. assign: puts a texture on faces (block and item models).',
		'layer: adds, changes or removes a layer; the first added layer keeps the old picture below as "base". animate: turns the texture into frames (new frames are copies, paint them with frame in bb_paint) and sets the .mcmeta values. 2 to 8 frames are enough, and only what moves should differ.',
		'glow: copies the pixels of the given colours into a separate mask (GeckoLib _glowmask, vanilla _eyes, blocks and items _emissive) without any halo; bb_export takes it along. Few pixels should glow. Run it again after repainting them. import: loads a PNG of the user.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		action: z.enum(['view', 'create', 'assign', 'layer', 'animate', 'glow', 'import']),
		texture,
		name: z.string().regex(/^[a-z0-9_./-]+$/, 'Minecraft allows only a-z 0-9 _ . / -').max(80).optional().describe('create, import, glow: name without .png'),
		size: vec2.optional().describe('create: only when it should differ from the UV space'),
		density: z.union([z.literal(1), z.literal(2)]).optional().describe('create: texture pixels per model pixel. 1 = as Minecraft itself, the default. 2 = twice as fine, only when the user wants a rich, close-up look (a boss, a showpiece weapon, a detailed reference picture) or their mod already has it; then every model of the mod. See bb_guide fine'),
		color: z.string().optional().describe('create: fill it with this colour'),
		parts: z.array(z.string()).optional().describe('view: faces such as head.north. create, assign: only these faces. glow: only pixels on these faces'),
		grid: z.boolean().optional().describe('view: also as text'),
		edge: z.enum(SIDES).optional().describe('view with side along: the outer side, as in bb_paint'),
		side: z.enum([...SIDES, 'along']).optional().describe('view with parts: these cubes as one picture from this side, or rolled out along the surface they form, with numbers along the edges, as bb_paint draws on it'),
		tile: z.number().int().min(2).max(5).optional().describe('view: repeat the picture this many times'),
		frame: z.number().int().min(1).optional().describe('view: which frame'),
		layer: z
			.object({
				name: z.string().min(1).max(40),
				do: z.enum(['add', 'set', 'remove']).default('add'),
				rename: z.string().min(1).max(40).optional(),
				visible: z.boolean().optional(),
				opacity: z.number().min(0).max(100).optional(),
				blend: z.enum(['default', 'multiply', 'add', 'darken', 'lighten', 'screen', 'overlay', 'color', 'difference']).optional(),
				index: z.number().int().min(0).optional().describe('0 is the bottom'),
			})
			.optional()
			.describe('layer: what to do. view: only its name counts'),
		frames: z.number().int().min(1).max(64).optional().describe('animate: how many'),
		frametime: z.number().int().min(1).max(1200).optional().describe('animate: ticks per frame, 20 = 1 second'),
		order: z.string().optional().describe('animate: play order from 1, e.g. "1 2 3 2" or "1:40 2 3 2" to hold frame 1 for 40 ticks'),
		interpolate: z.boolean().optional().describe('animate: blend between frames. Only for slow liquids, it smears shapes'),
		colors: z.array(z.string()).min(1).optional().describe('glow: colours that shine, e.g. ["ember.4"]'),
		path: z.string().optional().describe('import: PNG file'),
	},
	async run(input, ctx) {
		const { action, texture, name, size, density, color, parts, layer } = input;
		const need = <T>(value: T | undefined, field: string): T => {
			if (value === undefined) throw new ToolError('BAD_INPUT', `${action} needs "${field}".`);
			return value;
		};
		if (action === 'view') {
			const { value, files } = await ctx.call<LookReport>('texture.look', { on: parts, texture, frame: input.frame, layer: layer?.name, grid: input.grid, tile: input.tile, side: input.side, edge: input.edge });
			const lines = [`${value.texture} ${value.width}x${value.height / value.frames}${value.frames > 1 ? `, frame ${value.frame} of ${value.frames}` : ''}, ${value.colorCount} colours: ${list(value.colors.map((c) => `${c.shade ?? c.hex} ${c.count}`), 24)}`];
			if (value.layers) lines.push(`Layers, bottom to top: ${value.layers.map((l) => `${l.name}${l.active ? ' (active)' : ''}${l.visible ? '' : ' hidden'}${l.opacity === 100 ? '' : ` ${l.opacity}%`}${l.blend === 'default' ? '' : ` ${l.blend}`}`).join(', ')}`);
			for (const { label, rows } of value.grids) lines.push(label, ...rows.map((row) => `  ${row}`));
			if (value.grids.length) lines.push(`legend ${JSON.stringify(value.legend)}, _ is empty`);
			return { text: lines.join('\n'), images: files };
		}
		type Done = { ref: string; width?: number; height?: number; assigned?: number; layers?: string[]; frames?: number; mcmeta?: unknown; count?: number; share?: number };
		const edit = async (extra: object, timeout?: number) => (await ctx.call<Done>('texture.edit', { action, texture, name, size, density, color, parts, ...extra }, timeout ? { timeout } : {})).value;
		switch (action) {
			case 'create': {
				const done = await edit({});
				const { cubes } = await ctx.snapshot();
				const off = cubes.filter((cube) => FACES.every((face) => !cube.faces[face].enabled));
				if (off.length) return { text: `Created ${done.ref}, ${done.width}x${done.height}.`, next: `Every face of ${list(off.map((cube) => cube.name))} is switched off, so nothing can be seen or painted there. Switch them on: bb_uv, action set, items [{"part":"${off[0].name}.all","enabled":true}, ...].` };
				return { text: `Created ${done.ref}, ${done.width}x${done.height}${done.assigned ? `, on ${done.assigned} faces` : ''}.`, next: color ? undefined : 'It is empty. Start with bb_paint: one material step per ramp, with light.' };
			}
			case 'assign': {
				const done = await edit({});
				return { text: done.assigned ? `${done.ref} is now on ${done.assigned} more faces.` : `These faces already show ${done.ref}.` };
			}
			case 'layer': {
				const done = await edit({ layer: need(layer, 'layer') });
				return { text: `Layers of ${done.ref}, bottom to top: ${done.layers!.join(', ')}` };
			}
			case 'animate': {
				const { frames, frametime, order, interpolate } = input;
				if (frames === undefined && frametime === undefined && order === undefined && interpolate === undefined) throw new ToolError('BAD_INPUT', 'animate needs frames, frametime, order or interpolate.');
				const done = await edit({ animation: { frames, frametime, order, interpolate } });
				return { text: `${done.ref} has ${done.frames} frame${done.frames === 1 ? '' : 's'}. mcmeta: ${JSON.stringify(done.mcmeta)}` };
			}
			case 'glow': {
				const done = await edit({ glow: { colors: need(input.colors, 'colors'), name } });
				const share = Math.round(done.share! * 1000) / 10;
				return { text: `${done.ref} holds ${done.count} glowing px, ${share}% of what is painted.${share > 30 ? ' That is a lot: glow loses its effect when much of the surface shines.' : ''}` };
			}
			case 'import': {
				const path = need(input.path, 'path');
				if (!/\.png$/i.test(path)) throw new ToolError('BAD_INPUT', 'Only .png files can be imported.');
				const data = await ctx.files.read(path);
				const done = await edit({ name: name ?? basename(path).replace(/\.png$/i, '').toLowerCase().replace(/[^a-z0-9_.-]+/g, '_'), png: data.toString('base64') }, 60_000);
				return { text: `Imported ${done.ref}, ${done.width}x${done.height}.` };
			}
		}
	},
});

export default defineFeature({ id: 'texture', tools: [uv, palette, paint, manage] });
