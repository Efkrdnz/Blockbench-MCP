import { diffSnapshots, isEmptyDiff, resolveRef, type Diff, type PixelChange, type Vec3 } from '@bbmcp/contract';
import { defineTool, z, type ToolContext, type ToolOutput } from '../../core/api.ts';
import { renderDiff } from '../../core/render.ts';
import { VIEWS, type Camera } from './camera.ts';
import { hex, Image, luminance, mix, textWidth, type Rgb } from './image.ts';
import { zoomFor } from './atlas.ts';
import { bareNotes } from './look.ts';
import { bitmaps, buildScene, scenePoints, unpainted, type Bitmap, type Scene } from './scene.ts';
import { boundsOrThrow, current, deskOf, frameSheet, num, parseViews, partsOf, png, recall, remember, VIEW_HELP, type Request, type Take } from './studio.ts';
import { backdrop, drawInvisible, drawView, INK, PAPER, sheet, type Show, type View } from './view.ts';

export const GONE = hex('#e5383b');
export const NEW = hex('#1fa34a');
export const RECOLOURED = hex('#f59f00');

export const compare = defineTool({
	name: 'bb_compare',
	title: 'Compare two revisions',
	description:
		'Shows the model before and after, side by side at the same scale, with a third picture that marks every difference: red = was there and is gone, green = new, amber = same place, other colour. '
		+ 'Use it to check that an edit did what you meant and nothing else, and to see what the user changed. Without arguments it compares the last state you looked at with now, from the two sides where the change shows most. '
		+ 'Painted textures are also shown enlarged. Any revision of this Blockbench session can be named, also from before an undo.',
	scope: 'project',
	effect: 'read',
	input: {
		from: z.number().int().min(0).optional().describe('Earlier revision. Default: the last one you were shown a picture of, otherwise the one before now'),
		to: z.number().int().min(0).optional().describe('Later revision. Default: now'),
		views: z.array(z.string()).min(1).max(4).optional().describe(`${VIEW_HELP}. Default: the two that show most of the change`),
		show: z.enum(['textured', 'unlit', 'clay', 'silhouette']).default('textured').describe('silhouette answers: did the outline change?'),
		focus: z.array(z.string()).min(1).optional().describe('Zoom in on these cubes or bones'),
		size: z.number().int().min(96).max(520).optional().describe('Width of one picture. Default 360'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const now = await current(ctx);
		const { rev } = now.snapshot;
		const later = input.to === undefined || input.to === rev ? now : await recall(ctx, input.to);
		const from = input.from ?? (await earlier(ctx, later.snapshot.rev));
		if (from === undefined) return { text: 'There is no earlier state to compare with: nothing has changed since the project was opened.' };
		const before = from === rev ? now : await recall(ctx, from);
		const diff = diffSnapshots(before.snapshot, later.snapshot);
		const title = `Rev ${from} compared with rev ${later.snapshot.rev}${later === now ? ' (now)' : ''}.`;
		if (isEmptyDiff(diff)) return { text: `${title} They are the same.` };

		const show: Show = input.show;
		const scenes = [before, later].map((take) => buildScene(take.snapshot, { meshes: take.meshes }));
		const bare = scenes.map(unpainted);
		const text = [title, ...(show === 'clay' || later !== now ? [] : bareNotes(ctx, scenes[1], bare[1]))];
		const images: Image[] = [];
		const looked: string[] = [];
		const shown = scenes.filter((scene) => scene.faces.length);
		if (shown.length) {
			const desk = input.views?.includes('user') ? await deskOf(ctx) : undefined;
			const cell = input.size ?? 360;
			const requests = parseViews(input.views ?? tellingViews(scenes, show), desk);
			let points: Vec3[] | undefined;
			if (input.focus) {
				const takes = [before, later];
				points = scenes.flatMap((scene, i) => {
					const parts = existing(takes[i], input.focus!);
					return scene.faces.filter((face) => parts.some(({ covers }) => covers(scene.parts[face.part]))).flatMap((face) => face.points);
				});
				if (!points.length) partsOf(later.snapshot, input.focus);
			}
			const rows = drawPairs(scenes, requests, show, cell, points?.length ? points : [...scenePoints(...scenes)], bare.map(({ parts }) => parts));
			const facts = rows.map(({ request, tally, scale }) => {
				looked.push(request.name);
				const area = (n: number) => num(n / (scale * scale));
				if (!tally.gone && !tally.fresh && !tally.recoloured) return `${request.name}: no visible difference`;
				const parts = [tally.gone && `${area(tally.gone)} gone`, tally.fresh && `${area(tally.fresh)} new`, tally.recoloured && `${area(tally.recoloured)} recoloured`].filter(Boolean);
				return `${request.name}: ${parts.join(', ')}`;
			});
			text.push(`Visible change in square model px. ${facts.join('; ')}.`);
			if (rows.every(({ tally }) => !tally.gone && !tally.fresh && !tally.recoloured)) text.push('Nothing changed on screen from these sides: the edit is hidden, or it concerns only structure, pivots or animation.');
			images.push(sheet(rows.map(({ cells }) => cells)));
		}
		const painted = paintedTextures(before, later, diff);
		if (painted.length) {
			images.push(...painted.slice(0, 2).map(({ image }) => image));
			text.push(...painted.slice(0, 2).map(({ note }) => note));
			if (painted.length > 2) text.push(`${painted.length - 2} more textures changed.`);
		}
		const lines = renderDiff(diff);
		text.push('Changes in the model:', ...lines.slice(0, 14).map((line) => `  ${line}`));
		if (lines.length > 14) text.push(`  and ${lines.length - 14} more`);
		if (diff.changed.some((change) => change.kind === 'animation') || [...diff.added, ...diff.removed].some((head) => head.kind === 'animation')) text.push('Animations differ: look at them with bb_filmstrip.');
		if (later === now) remember(ctx, now, 'compare', looked);
		return { text: text.join('\n'), images: images.map((image, i) => png(image, i || !shown.length ? 'texture: before, after, difference' : 'before, after, difference')) };
	},
});

/** Handles that exist in this revision; a part may be new or already gone. */
function existing(take: Take, refs: readonly string[]) {
	return refs.flatMap((ref) => {
		try {
			return partsOf(take.snapshot, [ref]);
		} catch {
			return [];
		}
	});
}

/** The newest state before `rev` that this AI has seen a picture of, or else the revision just before. */
async function earlier(ctx: ToolContext, rev: number): Promise<number | undefined> {
	const { revisions } = (await ctx.call<{ revisions: number[] }>('vision.recall', {})).value;
	const { uuid, epoch } = ctx.project();
	const candidates = revisions.filter((r) => r < rev);
	const seen = ctx.session.looks.filter((look) => look.project === uuid && look.epoch === epoch && candidates.includes(look.rev)).map((look) => look.rev);
	return seen.length ? Math.max(...seen) : candidates.at(-1);
}

interface Tally {
	gone: number;
	fresh: number;
	recoloured: number;
}
/** Marks what differs between two pictures taken by the same camera. */
export function difference(before: View, after: View, background: Rgb): { image: Image; tally: Tally } {
	const { width, height } = after.image;
	const image = new Image(width, height, background);
	const tally: Tally = { gone: 0, fresh: 0, recoloured: 0 };
	const seen = (view: View, x: number, y: number) => {
		const n = view.raster.samples;
		return view.raster.face[(y * n + (n >> 1)) * view.raster.width + x * n + (n >> 1)] >= 0;
	};
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [a, b] = [before.image.at(x, y), after.image.at(x, y)];
			const [was, is] = [seen(before, x, y), seen(after, x, y)];
			if (was && !is) {
				tally.gone++;
				image.set(x, y, mix(GONE, a, 0.15));
			} else if (is && !was) {
				tally.fresh++;
				image.set(x, y, mix(NEW, b, 0.15));
			} else if (is) {
				if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > 9) {
					tally.recoloured++;
					image.set(x, y, RECOLOURED);
				} else {
					const grey = luminance(b) * 255;
					image.set(x, y, mix([grey, grey, grey], background, 0.65));
				}
			}
		}
	}
	return { image, tally };
}

function drawPairs(scenes: Scene[], requests: Request[], show: Show, cell: number, points: Vec3[], invisible: Set<number>[]) {
	const bounds = boundsOrThrow(...scenes.filter((scene) => scene.faces.length));
	const directions = requests.map((request) => request.direction(bounds));
	const { cameras, heights } = frameSheet(directions, () => points, cell, 1);
	const background = backdrop(scenes[1].faces.length ? scenes[1] : scenes[0], show);
	return requests.map((request, i) => {
		const pictures = scenes.map((scene) => drawView(scene, cameras[i], { show, width: cell, height: heights[i], background, guides: show === 'silhouette' ? undefined : bounds, label: false }));
		const marked = difference(pictures[0], pictures[1], background);
		if (show !== 'clay') pictures.forEach((picture, k) => invisible[k].size && drawInvisible(picture, scenes[k], invisible[k]));
		const cells = [pictures[0].image, pictures[1].image, marked.image];
		const ink = luminance(background) < 0.5 ? PAPER : INK;
		['before', 'after', 'difference'].forEach((word, k) => cells[k].text(6, 6, word, ink));
		const name = request.name.replace(/_/g, ' ');
		cells[0].text(cell - textWidth(name) - 6, 6, name, ink);
		return { request, cells, tally: marked.tally, scale: cameras[i].eye ? 1 : cameras[i].scale };
	});
}

/** The two directions in which most of the change can be seen, found with thumbnails. */
function tellingViews(scenes: Scene[], show: Show): string[] {
	const names = ['front_left', 'front', 'left', 'back_right', 'top', 'right', 'back', 'front_right', 'back_left', 'bottom'];
	const small = 96;
	const { cameras, heights } = frameSheet(names.map((name) => parseViews([name])[0].direction(boundsOrThrow(...scenes.filter((s) => s.faces.length)))), () => scenePoints(...scenes), small, 1, true);
	const scores = names.map((name, i) => {
		const draw = (scene: Scene, camera: Camera) => drawView(scene, camera, { show, width: small, height: heights[i], background: [255, 255, 255], samples: 1, label: false, clashes: false });
		const { tally } = difference(draw(scenes[0], cameras[i]), draw(scenes[1], cameras[i]), [255, 255, 255]);
		return { name, slanted: VIEWS[name as keyof typeof VIEWS][0] % 90 !== 0, score: 2 * (tally.gone + tally.fresh) + tally.recoloured };
	});
	const best = [...scores].sort((a, b) => b.score - a.score);
	const first = best[0];
	// One straight and one slanted view say more than two of a kind.
	const second = best.find((s) => s.slanted !== first.slanted && s.score > first.score * 0.2) ?? best[1];
	return [first.name, second.name];
}

/** Changed parts of pictures, enlarged: before, after, difference. */
function paintedTextures(before: Take, later: Take, diff: Diff): { image: Image; note: string }[] {
	const [old, fresh] = [bitmaps(before.snapshot), bitmaps(later.snapshot)];
	return diff.changed.flatMap((change) => {
		if (change.kind !== 'texture') return [];
		const pixels = change.fields.pixels?.[1] as unknown as PixelChange | undefined;
		const a = old.get(resolveRef(before.snapshot.textures, change.uuid).ref), b = fresh.get(resolveRef(later.snapshot.textures, change.uuid).ref);
		if (!pixels || !a || !b || a.width !== b.width || a.data.length !== b.data.length) return [];
		const full = a.data.length / 4 / a.width;
		const [x, y, w, h] = pixels.rect;
		const left = Math.max(0, x - 2), top = Math.max(0, y - 2), right = Math.min(a.width, x + w + 2), bottom = Math.min(full, y + h + 2);
		const zoom = zoomFor(Math.max(right - left, bottom - top), 360, 24);
		const cells = [0, 1, 2].map(() => new Image((right - left) * zoom, (bottom - top) * zoom));
		const texel = (map: Bitmap, px: number, py: number): Rgb => {
			const i = (py * map.width + px) * 4;
			const paper: Rgb = (px + py) % 2 ? [218, 221, 226] : [201, 205, 211];
			return mix(paper, [map.data[i], map.data[i + 1], map.data[i + 2]], map.data[i + 3] / 255);
		};
		for (let cy = 0; cy < cells[0].height; cy++) {
			for (let cx = 0; cx < cells[0].width; cx++) {
				const px = Math.min(right - 1, left + Math.floor(cx / zoom)), py = Math.min(bottom - 1, top + Math.floor(cy / zoom));
				const [was, is] = [texel(a, px, py), texel(b, px, py)];
				const i = (py * a.width + px) * 4;
				const same = [0, 1, 2, 3].every((k) => a.data[i + k] === b.data[i + k]);
				const grey = luminance(is) * 255;
				const third = same ? mix([grey, grey, grey], PAPER, 0.65) : !b.data[i + 3] ? GONE : !a.data[i + 3] ? NEW : RECOLOURED;
				[was, is, third].forEach((color, k) => cells[k].set(cx, cy, color));
			}
		}
		return [{ image: sheet([cells]), note: `${change.ref}: ${pixels.count} px differ; shown x ${left} to ${right}, y ${top} to ${bottom}, 1 px = ${num(zoom)} picture px.` }];
	});
}
