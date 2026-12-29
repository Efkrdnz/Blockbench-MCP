import type { Ref, Vec3 } from '@bbmcp/contract';
import { defineTool, z, type Attachment, type ToolContext, type ToolOutput } from '../../core/api.ts';
import type { Direction } from './camera.ts';
import { Image, mix, type Rgb } from './image.ts';
import { addGhosts, buildScene, GHOSTS, scenePoints, unpainted, type Face, type GhostId, type Scene } from './scene.ts';
import { boundsOrThrow, current, deskOf, frameSheet, fromEyes, measure, num, parseViews, partsOf, png, poseAt, remember, toldOf, userCamera, VIEW_HELP, type Request, type Take } from './studio.ts';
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
	game: ['front_left'],
};
export const COLUMNS = [1, 1, 2, 3, 2, 3, 3, 4, 4];
export const CELL = [0, 720, 520, 384, 480, 384, 384, 300, 300];
const LONGEST = 1568;
/** One picture on its own may be larger. Beyond 2000 px clients refuse it. */
const LARGEST = 1920;
/** Bytes of a picture. */
const HEAVIEST = 1_000_000;

export const look = defineTool({
	name: 'bb_look',
	title: 'Look at the model',
	description:
		'Shows the model from several sides in one picture, without touching the user\'s view. Call it after every change that affects the shape, texture or pose, and judge what you see. '
		+ 'show: textured (as in the game, lit from above, so sides are darker than their paint), unlit (true texture colours: judge colours with this one), clay (shape only, every cube edge drawn), silhouette (black shape: is it recognisable?), '
		+ 'uv (texture sheet with every face marked, plus the texel grid on the model), rig (bones and pivots), game (real size on a 1080p screen from 16 and 32 blocks away, next to a player; views turn it, the eye stays at player height). '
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
		size: z.number().int().min(64).max(LARGEST).optional().describe(`Width of one view in picture pixels. Default 300 to 720, depending on how many there are. The whole sheet stays within ${LONGEST} px, one view alone within ${LARGEST}`),
	},
	async run(input, ctx): Promise<ToolOutput> {
		let mode: Mode = input.show;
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
		const painted = scene.faces.filter(({ bitmap }) => bitmap && !bitmap.blank).length;
		if ((mode === 'textured' || mode === 'unlit') && !painted && scene.faces.some(({ bitmap }) => bitmap?.blank)) {
			mode = 'clay';
			text.push('Nothing is painted yet, so this is clay: the shape alone.');
		}
		// The uv sheet lists empty faces itself.
		if (mode !== 'clay' && mode !== 'rig' && mode !== 'uv') text.push(...bareNotes(ctx, scene, bare));
		// Judging a cape needs the body behind it, also while that has no paint.
		if (mode === 'textured' || mode === 'unlit') {
			for (const face of scene.faces) if (bare.parts.has(face.part)) face.bitmap = null;
			bare.parts.clear();
		}
		const partial = !!(only || input.focus || pose);
		const seen = (view: string) => (partial ? `${view} (partial)` : view);

		if (mode === 'game') {
			const turned = names.flatMap((name) => ('user' === name || 'player' === name ? [] : parseViews([name]))).map((request) => ({ name: request.name, d: request.direction(bounds) })).filter(({ d }) => Math.abs(d.forward[1]) < 0.99);
			const shown = turned.length ? turned.slice(0, 4) : parseViews(DEFAULT_VIEWS.game).map((request) => ({ name: request.name, d: request.direction(bounds) }));
			const missing = names.filter((name) => !shown.some((view) => view.name === name));
			const unused = (['highlight', 'focus', 'scale_with', 'size'] as const).filter((key) => input[key] !== undefined);
			remember(ctx, take, 'sheet', [seen('game')]);
			const image = drawGame(scene, shown.map(({ name, d }) => ({ name, yaw: (Math.atan2(d.forward[0], d.forward[2]) * 180) / Math.PI })));
			text.push(`${shown.length > 1 ? `One row each: ${shown.map(({ name }) => name).join(', ')}. ` : ''}Left: 16 blocks away, right: 32 blocks away, at true size on a 1080p screen; by day and at night. Below: the 16-block picture enlarged. The figure is a player.`);
			if (missing.length) text.push(`Not shown: ${missing.join(', ')}. show "game" looks from the height of a player's eyes, from up to 4 sides.`);
			if (unused.length) text.push(`${unused.join(', ')} ${unused.length > 1 ? 'do' : 'does'} nothing with show "game": it always shows the whole model at its real size.`);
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

		const show: Show = mode === 'uv' ? 'checker' : mode === 'rig' ? 'clay' : mode;
		const cubeColor = new Map(snapshot.cubes.map((cube, i) => [cube.ref, mark(i)]));
		const options = {
			show, whole: input.size === undefined, ghosts: input.scale_with, points: [...scenePoints(target)], highlight, invisible: bare.parts,
			fade: mode === 'rig' ? 0.45 : undefined,
			colors: mode === 'uv' ? (face: Face) => cubeColor.get(scene.parts[face.part].ref) ?? INK : undefined,
		};
		const wanted = input.size ?? CELL[requests.length];
		let { cell, columns } = input.size ? sizeSheet(scene, requests, options, wanted) : { cell: Math.min(wanted, Math.floor((LONGEST + 2) / COLUMNS[requests.length]) - 2), columns: COLUMNS[requests.length] };
		let drawn: View[], main: Attachment;
		for (;;) {
			drawn = drawSheet(scene, requests, { ...options, cell, columns });
			const rows: Image[][] = [];
			for (let i = 0; i < drawn.length; i += columns) rows.push(drawn.slice(i, i + columns).map(({ image }) => image));
			if (mode === 'rig') text.push(drawRig(snapshot, scene, drawn));
			main = png(sheet(rows), requests.map(({ name }) => name).join(', '));
			if (mode === 'rig' || main.data.length <= HEAVIEST || cell < 600) break;
			cell = Math.floor(cell * 0.85);
		}
		if (cell !== wanted) text.push(`Views were drawn ${cell} px wide instead of ${wanted}, so that the picture is not too large to be passed on.${requests.length > 1 ? ' Ask for fewer views to see each one larger.' : ''}`);

		const scales = new Set(drawn.filter(({ camera }) => !camera.eye).map(({ camera }) => num(camera.scale)));
		if (scales.size) text.push(`1 model px = ${[...scales].join(' or ')} picture px.`);
		const clashes = new Map<string, number>();
		for (const view of drawn) for (const [pair, count] of view.clashes) clashes.set(pair, Math.max(clashes.get(pair) ?? 0, count));
		const fights = [...clashes].filter(([, count]) => count > 3).map(([pair]) => pair);
		if (fights.length) text.push(`Faces in the same place (magenta, flickers in the game): ${list(fights, 6, '; ')}.`);

		// Once per session is enough.
		const told = toldOf(ctx);
		if (mode === 'textured' && !told.light) {
			told.light = true;
			text.push('Light as in the game: top 100%, front and back 80%, left and right 60%, underside 50% of the painted brightness. show "unlit" has the true colours.');
		}
		const images = [main];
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
	/** Texture pixels at a whole-number size. Off when somebody asks for a size of their own. */
	whole?: boolean;
	ghosts?: readonly GhostId[];
	points: Iterable<Vec3>;
	highlight?: Map<number, number>;
	invisible?: Set<number>;
	fade?: number;
	colors?: (face: Face) => Rgb;
}
function planSheet(scene: Scene, requests: Request[], options: SheetOptions) {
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
	const { cameras, heights } = frameSheet(directions, (i) => [...points, ...(scenes[i] === scene ? [] : scenes[i].faces.slice(scene.faces.length).flatMap((face) => face.points))], options.cell, options.columns, false, options.whole);
	const own = directions.map((d, i) => requests[i].fixed && userCamera(d, requests[i].fixed!, options.cell));
	return { bounds, scenes, cameras: cameras.map((camera, i) => own[i]?.camera ?? camera), heights: heights.map((height, i) => own[i]?.height ?? height) };
}
/** Columns and width with which the views come closest to the size somebody asked for. */
function sizeSheet(scene: Scene, requests: Request[], options: Omit<SheetOptions, 'cell' | 'columns'>, size: number): { cell: number; columns: number } {
	const limit = requests.length === 1 ? LARGEST : LONGEST;
	return requests.map((_request, i) => {
		const columns = requests.length - i, cell = Math.min(size, Math.floor((limit + 2) / columns) - 2);
		const { heights } = planSheet(scene, requests, { ...options, cell, columns });
		let tall = -2;
		for (let row = 0; row < heights.length; row += columns) tall += Math.max(...heights.slice(row, row + columns)) + 2;
		return { columns, cell: tall > limit ? Math.floor((cell * limit) / tall) - 2 : cell };
	}).reduce((best, plan) => (plan.cell > best.cell ? plan : best));
}
export function drawSheet(scene: Scene, requests: Request[], options: SheetOptions): View[] {
	const { bounds, scenes, cameras, heights } = planSheet(scene, requests, options);
	const background = backdrop(scene, options.show);
	return cameras.map((camera, i) => drawView(scenes[i], camera, {
		show: options.show, width: options.cell, height: heights[i], background, guides: options.show === 'silhouette' ? undefined : bounds,
		highlight: options.highlight, invisible: options.invisible, fade: options.fade, colors: options.colors, label: options.cell >= 160,
	}));
}

const DAY = { sky: [150, 190, 235] as Rgb, ground: [118, 150, 84] as Rgb };
/** 70 degrees field of view on a screen 1080 pixels high, the game's defaults. */
const GAME_LENS = 540 / Math.tan((35 * Math.PI) / 180);

function drawGame(scene: Scene, views: { name: string; yaw: number }[]): Image {
	const bounds = boundsOrThrow(scene);
	const shots = views.map(({ yaw }) => [256, 512].map((distance) => {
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
	}));
	const total = shots.reduce((sum, [near]) => sum + near.day.width + 2, 0);
	const factor = Math.max(1, Math.min(4, Math.floor((views.length > 1 ? LONGEST : 1000) / total)));
	const large = shots.map(([near], i) => {
		const image = near.day.enlarge(factor);
		if (views.length > 1) image.text(6, 6, views[i].name.replace(/_/g, ' '), INK);
		return image;
	});
	return sheet([...shots.map(([near, far]) => [near.day, near.night, far.day, far.night]), large]);
}

/** Parts and faces without paint, each one once until somebody paints it: many are left empty on purpose. */
export function bareNotes(ctx: ToolContext, scene: Scene, { parts, faces }: ReturnType<typeof unpainted>): string[] {
	const { bare } = toldOf(ctx), { uuid } = ctx.project();
	const told = bare.get(uuid) ?? new Set<string>();
	bare.set(uuid, told);
	const nameOf = (face: Face) => `${scene.parts[face.part].ref} ${face.side ?? 'surface'}`;
	const news = (names: string[], all: string[]) => {
		const now = new Set(names), fresh = [...now].filter((name) => !told.has(name));
		for (const name of all) if (now.has(name)) told.add(name);
		else told.delete(name);
		return fresh;
	};
	const blank = new Set(scene.faces.flatMap(({ bitmap }) => (bitmap?.blank ? bitmap.ref : [])));
	const onBlank = new Set(scene.faces.filter(({ bitmap }) => bitmap?.blank).map(({ part }) => part));
	const out: string[] = [];
	const empty = news([...blank], scene.faces.flatMap(({ bitmap }) => bitmap?.ref ?? []));
	if (empty.length) out.push(`Still empty: ${list(empty)}. show "clay" and "silhouette" have the shape.`);
	const invisible = news([...parts].filter((part) => !onBlank.has(part)).map((part) => scene.parts[part].ref), scene.parts.map(({ ref }) => ref));
	if (invisible.length) out.push(`Nothing is painted where their faces point: ${list(invisible)}. Drawn as clay here, INVISIBLE in the game.`);
	const open = new Map<string, string[]>();
	for (const name of news(faces.filter(({ bitmap }) => !bitmap?.blank).map(nameOf), scene.faces.map(nameOf))) {
		const [ref, side] = name.split(' ');
		open.set(ref, [...(open.get(ref) ?? []), side]);
	}
	if (open.size) out.push(`New see-through faces, fine if meant: ${list([...open].map(([ref, sides]) => `${ref} ${sides.join('+')}`), 6)}.`);
	return out;
}

export function list(items: readonly (Ref | string)[], max = 8, separator = ', '): string {
	return items.length > max ? `${items.slice(0, max).join(separator)} and ${items.length - max} more` : items.join(separator);
}
