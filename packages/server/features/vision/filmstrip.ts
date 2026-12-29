import { resolveRef, ToolError, type Motion, type MotionFrame, type Ref, type Vec3 } from '@bbmcp/contract';
import { defineTool, z, type ToolContext, type ToolOutput } from '../../core/api.ts';
import { project, type Camera, type Direction } from './camera.ts';
import { encodeGif } from './gif.ts';
import { fitText, hex, Image, luminance, mix, textWidth, type Rgb } from './image.ts';
import { list } from './look.ts';
import { gap, lanes, lowest, tellingFrames, type Lane } from './motion.ts';
import { buildScene, scenePoints, type Bounds, type Scene } from './scene.ts';
import { boundsOrThrow, current, num, parseViews, partsOf, png, remember, toldOf, VIEW_HELP } from './studio.ts';
import { backdrop, drawView, INK, mark, PAPER, type Show, type View } from './view.ts';

const GHOSTLY = hex('#2f80ff');
const MOST_LANES = 8;
/** What a client takes in without scaling it down, at 4:3. */
const WIDEST = 1568, TALLEST = 1176;
/** Between two moments, and between two views of one moment. */
const GAP = 8, SEAM = 2;
const MARGIN = 10;
/** Pictures in a GIF. */
const MOST_FRAMES = 400;

export const filmstrip = defineTool({
	name: 'bb_filmstrip',
	title: 'Look at an animation',
	description:
		'Shows an animation as a row of poses from a camera that does not move, computed by Blockbench itself (easing, splines, Molang). The blue outline is the pose shown before. '
		+ 'With two views each moment is a block of both. The arcs picture draws the path of the far end of the busiest bones, one dot per tick: dots close together are slow, far apart fast. '
		+ 'The timing chart has one lane per moving bone: bar height = speed of that bone\'s own movement, diamonds = keys. '
		+ 'Look for: a wind-up before the action, one clearly fastest part, a settle at the end, bones that do not all start and stop together, feet that stay on the ground line. '
		+ 'A person cannot see movement in a strip: pass gif to save the clip as a moving picture they can open, and tell them where it is.',
	scope: 'project',
	effect: 'read',
	input: {
		animation: z.string().optional().describe('Handle or name. Needed only when there are several'),
		views: z.array(z.string()).min(1).max(2).optional().describe(`${VIEW_HELP}. Default: left and front_left`),
		ticks: z.array(z.number().min(0)).min(1).max(24).optional().describe('Exactly these moments (20 ticks = 1 s). Default: the key poses plus the middle of the fastest parts'),
		count: z.number().int().min(2).max(24).default(8).describe('How many poses, when ticks is not given'),
		range: z.array(z.number().min(0)).length(2).optional().describe('Only this part of the animation: first and last tick'),
		show: z.enum(['textured', 'clay', 'silhouette']).default('textured').describe('silhouette shows best whether each pose reads'),
		focus: z.array(z.string()).min(1).optional().describe('Zoom in on these bones or cubes'),
		size: z.number().int().min(96).max(800).optional().describe('Width of one pose. Default: as large as a picture of 1568 x 1176 allows, so fewer ticks or one view make them larger'),
		gif: z
			.object({
				path: z.string().regex(/\.gif$/i, 'must end in .gif').describe('Where to save it inside the project folder, e.g. previews/bite.gif'),
				view: z.string().default('front_left').describe('Any view except user'),
				size: z.number().int().min(120).max(960).default(480).describe('Width in pixels'),
				overwrite: z.boolean().default(false).describe('Replace a file that is already there'),
			})
			.optional()
			.describe('Also save the clip, or the range, as an animated GIF at the speed of the game: 50 pictures per second (25 from 8 seconds on), as smooth as a GIF plays, repeating. show and focus apply to it too'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const { snapshot: rest } = await current(ctx);
		if (!rest.animations.length) throw new ToolError('NOT_FOUND', 'This project has no animations.', rest.project.animated ? 'Make one with bb_animate.' : 'This format cannot be animated.');
		if (!input.animation && rest.animations.length > 1) {
			throw new ToolError('AMBIGUOUS', `There are ${rest.animations.length} animations.`, `Pass animation: ${list(rest.animations.map((a) => a.ref))}.`);
		}
		const clip = input.animation ? resolveRef(rest.animations, input.animation, 'animation') : rest.animations[0];
		const { snapshot, meshes } = await current(ctx, [clip.ref]);
		const full = snapshot.motion!.find((m) => m.animation === clip.ref) ?? snapshot.motion![0];
		const [first, last] = input.range ?? [0, clip.length];
		if (first > last || first > clip.length) throw new ToolError('BAD_INPUT', `The range ${first} to ${last} does not fit an animation of ${num(clip.length)} ticks.`);
		const motion = { ...full, frames: full.frames.filter((frame) => frame.t >= first - 1e-6 && frame.t <= last + 1e-6) };
		if (!motion.frames.length) motion.frames = [full.frames.reduce((best, frame) => (Math.abs(frame.t - first) < Math.abs(best.t - first) ? frame : best))];

		const all = lanes(snapshot, clip, motion);
		const times = motion.frames.map((frame) => frame.t);
		const loop = clip.loop === 'loop' && !input.range;
		const keys = [...new Set(clip.tracks.flatMap((track) => track.keys.map((key) => key.t)))].filter((t) => t >= first && t <= last);
		const nearest = (t: number) => times.reduce((best, time, i) => (Math.abs(time - t) < Math.abs(times[best] - t) ? i : best), 0);
		const picked = input.ticks ? [...new Set(input.ticks.map(nearest))].sort((a, b) => a - b) : tellingFrames(times, keys, all, input.count, loop);

		const scenes = motion.frames.map((frame) => buildScene(snapshot, { frame, meshes }));
		const bounds = boundsOrThrow(...scenes);
		const names = input.views ?? ['left', 'front_left'];
		if (names.includes('user')) throw new ToolError('BAD_INPUT', 'The user\'s own view cannot be used for a filmstrip.', 'Pick a named view or "yaw/pitch".');
		if (input.gif?.view === 'user') throw new ToolError('BAD_INPUT', 'The user\'s own view cannot be used for a GIF.', 'Pick a named view or "yaw/pitch".');
		const directions = parseViews(names).map((request) => request.direction(bounds));
		let points: Iterable<Vec3> = scenePoints(...scenes);
		if (input.focus) {
			const parts = partsOf(snapshot, input.focus);
			points = scenes.flatMap((scene) => scene.faces.filter((face) => parts.some(({ covers }) => covers(scene.parts[face.part]))).flatMap((face) => face.points));
		}
		const framed = [...points];
		const extents = directions.map((d) => extentOf(d, framed));
		const busy = [...all].sort((a, b) => b.travel - a.travel).slice(0, MOST_LANES);
		const shown = all.filter((lane) => busy.includes(lane));
		const moves = shown.length > 0 && times.length > 1;
		const chartHeight = moves ? CHART.top + CHART.lane * shown.length + CHART.bottom : 0;
		const plan = arrange(extents, picked.length + (moves ? 1 : 0), chartHeight && chartHeight + GAP, input.size);
		const { cells, scale, columns, beside } = plan;
		const cameras = directions.map((d, v) => cameraFor(d, extents[v], scale));
		const background = backdrop(scenes[0], input.show);
		const ink = luminance(background) < 0.5 ? PAPER : INK;

		const draw = (index: number, v: number, fade?: number) =>
			drawView(scenes[index], cameras[v], { show: input.show, width: cells[v].width, height: cells[v].height, background, guides: bounds, label: false, samples: 2, clashes: false, fade });
		const isKey = new Set(keys.map(nearest));
		const color = new Map(shown.map((lane, i) => [lane.ref, mark(i)]));
		const blocks = picked.map((index, k) => directions.map((_direction, v) => {
			const view = draw(index, v);
			if (k) ghostOutline(view, draw(picked[k - 1], v));
			if (v === 0) view.image.text(6, 6, `t${num(times[index])}${isKey.has(index) ? ' \u25c6' : ''}`, ink);
			if (k === 0) view.image.text(6, view.image.height - 14, names[v].replace(/_/g, ' '), mix(ink, background, 0.35), 1);
			return view.image;
		}));
		if (moves) blocks.push(directions.map((_direction, v) => arcsView(draw(0, v, 0.55), cameras[v], shown.filter((lane) => busy.indexOf(lane) < 5), color, isKey, v ? '' : 'arcs', ink)));
		const picture = new Image(plan.width, plan.height, hex('#8b929c'));
		blocks.forEach((block, i) => {
			let x = (i % columns) * (plan.block.width + GAP), y = Math.floor(i / columns) * (plan.block.height + GAP);
			for (const cell of block) {
				picture.rect(x, y, beside ? cell.width : plan.block.width, beside ? plan.block.height : cell.height, background);
				picture.blit(cell, x, y);
				if (beside) x += cell.width + SEAM;
				else y += cell.height + SEAM;
			}
		});
		if (moves) picture.blit(timing(shown, times, picked, color, plan.width), 0, plan.height - chartHeight);

		const low = lowest(snapshot, motion.frames);
		const [deep, high] = [Math.min(...low), Math.max(...low)];
		const text = [
			`${clip.ref}: ${num(clip.length)} ticks (${num(clip.length / 20)} s), ${clip.loop}. ${all.length ? `${all.length} of ${snapshot.bones.length} bones move by themselves.` : 'Nothing moves.'}`,
			`Poses at ticks ${picked.map((i) => `${num(times[i])}${isKey.has(i) ? '*' : ''}`).join(', ')} (* = has keys).`,
			...busy.slice(0, 5).map((lane) => `  ${lane.ref}: fastest ${num(lane.peak)} px/tick at ${num(lane.peakAt)}, ${num(lane.travel)} px in all`),
		];
		if (all.length > shown.length) text.push(`  The chart shows the ${shown.length} busiest bones.`);
		if (input.size && plan.smaller) text.push(`Poses were drawn ${Math.max(...cells.map(({ width }) => width))} px wide so that the sheet fits. Fewer ticks or one view make them larger.`);
		text.push(high - deep < 0.05 ? `Lowest point stays at y ${num(deep)}.` : `Lowest point: y ${num(deep)} at tick ${num(times[low.indexOf(deep)])}, up to y ${num(high)} at tick ${num(times[low.indexOf(high)])}.`);
		if (loop && times.length > 2) text.push(`Last frame against first: ${num(gap(snapshot, motion.frames[0], motion.frames.at(-1)!))} px apart at most.`);
		if (input.gif) {
			const fine = (await finer(ctx, clip.ref, first, last)) ?? motion.frames;
			const pictures = fine === motion.frames ? scenes : fine.map((frame) => buildScene(snapshot, { frame, meshes }));
			text.push(await saveGif(ctx, input.gif, pictures, fine.map(({ t }) => t), input.focus ? framed : [...framed, ...scenePoints(...pictures)], { bounds, background, show: input.show, loop, length: clip.length }));
		}
		remember(ctx, { snapshot }, 'filmstrip', [clip.ref, ...names]);
		return { text: text.join('\n'), images: [png(picture, `${clip.name}: ${names.join(' and ')}`)] };
	},
});

interface Extent {
	/** Picture pixels per model pixel at scale 1. More than 1 only for an eye that stands somewhere: things there get smaller with the distance. */
	zoom: number;
	x: number;
	y: number;
	width: number;
	height: number;
}
/** What a view covers at one picture pixel per model pixel, with an eye: per model pixel in the middle of the model. */
export function extentOf(d: Direction, points: readonly Vec3[]): Extent {
	const zoom = d.eye ? points.reduce((sum, point) => sum + project({ ...d, scale: 1, cx: 0, cy: 0 }, point)[2], 0) / points.length : 1;
	const flat = points.map((point) => project({ ...d, scale: zoom, cx: 0, cy: 0 }, point));
	const [x, y, right, low] = flat.reduce(([x1, y1, x2, y2], [px, py]) => [Math.min(x1, px), Math.min(y1, py), Math.max(x2, px), Math.max(y2, py)], [Infinity, Infinity, -Infinity, -Infinity]);
	return { zoom, x, y, width: right - x, height: low - y };
}
type Size = Pick<Extent, 'width' | 'height'>;
const cellOf = ({ width, height }: Size, scale: number) => ({ width: Math.max(72, Math.ceil(width * scale) + 2 * MARGIN), height: Math.max(48, Math.ceil(height * scale) + 2 * MARGIN) });
function cameraFor(d: Direction, extent: Extent, scale: number): Camera {
	const cell = cellOf(extent, scale);
	return { ...d, scale: scale * extent.zoom, cx: Math.round((cell.width - extent.width * scale) / 2 - extent.x * scale), cy: Math.round((cell.height - extent.height * scale) / 2 - extent.y * scale) };
}

export interface Arrangement {
	scale: number;
	columns: number;
	/** The views of one moment stand side by side instead of one above the other. */
	beside: boolean;
	cells: { width: number; height: number }[];
	block: { width: number; height: number };
	width: number;
	height: number;
	/** `size` did not fit. */
	smaller: boolean;
}
/**
 * The largest scale at which all moments fit into a picture between 4:3 and 16:9. A tall column of small poses is what a client scales down until
 * nothing is left to see. `extra` is the height of the chart below.
 */
export function arrange(extents: Size[], count: number, extra: number, size?: number): Arrangement {
	const widest = Math.max(...extents.map(({ width }) => width), 1e-3), highest = Math.max(...extents.map(({ height }) => height), 1e-3);
	const top = size ? (size - 2 * MARGIN) / widest : Math.min(40, 560 / widest, 560 / highest);
	// Whoever asks for a size gets it as long as the picture stays whole for the client.
	const tallest = size ? WIDEST : TALLEST;
	for (let scale = top; ; scale *= 0.98) {
		const cells = extents.map((extent) => cellOf(extent, scale));
		let best: (Arrangement & { cost: number }) | undefined;
		for (const beside of cells.length > 1 ? [false, true] : [false]) {
			const [across, down] = [cells.map((c) => c.width), cells.map((c) => c.height)], seams = SEAM * (cells.length - 1);
			const sum = (list: number[]) => list.reduce((a, b) => a + b, seams);
			const block = beside ? { width: sum(across), height: Math.max(...down) } : { width: Math.max(...across), height: sum(down) };
			for (let columns = 1; columns <= count; columns++) {
				const rows = Math.ceil(count / columns);
				const width = columns * (block.width + GAP) - GAP, height = rows * (block.height + GAP) - GAP + extra;
				if (width > WIDEST || (height > tallest && scale > top / 50)) continue;
				// Empty places cost as much as a shape that has to be scaled down.
				const shape = width / height, cost = Math.abs(Math.log(shape / 1.5)) + (rows * columns - count) / count;
				if (!best || cost < best.cost) best = { scale, columns, beside, cells, block, width: Math.max(width, extra ? 620 : 0), height, smaller: scale < top * 0.999, cost };
			}
		}
		if (best) return best;
	}
}

interface GifWish {
	path: string;
	view: string;
	size: number;
	overwrite: boolean;
}
/** The game draws many pictures between two ticks, and 50 per second is the most that every program plays from a GIF. A long clip gets fewer. */
async function finer(ctx: ToolContext, clip: Ref, first: number, last: number): Promise<MotionFrame[] | undefined> {
	const rate = [50, 25].find((perSecond) => ((last - first) / 20) * perSecond < MOST_FRAMES);
	if (!rate) return undefined;
	const { motion } = (await ctx.call<{ motion: Motion[] }>('core.motion', { animations: [clip], step: 20 / rate }, { timeout: 60_000 })).value;
	const frames = motion.find(({ animation }) => animation === clip)?.frames.filter(({ t }) => t >= first - 1e-6 && t <= last + 1e-6) ?? [];
	// A clip whose length is no multiple of the step still has to reach its last pose.
	return frames.length > 1 ? frames : undefined;
}

async function saveGif(ctx: ToolContext, wish: GifWish, scenes: Scene[], times: number[], points: readonly Vec3[], look: { bounds: Bounds; background: Rgb; show: Show; loop: boolean; length: number }): Promise<string> {
	if (scenes.length > MOST_FRAMES) throw new ToolError('BAD_INPUT', `${scenes.length} pictures are too many for one GIF.`, `Pass a range of at most ${MOST_FRAMES} ticks.`);
	// Better to hear it before the work than after.
	if (!wish.overwrite && (await ctx.files.exists(wish.path))) throw new ToolError('BAD_INPUT', `${wish.path} already exists.`, 'Pick another name, or pass overwrite: true in gif.');
	const [d] = parseViews([wish.view]).map((request) => request.direction(look.bounds));
	const extent = extentOf(d, points), scale = Math.min((wish.size - 2 * MARGIN) / extent.width, (wish.size - 2 * MARGIN) / extent.height);
	const cell = { ...cellOf(extent, scale), width: wish.size };
	const camera = cameraFor(d, extent, scale);
	camera.cx += Math.round((wish.size - cellOf(extent, scale).width) / 2);
	// The last picture of a loop is the first one again. A clip that ends stays for a moment, so that one sees where.
	const closed = look.loop && scenes.length > 2 && Math.abs(times[times.length - 1] - look.length) < 1e-3;
	const last = closed ? scenes.length - 1 : scenes.length;
	const frames = scenes.slice(0, last).map((scene) => drawView(scene, camera, { show: look.show, ...cell, background: look.background, guides: look.bounds, label: false, samples: 2, clashes: false }).image);
	const at = (t: number) => Math.round((t - times[0]) * 5);
	const delays = frames.map((_frame, i) => (i + 1 < times.length ? Math.max(2, at(times[i + 1]) - at(times[i])) : Math.max(2, at(look.length) - at(times[i]) || 5)));
	if (!look.loop) delays[delays.length - 1] = 60;
	const data = encodeGif(frames, delays);
	const path = await ctx.files.write(wish.path, data, { overwrite: wish.overwrite });
	const told = toldOf(ctx), first = !told.gif;
	told.gif = true;
	return `Saved a GIF of ${frames.length} pictures at ${Math.round(100 / Math.min(...delays))} per second, ${cell.width} x ${cell.height}, ${Math.ceil(data.length / 1024)} kB: ${path}.${first ? ' Any browser plays it. Tell the user where it is.' : ''}`;
}

/** Outline of the pose shown before, where the current one does not cover it. */
function ghostOutline(view: View, before: View): void {
	const { width, height } = view.image;
	const n = view.raster.samples;
	const filled = ({ raster }: View, x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && raster.face[y * n * raster.width + x * n] >= 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (!filled(before, x, y) || filled(view, x, y)) continue;
			const edge = !filled(before, x - 1, y) || !filled(before, x + 1, y) || !filled(before, x, y - 1) || !filled(before, x, y + 1);
			view.image.set(x, y, GHOSTLY, edge ? 0.95 : 0.1);
		}
	}
}

function arcsView(view: View, camera: Camera, shown: Lane[], colors: Map<string, Rgb>, keys: Set<number>, title: string, ink: Rgb): Image {
	const { image } = view;
	for (const lane of shown) {
		const color = colors.get(lane.ref)!;
		const path = lane.trail.map((point) => project(camera, point));
		path.slice(1).forEach(([x, y], i) => image.line(path[i][0], path[i][1], x, y, color));
		path.forEach(([x, y], i) => {
			if (keys.has(i)) image.disc(x, y, 4, PAPER);
			image.disc(x, y, keys.has(i) ? 3 : 2, color);
		});
	}
	image.text(6, 6, title, ink);
	return image;
}

const CHART = { top: 34, lane: 30, bottom: 6 };
/** Speed per tick and bone. The same bars in every lane at the same time look mechanical, and here one sees it. */
function timing(shown: Lane[], times: number[], picked: number[], colors: Map<string, Rgb>, width: number): Image {
	const { top, lane: tall } = CHART;
	// Large letters where there is room for them.
	const size = width >= 1000 ? 2 : 1, label = size === 2 ? 220 : 132, end = 16;
	const image = new Image(width, top + tall * shown.length + CHART.bottom, PAPER);
	const soft = mix(PAPER, INK, 0.18), text = mix(PAPER, INK, 0.75);
	const [from, to] = [times[0], times.at(-1)!];
	const x = (t: number) => label + ((t - from) / (to - from)) * (width - label - end);
	const step = [1, 2, 5, 10, 20, 50, 100].find((s) => (x(from + s) - x(from)) >= 24 * size) ?? 200;
	for (const i of picked) image.rect(x(times[i]) - 1, top - 6, 3, tall * shown.length + 8, soft);
	for (let t = Math.ceil(from / step) * step; t <= to; t += step) {
		image.rect(x(t), top - 8, 1, 6, text);
		const word = String(t);
		image.text(Math.min(x(t) - textWidth(word, size) / 2, width - textWidth(word, size) - 1), 8, word, text, size);
	}
	image.text(6, 8, 'ticks', text, size);
	shown.forEach((lane, row) => {
		const color = colors.get(lane.ref)!;
		const base = top + tall * (row + 1) - 9;
		image.rect(label, base, width - label - end, 1, soft);
		lane.speed.forEach((speed, i) => {
			const h = Math.round((speed / lane.peak) * (tall - 11));
			const left = Math.round(x(times[i]));
			if (speed > 1e-3) image.rect(left, base - Math.max(1, h), Math.max(1, Math.round(x(times[i + 1])) - left - 1), Math.max(1, h), color);
		});
		for (const key of lane.keys) {
			if (key < from || key > to) continue;
			for (let k = 0; k < 4; k++) image.rect(x(key) - k, base + 1 + k, 2 * k + 1, 1, INK), image.rect(x(key) - k, base + 7 - k, 2 * k + 1, 1, INK);
		}
		image.text(6, base - 5 - 7 * size, fitText(lane.name, label - 10, size), color, size);
		image.text(6, base - 1, `max ${num(lane.peak)} px/t`, text, 1);
	});
	return image;
}
