import { resolveRef, ToolError, type Vec3 } from '@bbmcp/contract';
import { defineTool, z, type ToolOutput } from '../../core/api.ts';
import { project, type Camera } from './camera.ts';
import { fitText, hex, Image, luminance, mix, textWidth, type Rgb } from './image.ts';
import { list } from './look.ts';
import { gap, lanes, lowest, tellingFrames, type Lane } from './motion.ts';
import { buildScene, scenePoints } from './scene.ts';
import { boundsOrThrow, current, frameSheet, num, parseViews, partsOf, png, remember, VIEW_HELP } from './studio.ts';
import { backdrop, drawView, INK, mark, PAPER, sheet, type View } from './view.ts';

const GHOSTLY = hex('#2f80ff');
const MOST_LANES = 10;

export const filmstrip = defineTool({
	name: 'bb_filmstrip',
	title: 'Look at an animation',
	description:
		'Shows an animation as a row of poses from a camera that does not move, computed by Blockbench itself (easing, splines, Molang). The blue outline is the pose shown before. '
		+ 'The arcs picture draws the path of the far end of the busiest bones, one dot per tick: dots close together are slow, far apart fast. '
		+ 'The timing chart has one lane per moving bone: bar height = speed of that bone\'s own movement, diamonds = keys. '
		+ 'Look for: a wind-up before the action, one clearly fastest part, a settle at the end, bones that do not all start and stop together, feet that stay on the ground line.',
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
		size: z.number().int().min(96).max(480).optional().describe('Width of one pose. Default 260'),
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
		const directions = parseViews(names).map((request) => request.direction(bounds));
		const cell = input.size ?? 260;
		let points: Iterable<Vec3> = scenePoints(...scenes);
		if (input.focus) {
			const parts = partsOf(snapshot, input.focus);
			points = scenes.flatMap((scene) => scene.faces.filter((face) => parts.some(({ covers }) => covers(scene.parts[face.part]))).flatMap((face) => face.points));
		}
		const framed = [...points];
		const { cameras, heights } = frameSheet(directions, () => framed, cell, 1);
		const background = backdrop(scenes[0], input.show);
		const ink = luminance(background) < 0.5 ? PAPER : INK;

		const draw = (index: number, v: number, fade?: number) =>
			drawView(scenes[index], cameras[v], { show: input.show, width: cell, height: heights[v], background, guides: bounds, label: false, samples: 2, clashes: false, fade });
		const columns = columnsFor(picked.length, Math.max(1, Math.floor(1100 / cell)));
		const rows: Image[][] = [];
		const isKey = new Set(keys.map(nearest));
		for (let start = 0; start < picked.length; start += columns) {
			const chunk = picked.slice(start, start + columns);
			directions.forEach((_direction, v) => {
				rows.push(chunk.map((index, k) => {
					const view = draw(index, v);
					const before = picked[start + k - 1];
					if (before !== undefined) ghostOutline(view, draw(before, v));
					if (v === 0) view.image.text(6, 6, `t${num(times[index])}${isKey.has(index) ? ' \u25c6' : ''}`, ink);
					if (k === 0) view.image.text(6, view.image.height - 18, names[v].replace(/_/g, ' '), mix(ink, background, 0.35), 1);
					return view.image;
				}));
			});
		}

		const busy = [...all].sort((a, b) => b.travel - a.travel).slice(0, MOST_LANES);
		const shown = all.filter((lane) => busy.includes(lane));
		const color = new Map(shown.map((lane, i) => [lane.ref, mark(i)]));
		if (all.length && times.length > 1) {
			const width = columns * cell + 2 * (columns - 1);
			const arcs = arcsView(draw(0, 0, 0.55), cameras[0], shown.filter((lane) => busy.indexOf(lane) < 5), color, isKey, ink);
			// Under a narrow strip the chart needs a row of its own.
			const beside = width - cell - 2 >= 420;
			const chart = timing(shown, times, picked, color, beside ? width - cell - 2 : Math.max(width, 420), beside ? arcs.height : 0);
			rows.push(...(beside ? [[arcs, chart]] : [[arcs], [chart]]));
		}

		const low = lowest(snapshot, motion.frames);
		const [deep, high] = [Math.min(...low), Math.max(...low)];
		const text = [
			`${clip.ref}: ${num(clip.length)} ticks (${num(clip.length / 20)} s), ${clip.loop}. ${all.length ? `${all.length} of ${snapshot.bones.length} bones move by themselves.` : 'Nothing moves.'}`,
			`Poses at ticks ${picked.map((i) => `${num(times[i])}${isKey.has(i) ? '*' : ''}`).join(', ')} (* = has keys).`,
			...shown.map((lane) => `  ${lane.ref}: fastest ${num(lane.peak)} px/tick at ${num(lane.peakAt)}, ${num(lane.travel)} px in all, keys ${lane.keys.length ? list(lane.keys.map(num), 12) : 'none'}`),
		];
		if (all.length > shown.length) text.push(`  ${all.length - shown.length} calmer bones left out.`);
		text.push(high - deep < 0.05 ? `Lowest point stays at y ${num(deep)}.` : `Lowest point: y ${num(deep)} at tick ${num(times[low.indexOf(deep)])}, up to y ${num(high)} at tick ${num(times[low.indexOf(high)])}.`);
		if (loop && times.length > 2) text.push(`Last frame against first: ${num(gap(snapshot, motion.frames[0], motion.frames.at(-1)!))} px apart at most.`);
		remember(ctx, { snapshot }, 'filmstrip', [clip.ref, ...names]);
		return { text: text.join('\n'), images: [png(sheet(rows), `${clip.name}: ${names.join(' and ')}`)] };
	},
});

/** As many side by side as fit, but rather fewer than a half-empty last row. */
export function columnsFor(count: number, most: number): number {
	if (count <= most) return count;
	const left = (columns: number) => Math.ceil(count / columns) * columns - count;
	let best = most;
	for (let columns = most - 1; columns >= Math.max(2, Math.floor(most * 0.75)); columns--) if (left(columns) < left(best)) best = columns;
	return best;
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

function arcsView(view: View, camera: Camera, shown: Lane[], colors: Map<string, Rgb>, keys: Set<number>, ink: Rgb): Image {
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
	image.text(6, 6, 'arcs', ink);
	return image;
}

/** Speed per tick and bone. The same bars in every lane at the same time look mechanical, and here one sees it. */
function timing(shown: Lane[], times: number[], picked: number[], colors: Map<string, Rgb>, width: number, atLeast: number): Image {
	const top = 26, label = 132, end = 12;
	const tall = Math.max(24, Math.min(44, Math.floor((atLeast - top - 6) / shown.length)));
	const image = new Image(width, Math.max(atLeast, top + tall * shown.length + 6), PAPER);
	const soft = mix(PAPER, INK, 0.18), text = mix(PAPER, INK, 0.75);
	const [from, to] = [times[0], times.at(-1)!];
	const x = (t: number) => label + ((t - from) / (to - from)) * (width - label - end);
	const step = [1, 2, 5, 10, 20, 50, 100].find((s) => (x(from + s) - x(from)) >= 34) ?? 200;
	for (const i of picked) image.rect(x(times[i]) - 1, top - 4, 3, tall * shown.length + 6, soft);
	for (let t = Math.ceil(from / step) * step; t <= to; t += step) {
		image.rect(x(t), top - 6, 1, 6, text);
		const word = String(t);
		image.text(Math.min(x(t) - textWidth(word, 1) / 2, width - textWidth(word, 1) - 1), 6, word, text, 1);
	}
	image.text(6, 5, 'ticks', text, 1);
	shown.forEach((lane, row) => {
		const color = colors.get(lane.ref)!;
		const base = top + tall * (row + 1) - 8;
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
		image.text(6, base - 13, fitText(lane.name, label - 10, 1), color, 1);
		image.text(6, base - 4, `max ${num(lane.peak)} px/t`, text, 1);
	});
	return image;
}
