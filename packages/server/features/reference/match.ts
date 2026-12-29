import type { Snapshot, Vec3 } from '@bbmcp/contract';
import { direction, project, type Camera } from '../vision/camera.ts';
import { hex, Image, luminance, mix, type Rgb } from '../vision/image.ts';
import { buildScene, scenePoints, type Mesh, type Part, type Scene } from '../vision/scene.ts';
import { parseViews } from '../vision/studio.ts';
import { drawView } from '../vision/view.ts';
import { layGrid, toPicture, type Frame } from './grid.ts';
import { groups, hexOf, toLab, toRgb, type Lab } from './picture.ts';
import { pieces, stairs } from './edges.ts';
import { holds } from './picture.ts';
import type { Raster } from './smooth.ts';
import type { Reading } from './state.ts';

export const MISSING = hex('#e5383b'), EXTRA = hex('#1c7ed6'), OTHER = hex('#f59f00');
const PAPER = hex('#cfd5dd');

export interface Match {
	image: Image;
	/** 0..1: shared area of both outlines, divided by the area of both together. */
	outline: number;
	/** 0..1: share of the common area whose colour is close. */
	colour: number;
	/** Places that differ, largest first, in grid pixels of the picture. */
	missing: (Spot & { part?: string })[];
	extra: (Spot & { part?: string })[];
	off: (Spot & { wanted: string; got: string })[];
	/** Stretches of the model's outline that go in stairs where the picture is smooth. */
	stairs: (Spot & { part: string })[];
	/** Pieces of the model that touch nothing, seen from this side. */
	loose: (Spot & { part: string })[];
	/** 0 to 100: the outline, less what stairs and loose pieces take from it. */
	shape: number;
	/** The outline was laid over it by its size, not by the place it was traced to. */
	fitted: boolean;
	/** The parts are built of turned boxes already. */
	smooth: boolean;
}
export interface Spot {
	x: number;
	y: number;
	size: number;
}

export interface Aligned {
	/** Model pixels on the picture. */
	grid: Frame;
	/** The camera that shows the model at `zoom` screen pixels per model pixel, over the grid. */
	camera: Camera;
	traced: boolean;
	zoom: number;
	margin: number;
	spill: number;
	width: number;
	height: number;
}
/** Where the model lies on the picture: at the place it was traced to, or else where the two shapes cover each other best. */
export function align(scene: Scene, { cut, note, frame }: Reading, view: string): Aligned {
	const points = [...scenePoints(scene)];
	const traced = view === 'front' && !!note.at;
	const facing = view === 'front' ? direction('front', 0, 0) : parseViews([view])[0].direction({ min: [0, 0, 0], max: [16, 16, 16] });
	const large = ({ w, h }: Frame) => Math.max(3, Math.min(26, Math.floor(470 / Math.max(h, w)))), margin = 14;
	let zoom = large(frame);
	let grid: Frame = frame, camera: Camera, spill = 0;
	if (traced) {
		const [x, y] = [note.at![0] + frame.w / 2, note.at![1] + frame.h];
		camera = { ...facing, scale: zoom, cx: margin + x * zoom, cy: margin + y * zoom };
	} else {
		const flat = points.map((p) => project({ ...facing, scale: 1, cx: 0, cy: 0 }, p)), xs = flat.map((p) => p[0]), ys = flat.map((p) => p[1]);
		const [x1, x2, y1, y2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
		// The size that fits height and width equally well; the middle of both boxes meets.
		const tall = layGrid(cut, note.angle, { height: Math.max(1, y2 - y1) }), wide = layGrid(cut, note.angle, { width: Math.max(1, x2 - x1) });
		grid = layGrid(cut, note.angle, { cell: Math.sqrt(tall.cell * wide.cell) });
		zoom = large(grid);
		spill = Math.max(0, Math.ceil((x2 - x1 - grid.w) / 2)) * zoom;
		camera = { ...facing, scale: zoom, cx: margin + spill + (grid.w / 2 - (x1 + x2) / 2) * zoom, cy: margin + (grid.h / 2 - (y1 + y2) / 2) * zoom };
	}
	if (!traced) {
		// By size alone one tip that is too long would shift everything.
		const better = closest(scene, facing, grid, camera, zoom, margin, spill, cut);
		if (better) {
			// The picture moves, the model stays: what sticks out of the new grid needs room.
			grid = better;
			spill = Math.max(spill, 0);
		}
	}
	return { grid, camera, traced, zoom, margin, spill, width: Math.round(grid.w * zoom + 2 * margin + 2 * spill), height: Math.round(grid.h * zoom + 2 * margin) };
}
/** The grid moved and scaled a little, until the thing in the picture and the model share as much as they can. */
function closest(scene: Scene, facing: ReturnType<typeof direction>, grid: Frame, camera: Camera, zoom: number, margin: number, spill: number, { source: { w, h }, solid }: Reading['cut']): Frame | null {
	const s = 2, pad = 8, wide = Math.ceil((grid.w + 2 * pad + (2 * spill) / zoom) * s), high = Math.ceil((grid.h + 2 * pad) * s), left = pad + spill / zoom;
	const seen = drawView(scene, { ...facing, scale: s, cx: ((camera.cx - margin - spill) / zoom + left) * s, cy: ((camera.cy - margin) / zoom + pad) * s } as Camera, { show: 'silhouette', width: wide, height: high, background: PAPER, label: false, clashes: false, samples: 1 }).raster.face;
	const model: [number, number][] = [];
	seen.forEach((face, k) => face >= 0 && model.push([((k % wide) + 0.5) / s - left, (Math.floor(k / wide) + 0.5) / s - pad]));
	const area = solid.reduce((sum, v) => sum + v, 0), centre: [number, number] = [grid.w / 2, grid.h / 2];
	const moved = ([by, dx, dy]: readonly number[]): Frame => { const cell = grid.cell * by, [px, py] = toPicture(grid, [centre[0] + dx, centre[1] + dy]), probe = { ...grid, cell, at: [0, 0] as [number, number] }, [ox, oy] = toPicture(probe, centre); return { ...grid, cell, at: [px - ox, py - oy] }; };
	const shared = (way: readonly number[]) => {
		const frame = moved(way);
		let both = 0;
		for (const p of model) { const [px, py] = toPicture(frame, p).map(Math.floor); if (px >= 0 && py >= 0 && px < w && py < h && solid[py * w + px]) both++; }
		return both / (model.length + (area / frame.cell ** 2) * s * s - both);
	};
	let best = [1, 0, 0], most = shared(best);
	const first = most, long = Math.max(grid.w, grid.h);
	for (let size = 0.06; size > 0.004; size /= 2) for (let again = 0; again < 4; again++) {
		const before = most;
		for (const [i, by] of [[0, size], [0, -size], [1, size * long], [1, -size * long], [2, size * long], [2, -size * long]] as const) {
			const way = best.map((v, k) => (k === i ? v + by : v)), value = shared(way);
			if (way[0] > 0.7 && way[0] < 1.4 && value > most + 1e-4) [best, most] = [way, value];
		}
		if (most === before) break;
	}
	return most > first + 0.004 ? moved(best) : null;
}
/** Picture position of a point of the model. */
export function onPicture({ grid, camera, zoom, margin, spill }: Aligned, point: Vec3): [number, number] {
	const [x, y] = project(camera, point);
	return toPicture(grid, [(x - margin - spill) / zoom, (y - margin) / zoom]);
}

/** Lays the model over the picture, seen from the same side at the same scale, and says where they part. */
export function match(snapshot: Snapshot, meshes: readonly Mesh[], reading: Reading, view: string, keep?: (part: Part) => boolean): Match {
	const { cut } = reading, scene = buildScene(snapshot, { meshes, ...(keep ? { keep } : {}) });
	const { grid, camera, traced, zoom, margin, spill, width, height } = align(scene, reading, view);
	const drawn = drawView(scene, camera, { show: 'unlit', width, height, background: PAPER, label: false, clashes: false, samples: 1 });

	const { source: { w: sw, h: sh, data }, solid } = cut;
	const picture = new Image(width, height, PAPER), marked = new Image(width, height, PAPER);
	const cells = { w: Math.ceil(width / zoom), h: Math.ceil(height / zoom) }, size = cells.w * cells.h;
	const sum = { both: 0, any: 0 }, gone = new Float32Array(size), more = new Float32Array(size), mean = { a: new Float64Array(size * 3), b: new Float64Array(size * 3), n: new Float64Array(size) };
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const [px, py] = toPicture(grid, [(x + 0.5 - margin - spill) / zoom, (y + 0.5 - margin) / zoom]).map(Math.floor), at = py * sw + px;
		const there = px >= 0 && py >= 0 && px < sw && py < sh && solid[at] === 1, here = drawn.raster.face[y * width + x] >= 0;
		const k = Math.floor(y / zoom) * cells.w + Math.floor(x / zoom), own = drawn.image.at(x, y);
		if (there) picture.set(x, y, [data[at * 4], data[at * 4 + 1], data[at * 4 + 2]]);
		if (there || here) sum.any++;
		if (there && here) {
			sum.both++;
			mean.n[k]++;
			toLab(data[at * 4], data[at * 4 + 1], data[at * 4 + 2]).forEach((v, i) => (mean.a[k * 3 + i] += v));
			toLab(...(own.map(Math.round) as [number, number, number])).forEach((v, i) => (mean.b[k * 3 + i] += v));
			const grey = luminance(own) * 255;
			marked.set(x, y, mix([grey, grey, grey], PAPER, 0.6));
		} else if (there) {
			gone[k]++;
			marked.set(x, y, MISSING);
		} else if (here) {
			more[k]++;
			marked.set(x, y, EXTRA);
		}
	}
	const area = zoom * zoom, colorAt = (map: Float64Array, k: number): Lab => [map[k * 3] / mean.n[k], map[k * 3 + 1] / mean.n[k], map[k * 3 + 2] / mean.n[k]];
	const wrong = new Uint8Array(size);
	let near = 0, counted = 0;
	for (let k = 0; k < size; k++) {
		if (mean.n[k] < area * 0.4) continue;
		const [a, b] = [colorAt(mean.a, k), colorAt(mean.b, k)], d = Math.hypot((a[0] - b[0]) * 0.7, (a[1] - b[1]) * 1.4, (a[2] - b[2]) * 1.4);
		counted++;
		if (d < 0.11) near++;
		else if (d > 0.17) {
			wrong[k] = 1;
			const [x, y] = [(k % cells.w) * zoom, Math.floor(k / cells.w) * zoom];
			marked.rect(x + 1, y + 1, zoom - 2, zoom - 2, OTHER);
		}
	}
	// How the outline is made, at the resolution of the screen.
	const like = { w: width, h: height, s: zoom, x0: -(margin + spill) / zoom, y0: -margin / zoom }, face = drawn.raster.face, shape: Raster = { ...like, v: Uint8Array.from(face, (f) => Number(f >= 0)) };
	const partAt = (x: number, y: number): string | undefined => {
		const [cx, cy] = [Math.round((x - like.x0) * zoom), Math.round((y - like.y0) * zoom)];
		for (let r = 0; r <= 3 * zoom; r++) for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i += Math.abs(j) === r ? 1 : Math.max(1, 2 * r)) {
			const [px, py] = [cx + i, cy + j], f = px >= 0 && py >= 0 && px < width && py < height ? face[py * width + px] : -1;
			if (f >= 0) return scene.parts[scene.faces[f].part].name;
		}
		return undefined;
	};
	const steps = reading.note.kind === 'sprite' ? [] : stairs(shape), drawnToo = steps.length ? stairs({ ...like, v: Uint8Array.from({ length: width * height }, (_, k) => { const [px, py] = toPicture(grid, [((k % width) + 0.5) / zoom + like.x0, (Math.floor(k / width) + 0.5) / zoom + like.y0]).map(Math.floor); return Number(px >= 0 && py >= 0 && px < sw && py < sh && solid[py * sw + px] === 1); }) }) : [];
	const named = <T extends { x: number; y: number }>(spot: T) => ({ ...spot, x: Math.round(spot.x), y: Math.round(spot.y), part: partAt(spot.x, spot.y) ?? '?' });
	const stepped = steps.filter(({ x, y }) => !drawnToo.some((other) => Math.hypot(other.x - x, other.y - y) < 4)).map(({ steps: size, ...at }) => named({ ...at, size })), loose = pieces(shape).map(named);
	const wantedAt = (x: number, y: number) => [...reading.note.parts].reverse().find(({ area: of }) => of !== undefined && of !== 'rest' && ((typeof of[0][0] === 'number' ? [of] : of) as [number, number][][]).some((polygon) => holds(polygon, x, y)))?.name;
	const place = (k: number): [number, number] => [(k % cells.w) + 0.5 - (margin + spill) / zoom, Math.floor(k / cells.w) + 0.5 - margin / zoom];
	const spots = (map: Float32Array): Spot[] => groups(cells.w, cells.h, (k) => map[k] > area * 0.3).map((list) => ({ ...middle(list.map(place)), size: Math.round(list.reduce((s, k) => s + map[k], 0) / area) })).filter(({ size: n }) => n >= 2).sort((a, b) => b.size - a.size).slice(0, 6);
	const off = groups(cells.w, cells.h, (k) => wrong[k] === 1).filter((list) => list.length >= 3).slice(0, 5).map((list) => {
		const avg = (map: Float64Array) => list.map((k) => colorAt(map, k)).reduce((s, c) => [s[0] + c[0] / list.length, s[1] + c[1] / list.length, s[2] + c[2] / list.length] as Lab, [0, 0, 0] as Lab);
		return { ...middle(list.map(place)), size: list.length, wanted: hexOf(toRgb(avg(mean.a))), got: hexOf(toRgb(avg(mean.b))) };
	});
	const image = new Image(width * 3 + 16, height + 16, PAPER);
	[picture, drawn.image, marked].forEach((part, i) => {
		image.blit(part, i * (width + 8), 16);
		image.text(i * (width + 8) + 4, 4, ['picture', 'model', 'difference'][i], hex('#20242b'), width < 110 ? 1 : 1);
	});
	return { image, outline: sum.both / Math.max(1, sum.any), colour: near / Math.max(1, counted), missing: spots(gone).map((spot) => ({ ...spot, part: (traced ? wantedAt(spot.x, spot.y) : undefined) ?? partAt(spot.x, spot.y) })), extra: spots(more).map((spot) => ({ ...spot, part: partAt(spot.x, spot.y) })), off, fitted: !traced, smooth: traced && reading.note.style === 'smooth',
		stairs: stepped, loose, shape: Math.max(0, Math.round((100 * sum.both) / Math.max(1, sum.any) - Math.min(40, stepped.reduce((total, { size: n }) => total + n, 0) * 1.2) - Math.min(15, loose.length * 3))) };
}
const middle = (list: [number, number][]) => ({ x: Math.round(list.reduce((s, p) => s + p[0], 0) / list.length), y: Math.round(list.reduce((s, p) => s + p[1], 0) / list.length) });
export function describe({ outline, colour, missing, extra, off, fitted, stairs: steps, loose, shape, smooth }: Match): string[] {
	const percent = (v: number) => `${Math.round(v * 100)}%`, list = (spots: (Spot & { part?: string })[]) => spots.map(({ x, y, size, part }) => `${part ? `${part} ` : ''}${x},${y} (${size} px)`).join(', ');
	const out = [`Shape ${shape} of 100. Outline ${percent(outline)} the same, colour close on ${percent(colour)} of the common area.${fitted ? ' The model was laid over the picture where the two fit best.' : ''} 85 to 95% of the outline is as good as it gets; from there on clean edges count more than another percent. Colour falls when you repaint in clearer shapes, and that is fine: trust your eye there.`];
	if (steps.length) out.push(`Stairs where the picture is smooth: ${steps.slice(0, 8).map(({ part, x, y, size }) => `${part} at ${x},${y} (${size} steps)`).join(', ')}${steps.length > 8 ? ` and ${steps.length - 8} more` : ''}. They are what makes it look made by a machine. ${smooth ? 'The trace is smooth already, so the same call gives the same again. Look at the place: an area that cuts through the thing there needs to be drawn wider, and what is still a step gets one long turned box from bb_build over it.' : 'bb_trace with style smooth lays turned boxes along such an edge; in a model built by hand put one long turned box there instead of the small ones.'}`);
	if (loose.length) out.push(`Loose, touching nothing from here: ${loose.slice(0, 6).map(({ part, x, y }) => `${part} at ${x},${y}`).join(', ')}${loose.length > 6 ? ` and ${loose.length - 6} more` : ''}. Join them to what they belong to or delete them.`);
	if (missing.length) out.push(`Red, in the picture but not in the model, at grid ${list(missing)}.`);
	if (extra.length) out.push(`Blue, only in the model, at ${list(extra)}.`);
	if (off.length) out.push(`Amber, another colour: ${off.map(({ x, y, size, wanted, got }) => `${x},${y} (${size} px) ${got} instead of ${wanted}`).join('; ')}.`);
	return out;
}
export type { Rgb };
