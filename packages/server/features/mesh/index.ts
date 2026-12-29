import { ToolError, type Vec3 } from '@bbmcp/contract';
import { detailOf } from '@bbmcp/quality';
import { defineFeature, defineTool, z, type ToolOutput } from '../../core/api.ts';
import { current } from '../vision/studio.ts';
import { colour } from './colour.ts';
import { glows } from './glow.ts';
import { compared, keep, kindOf, memoryOf, readMesh, recall, turningOf, type Kept, type Memory } from './memory.ts';
import { motion } from './motion.ts';
import { openMesh, type Opened } from './open.ts';
import { edit, editsInput, findPairs, reach, type Edits } from './parts.ts';
import { shape } from './shape.ts';
import { asPng, openSheet } from './show.ts';
import { heading, HEADINGS, mainAxes, type Heading, type Placement } from './stage.ts';

const list = (items: readonly string[], max = 10) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));
const num = (v: number) => String(Math.round(v * 10) / 10);

function describe(opened: Opened): string[] {
	const { parts, volume } = opened, total = volume.count;
	const lines = parts.slice().sort((a, b) => b.cells.length - a.cells.length).slice(0, 44).map((part) => {
		const share = Math.round((part.cells.length / total) * 100);
		const extra = [part.form !== 'auto' && `as ${part.form}`, part.boxes && `${part.boxes} cubes`, part.from.length && `in the file: ${list(part.from, 4)}`].filter(Boolean).join('; ');
		return `- ${part.name}${part.parent ? ` on ${part.parent}` : ' (root)'}: ${reach(part.cells, opened)}, ${share || '<1'}%${extra ? `; ${extra}` : ''}`;
	});
	return [`${parts.length} parts, each will be a bone:`, ...lines];
}

const mesh = defineTool({
	name: 'bb_mesh',
	title: 'Read a 3D file',
	description: [
		'Opens a 3D file of the user (GLB, glTF, FBX, OBJ, STL, PLY) as the source for a Minecraft model, and divides it into parts. The model stays as it is. bb_cast then makes cubes of it.',
		'- open: reads the file, says what it found and what it had to guess (which way is up and front, the size), and shows it. Look first: is it upright, does it face front (its nose left in the picture "left")? If not, open again with up, front or straighten.',
		'- parts: you know what the thing is, the tool does not. Give the parts their names, cut out what should move or be shaped by itself (head, jaw, ears, each leg; blade, guard, grip, pommel), join what belongs together. Read coordinates off the rulers. A few parts well chosen beat many; leave the skin of a wing in one part. In one call: join, cut, split, rename, parent, set, in this order.',
		'- look: other sides. compare: the file above, your model below, from the same sides, with numbers. Do it after every bb_cast and after your own changes.',
	].join('\n'),
	scope: 'project',
	// Only the project notes, so that work goes on after a restart. The model stays as it is.
	effect: 'write',
	input: {
		action: z.enum(['open', 'parts', 'look', 'compare']),
		path: z.string().optional().describe('open: the file, as the user gave it'),
		size: z.number().min(4).max(160).optional().describe('open: model pixels, 16 to a block. Default: from the units of the file if they make sense. A player is 32 high, a held sword 24 to 40 long, a block 16'),
		measure: z.enum(['longest', 'height']).default('longest').describe('open: which side `size` is'),
		up: z.enum(HEADINGS).optional().describe('open: axis of the file that should point up'),
		front: z.enum(HEADINGS).optional().describe('open: axis of the file it looks along'),
		straighten: z.enum(['upright', 'lying']).optional().describe('open: turn it by its own shape, for things that lie askew. upright: longest side up and the flat side to the left and right, for weapons; lying: longest side front to back'),
		...editsInput,
		views: z.array(z.string()).min(1).max(4).optional().describe('look, compare: front, left, back, right, top, bottom, front_left, back_right, ... or "yaw/pitch"'),
		show: z.enum(['colour', 'parts', 'clay', 'silhouette']).optional().describe('look: default parts. compare: default colour, clay when nothing is painted'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const { action } = input, snapshot = await ctx.snapshot();
		const edits = Object.fromEntries(Object.entries(input).filter(([key, value]) => key in editsInput && value !== undefined)) as Edits;
		const detail = detailOf(snapshot.meta.brief), kind = kindOf(snapshot);
		if (action === 'open') {
			const path = input.path ?? memoryOf(ctx).get(ctx.project().uuid)?.kept.path ?? (snapshot.meta.ext?.mesh as Kept | undefined)?.path;
			if (!path) throw new ToolError('BAD_INPUT', 'open needs the path of the file.');
			const { mesh, images, notes } = await readMesh(ctx, path), java = snapshot.project.format === 'java_block';
			const up: Heading = input.up ?? heading(mesh.up.axis, mesh.up.sign);
			const spare: Heading = up.endsWith('z') ? '-y' : 'z';
			const front: Heading = input.front ?? (mesh.front && !up.endsWith(mesh.front.axis) ? heading(mesh.front.axis, mesh.front.sign) : spare);
			if (up.slice(-1) === front.slice(-1)) throw new ToolError('BAD_INPUT', `up and front cannot both lie on ${up.slice(-1)}.`);
			const guesses: string[] = [];
			if (!input.up && !input.straighten) guesses.push(`up is ${up} (${mesh.up.known ? 'the file says so' : `usual for ${mesh.format.toUpperCase()}, the file does not say`})`);
			if (!input.front && !input.straighten) guesses.push(`front is ${front} (${mesh.front?.known ? 'the file says so' : 'only a habit, check the picture'})`);
			let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
			for (const i of mesh.index) for (let k = 0; k < 3; k++) {
				const v = mesh.position[i * 3 + k];
				if (v < min[k]) min[k] = v;
				if (v > max[k]) max[k] = v;
			}
			const extent = max.map((v, k) => v - min[k]), longest = Math.max(...extent), metres = mesh.unit === null ? null : longest * mesh.unit;
			let { size } = input;
			if (!size) {
				const real = metres === null ? 0 : metres * 16;
				const fallback = { entity: 32, block: 16, item: 32 }[kind];
				size = real >= 8 && real <= (java ? 48 : 96) ? Math.round(real) : fallback;
				guesses.push(size === Math.round(real) ? `size ${size} px, from its ${num(metres!)} m` : `size ${size} px${metres === null ? ', the file has no unit' : `, because ${metres < 0.05 ? metres.toPrecision(2) : num(metres)} m cannot be meant`}`);
			}
			if (java && size > 48) throw new ToolError('TARGET_LIMIT', `${size} px do not fit: block and item models end at 48 px (three blocks).`, 'Take a smaller size, or a GeckoLib target.');
			const place: Placement = { up, front, straighten: input.straighten ?? 'no', size, measure: input.measure, middle: java ? 8 : 0 };
			let opened = openMesh(path, mesh, images, place, { detail, kind, turning: turningOf(snapshot) });
			if (java && opened.stage.max[1] > 32) {
				place.floor = -16;
				opened = openMesh(path, mesh, images, place, { detail, kind, turning: turningOf(snapshot) });
			}
			findPairs(opened);
			if (Object.keys(edits).length) edit(opened, edits);
			const memory: Memory = { opened, kept: { path, place, detail, edits: Object.keys(edits).length ? [edits] : [] } };
			memoryOf(ctx).set(ctx.project().uuid, memory);
			await keep(ctx, memory);
			const { stage, volume, symmetric, alike } = opened, { facts } = volume;
			const found = [
				`${mesh.format.toUpperCase()}, ${mesh.index.length / 3} triangles, ${mesh.materials.length} material${mesh.materials.length === 1 ? '' : 's'}, ${images.filter(Boolean).length} picture${images.filter(Boolean).length === 1 ? '' : 's'}${mesh.color ? ', painted corners' : ''}`,
				mesh.skin ? `a skeleton of ${mesh.joints.length} joints` : '', mesh.clips.length ? `${mesh.clips.length} movement${mesh.clips.length === 1 ? '' : 's'}: ${list(mesh.clips.map(({ name, length }) => `${name} ${num(length)} s`), 8)}` : '',
				symmetric ? 'the same left and right' : `left and right differ (${Math.round(alike * 100)}% alike)`,
			].filter(Boolean);
			const doubts = [...mesh.notes, ...notes];
			if (facts.open > 0.25) doubts.push(`${Math.round(facts.open * 100)}% of the surface has no inside at this size: thin sheets or an open shell. Such parts become planes or 1 px plates.`);
			if (facts.enclosed > 0.15) doubts.push(`${Math.round(facts.enclosed * 100)}% of the inside was found only because no air gets in: the surface is broken or turned inside out in places. The shape is right, check for lumps.`);
			if (!mesh.color && !images.some(Boolean) && mesh.materials.every(({ color }) => color.slice(0, 3).every((v) => Math.abs(v - color[0]) < 12))) doubts.push('The file has no colours. bb_cast colour would make it grey, so paint it yourself.');
			if (opened.guessed?.length) guesses.push(`names from where the parts are: ${opened.guessed.join(', ')} (correct them)`);
			// A long thing that lies across the axes gets no clean boxes.
			const [long] = mainAxes(stage.position).axes, lean = (Math.acos(Math.min(1, Math.max(...long.map(Math.abs)))) * 180) / Math.PI;
			if (kind === 'item' && !input.straighten && lean > 4) doubts.push(`It lies askew by ${Math.round(lean)} degrees. straighten "upright" sets it along the axes.`);
			const glowing = glows(opened);
			if (glowing.length) doubts.push(`It glows in the file at ${glowing.map(({ part, color, at }) => `${part} (${color}, around ${at.join(', ')})`).join('; ')}. Afterwards bb_texture glow can do the same.`);
			return {
				text: [`Found: ${found.join('; ')}.`, `It stands ${stage.max.map((v, k) => num(v - stage.min[k])).join(' x ')} px (x, y, z).`, ...(guesses.length ? [`Assumed: ${guesses.join('; ')}.`] : []), ...doubts.map((note) => `Note: ${note}`), ...describe(opened)].join('\n'),
				images: [asPng(openSheet(opened), 'the file, and its parts with rulers in model pixels')],
				next: 'Is it upright and does it look to the front? Then name and correct the parts (action parts), as somebody who knows what it is. After that bb_cast shape.',
			};
		}
		const memory = await recall(ctx), { opened } = memory;
		if (action === 'parts') {
			if (!Object.keys(edits).length) return { text: describe(opened).join('\n'), images: [asPng(openSheet(opened, ['front', 'left', 'top']), 'parts')] };
			const notes = edit(opened, edits);
			memory.kept.edits.push(edits);
			await keep(ctx, memory);
			return { text: [...notes, ...describe(opened)].join('\n'), images: [asPng(openSheet(opened, ['front', 'left', 'top']), 'parts')], next: 'If the parts are right: bb_cast shape.' };
		}
		if (action === 'look') return { images: [asPng(openSheet(opened, input.views ?? ['front', 'left', 'top'], input.show ?? 'parts'), 'the file')] };
		const take = await current(ctx);
		if (!take.snapshot.cubes.length) throw new ToolError('BAD_INPUT', 'There is no model to compare with yet.', 'Make one with bb_cast, or by hand with bb_build: both can be compared.');
		return compared(ctx, opened, input.views, input.show);
	},
});

/* ---------- bb_cast ---------- */

const cast = defineTool({
	name: 'bb_cast',
	title: 'Turn the 3D file into cubes',
	description: [
		'Makes the Minecraft model from the file opened with bb_mesh, in the steps you would take by hand. Each is one undo step and shows the file beside the model.',
		'- shape: every part is built as what it is. A blade gets a back, a ground edge and a point; horns and tails taper in a row; legs become thigh, shank and foot; a pommel is stepped; a trunk becomes chest and hips; a head skull, snout, jaw and ears; what is thinner than a pixel is a flat plane with holes. The rest is a few cubes where they cover most. It goes by the names of the parts, so name them first. It is a first model with the right proportions, joints and names. Judge it part by part: keep what is good, and rebuild a weak part by hand in its bone (bb_build, chain for rows), measured on the file. From detailed on the head, the outline of fur and the small things that tell a story are yours to make. How many follows the level of detail in bb_brief. Every part becomes a bone with its joint. Not happy? Correct the parts with bb_mesh and call it again: it rebuilds in place. Or change single cubes with bb_edit, that is what a modeller does last.',
		'- colour: brings the colours of the file onto the cubes, as a few ramps of close shades in clean patches, lays out the UV and sets the palette. It is the ground, not the finished texture: then add light and materials with bb_paint, and draw eyes and other small marks by hand, sharper than they come out here.',
		'- motion: brings the movements of a skeleton in the file over as clips, as few keys as they need. For targets with animations. A file without a skeleton has none: make them with bb_animate.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		what: z.enum(['shape', 'colour', 'motion']),
		label: z.string().min(1).max(60).optional().describe('For the undo history'),
		cubes: z.number().int().min(1).max(300).optional().describe('shape: about how many in all, instead of what the level of detail gives'),
		parts: z.array(z.string()).optional().describe('colour: only these bones or cubes. Default: everything'),
		ramps: z.number().int().min(1).max(8).default(5).describe('colour: at most this many materials'),
		ramp_names: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,23}$/)).max(8).optional().describe('colour: what they are called, largest area first, e.g. ["fur", "belly", "socks"]. Call once without to see them'),
		clips: z.record(z.string(), z.string().regex(/^[A-Za-z][A-Za-z0-9_.]{0,47}$/)).optional().describe('motion: movement in the file to the name of the clip, e.g. {"Walk": "move.walk"}. Default: all, named by what they are called'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const memory = await recall(ctx);
		if (input.what === 'shape') return shape(ctx, memory, input);
		if (input.what === 'colour') return colour(ctx, memory, input);
		return motion(ctx, memory, input);
	},
});

export default defineFeature({ id: 'mesh', tools: [mesh, cast] });
