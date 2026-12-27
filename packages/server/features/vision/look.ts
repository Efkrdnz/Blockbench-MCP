import type { Ref, Vec3 } from '@bbmcp/contract';
import { defineTool, z, type ToolOutput } from '../../core/api.ts';
import type { Direction } from './camera.ts';
import { Image, mix, type Rgb } from './image.ts';
import { addGhosts, buildScene, GHOSTS, scenePoints, unpainted, type Face, type GhostId, type Scene } from './scene.ts';
import { boundsOrThrow, current, deskOf, frameSheet, fromEyes, measure, num, parseViews, partsOf, png, poseAt, remember, userCamera, VIEW_HELP, type Request, type Take } from './studio.ts';
import { drawRig } from './rig.ts';
import { drawAtlas } from './atlas.ts';
import { backdrop, drawView, INK, mark, sheet, type Show, type View } from './view.ts';

const MODES = ['textured', 'unlit', 'clay', 'silhouette', 'uv', 'rig', 'game'] as const;
type Mode = (typeof MODES)[number];

const DEFAULT_VIEWS: Record<Mode, string[]> = {
	textured: ['front_left', 'front', 'left', 'back_right'],
	unlit: ['front_left', 'front', 'left', 'back_right'],
	clay: ['front_left', 'front', 'left', 'back_right'],
	silhouette: ['front', 'left', 'front_left', 'top'],
	uv: ['front_left', 'back_right'],
	rig: ['left', 'front'],
	game: ['35'],
};
export const COLUMNS = [1, 1, 2, 3, 2, 3, 3, 4, 4];
export const CELL = [0, 720, 520, 384, 480, 384, 384, 300, 300];
const LONGEST = 1568;

export const look = defineTool({
	name: 'bb_look',
	title: 'Look at the model',
	description:
		'Shows the model from several sides in one picture, without touching the user\'s view. Call it after every change that affects the shape, texture or pose, and judge what you see. '
		+ 'show: textured (as in the game, light from above), unlit (true texture colours), clay (shape only, every cube edge drawn), silhouette (black shape: is it recognisable?), '
		+ 'uv (texture sheet with every face marked, plus the texel grid on the model), rig (bones and pivots), game (real size on a 1080p screen from 16 and 32 blocks away, next to a player). '
		+ 'All views of a sheet share one scale. Magenta stripes are two faces in the same place, which flicker in the game. Floor lines are 16 px (1 block) apart.',
	scope: 'project',
	effect: 'read',
	input: {
		views: z.array(z.string()).min(1).max(8).optional().describe(`${VIEW_HELP}. Default: a sheet of four sides`),
		show: z.enum(MODES).default('textured').describe('What to draw, see above'),
		highlight: z.array(z.string()).min(1).max(12).optional().describe('Handles of cubes or bones to outline and number; the rest fades, hidden edges are dotted. "selection" = what the user selected'),
		focus: z.array(z.string()).min(1).optional().describe('Zoom in on these cubes or bones'),
		only: z.array(z.string()).min(1).optional().describe('Leave out everything except these cubes or bones, to see what is covered'),
		scale_with: z.array(z.enum(GHOSTS)).min(1).max(3).optional().describe('Put grey figures of true size beside the model'),
		animation: z.string().optional().describe('Show the pose of this animation instead of the rest pose'),
		tick: z.number().min(0).optional().describe('Which moment of the animation, 20 ticks = 1 s. Default 0'),
		yaw: z.number().optional().describe('For one free view: 0 looks at the front, 90 at the model\'s own left side'),
		pitch: z.number().min(-90).max(90).optional().describe('For one free view: 90 looks straight down'),
		size: z.number().int().min(64).max(1024).optional().describe('Width of one view in picture pixels. Default 300 to 720, depending on how many there are'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const mode: Mode = input.show;
		const names = input.views ?? (input.yaw !== undefined || input.pitch !== undefined ? [`${num(input.yaw ?? 35)}/${num(input.pitch ?? 25)}`] : DEFAULT_VIEWS[mode]);
		const lists = [input.highlight, input.focus, input.only].flatMap((list) => list ?? []);
		const desk = names.includes('user') || lists.includes('selection') ? await deskOf(ctx) : undefined;

		let take: Take;
		let frame;
		const text: string[] = [];
		// The user's own view shows the pose on their screen.
		const pose = input.animation ? { animation: input.animation, tick: input.tick ?? 0 } : names.every((name) => name === 'user') ? desk?.pose : undefined;
		if (pose) {
			const posed = await poseAt(ctx, pose.animation, pose.tick);
			({ take, frame } = posed);
			text.push(`Pose: ${posed.ref} at tick ${num(posed.frame.t)}.`);
		} else take = await current(ctx);
		const { snapshot, meshes } = take;

		const only = input.only && partsOf(snapshot, input.only, desk);
		const scene = buildScene(snapshot, { frame, meshes, ...(only ? { keep: (part) => only.some(({ covers }) => covers(part)) } : {}) });
		const bounds = boundsOrThrow(scene);
		text.unshift(`Model ${measure(bounds)}, from y ${num(bounds.min[1])} to ${num(bounds.max[1])}.`);
		if (scene.hidden.length) text.push(`Not drawn, hidden by the user: ${list(scene.hidden)}.`);
		const bare = unpainted(scene);
		if (mode !== 'clay' && mode !== 'rig') text.push(...bareNotes(scene, bare));
		const partial = !!(only || input.focus || pose);
		const seen = (view: string) => (partial ? `${view} (partial)` : view);

		if (mode === 'game') {
			remember(ctx, take, 'sheet', [seen('game')]);
			const image = drawGame(scene, input.yaw ?? 35);
			text.push('Left: 16 blocks away, right: 32 blocks away, at true size on a 1080p screen; by day and at night. Below: the 16-block picture enlarged 4x. The figure is a player.');
			return { text: text.join('\n'), images: [png(image, 'game')] };
		}

		const requests = parseViews(names, desk);
		const focus = input.focus && partsOf(snapshot, input.focus, desk);
		const target = focus ? { ...scene, faces: scene.faces.filter((face) => focus.some(({ covers }) => covers(scene.parts[face.part]))) } : scene;
		if (focus) boundsOrThrow(target);

		const highlight = new Map<number, number>();
		if (input.highlight) {
			const groups = partsOf(snapshot, input.highlight, desk);
			groups.forEach(({ covers }, g) => scene.parts.forEach((part, i) => covers(part) && highlight.set(i, g)));
			text.push(`Outlined: ${groups.map(({ ref }, g) => `${g + 1} = ${ref}${[...highlight.values()].includes(g) ? '' : ' (nothing visible)'}`).join(', ')}.`);
		}

		const wanted = input.size ?? CELL[requests.length];
		const columns = COLUMNS[requests.length];
		const cell = Math.min(wanted, Math.floor((LONGEST - 2 * (columns - 1)) / columns));
		const show: Show = mode === 'uv' ? 'checker' : mode === 'rig' ? 'clay' : mode;
		const cubeColor = new Map(snapshot.cubes.map((cube, i) => [cube.ref, mark(i)]));
		const drawn = drawSheet(scene, requests, {
			show, cell, columns, square: input.size !== undefined, ghosts: input.scale_with, points: scenePoints(target), highlight, invisible: bare.parts,
			fade: mode === 'rig' ? 0.45 : undefined,
			colors: mode === 'uv' ? (face: Face) => cubeColor.get(scene.parts[face.part].ref) ?? INK : undefined,
		});
		if (cell !== wanted) text.push(`Views were drawn ${cell} px wide so that the sheet fits.`);

		const scales = new Set(drawn.filter(({ camera }) => !camera.eye).map(({ camera }) => num(camera.scale)));
		if (scales.size) text.push(`1 model px = ${[...scales].join(' or ')} picture px.`);
		const clashes = new Map<string, number>();
		for (const view of drawn) for (const [pair, count] of view.clashes) clashes.set(pair, Math.max(clashes.get(pair) ?? 0, count));
		const fights = [...clashes].filter(([, count]) => count > 3).map(([pair]) => pair);
		if (fights.length) text.push(`Faces in the same place (magenta, flickers in the game): ${list(fights, 6, '; ')}.`);

		const rows: Image[][] = [];
		for (let i = 0; i < drawn.length; i += columns) rows.push(drawn.slice(i, i + columns).map(({ image }) => image));
		if (mode === 'rig') text.push(drawRig(snapshot, scene, drawn));
		const images = [png(sheet(rows), requests.map(({ name }) => name).join(', '))];
		if (mode === 'uv') {
			const atlas = drawAtlas(snapshot, scene, highlight, cubeColor);
			images.unshift(...atlas.images);
			text.push(...atlas.text);
		}
		remember(ctx, take, mode === 'silhouette' ? 'silhouette' : 'sheet', requests.map(({ name }) => seen(name)));
		return { text: text.join('\n'), images, ...(mode === 'silhouette' && !partial ? { next: 'Say what a stranger would take each shape for. If you are not sure, change the big forms before adding anything.' } : {}) };
	},
});

export interface SheetOptions {
	show: Show;
	cell: number;
	columns: number;
	square?: boolean;
	ghosts?: readonly GhostId[];
	points: Iterable<Vec3>;
	highlight?: Map<number, number>;
	invisible?: Set<number>;
	fade?: number;
	colors?: (face: Face) => Rgb;
}
export function drawSheet(scene: Scene, requests: Request[], options: SheetOptions): View[] {
	const bounds = boundsOrThrow(scene);
	const points = [...options.points];
	const directions = requests.map((request) => request.direction(bounds));
	// Figures stand beside the model as seen from each view, so every view has its own copy.
	const scenes = directions.map((d) => {
		if (!options.ghosts?.length) return scene;
		const copy: Scene = { ...scene, parts: [...scene.parts], faces: [...scene.faces] };
		addGhosts(copy, options.ghosts, d.right, bounds);
		return copy;
	});
	const { cameras, heights } = frameSheet(directions, (i) => [...points, ...(scenes[i] === scene ? [] : scenes[i].faces.slice(scene.faces.length).flatMap((face) => face.points))], options.cell, options.columns, options.square);
	const background = backdrop(scene, options.show);
	return directions.map((d, i) => {
		const own = requests[i].fixed && userCamera(d, requests[i].fixed!, options.cell);
		return drawView(scenes[i], own ? own.camera : cameras[i], {
			show: options.show, width: options.cell, height: own ? own.height : heights[i], background, guides: options.show === 'silhouette' ? undefined : bounds,
			highlight: options.highlight, invisible: options.invisible, fade: options.fade, colors: options.colors, label: options.cell >= 160,
		});
	});
}

const DAY = { sky: [150, 190, 235] as Rgb, ground: [118, 150, 84] as Rgb };
/** 70 degrees field of view on a screen 1080 pixels high, the game's defaults. */
const GAME_LENS = 540 / Math.tan((35 * Math.PI) / 180);

function drawGame(scene: Scene, yaw: number): Image {
	const bounds = boundsOrThrow(scene);
	const shots = [256, 512].map((distance) => {
		const direction: Direction = fromEyes('game', bounds, distance, yaw);
		const copy: Scene = { ...scene, parts: [...scene.parts], faces: [...scene.faces] };
		addGhosts(copy, ['player'], direction.right, bounds);
		const flat = [...scenePoints(copy)].map((p) => {
			const d = p.map((v, i) => v - direction.eye![i]) as Vec3;
			const along = (axis: Vec3) => axis.reduce((sum, v, i) => sum + v * d[i], 0);
			return [(along(direction.right) * GAME_LENS) / along(direction.forward), (-along(direction.up) * GAME_LENS) / along(direction.forward)];
		});
		const [x1, x2, y1, y2] = [Math.min(...flat.map((p) => p[0])), Math.max(...flat.map((p) => p[0])), Math.min(...flat.map((p) => p[1])), Math.max(...flat.map((p) => p[1]))];
		const pad = 12;
		const width = Math.min(900, Math.ceil(x2 - x1) + 2 * pad), height = Math.min(900, Math.ceil(y2 - y1) + 2 * pad);
		const camera = { ...direction, scale: GAME_LENS, cx: Math.round(pad - x1), cy: Math.round(pad - y1) };
		const view = drawView(copy, camera, { show: 'textured', width, height, background: [1, 2, 3], samples: 1, label: false, clashes: false });
		// Horizon where the player's eyes are level.
		const horizon = camera.cy - (direction.up[1] === 0 ? 0 : (-direction.forward[1] / direction.up[1]) * GAME_LENS);
		const day = new Image(width, height), night = new Image(width, height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const empty = view.raster.face[y * width + x] < 0;
				const color = empty ? (y < horizon ? DAY.sky : DAY.ground) : view.image.at(x, y);
				day.set(x, y, color);
				night.set(x, y, mix([10, 12, 24], color, 0.3));
			}
		}
		return { day, night };
	});
	const factor = Math.max(1, Math.min(4, Math.floor(1000 / shots[0].day.width)));
	return sheet([[shots[0].day, shots[0].night, shots[1].day, shots[1].night], [shots[0].day.enlarge(factor)]]);
}

export function bareNotes(scene: Scene, { parts, faces }: ReturnType<typeof unpainted>): string[] {
	const out: string[] = [];
	if (parts.size) out.push(`INVISIBLE, nothing is painted where their faces point: ${list([...parts].map((part) => scene.parts[part].ref))} (dotted magenta).`);
	if (faces.length) out.push(`See-through faces, nothing painted on them: ${list(faces.map((face) => `${scene.parts[face.part].ref}${face.side ? ` ${face.side}` : ''}`))}.`);
	return out;
}

export function list(items: readonly (Ref | string)[], max = 8, separator = ', '): string {
	return items.length > max ? `${items.slice(0, max).join(separator)} and ${items.length - max} more` : items.join(separator);
}
