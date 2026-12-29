import type { Snapshot, Vec3 } from '@bbmcp/contract';
import { direction, project, type Camera } from '../vision/camera.ts';
import { hex, Image, luminance, mix, type Rgb } from '../vision/image.ts';
import { buildScene, scenePoints, type Mesh, type Part } from '../vision/scene.ts';
import { parseViews } from '../vision/studio.ts';
import { drawView } from '../vision/view.ts';
import { layGrid, toPicture, type Frame } from './grid.ts';
import { groups, hexOf, toLab, toRgb, type Lab } from './picture.ts';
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
	missing: Spot[];
	extra: Spot[];
	off: (Spot & { wanted: string; got: string })[];
	/** The outline was laid over it by its size, not by the place it was traced to. */
	fitted: boolean;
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
/** Where the model lies on the picture: at the place it was traced to, or else as large as the thing in the picture is. */
export function align(points: readonly Vec3[], { cut, note, frame }: Reading, view: string): Aligned {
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
	return { grid, camera, traced, zoom, margin, spill, width: Math.round(grid.w * zoom + 2 * margin + 2 * spill), height: Math.round(grid.h * zoom + 2 * margin) };
}
/** Picture position of a point of the model. */
export function onPicture({ grid, camera, zoom, margin, spill }: Aligned, point: Vec3): [number, number] {
	const [x, y] = project(camera, point);
	return toPicture(grid, [(x - margin - spill) / zoom, (y - margin) / zoom]);
}

/** Lays the model over the picture, seen from the same side at the same scale, and says where they part. */
export function match(snapshot: Snapshot, meshes: readonly Mesh[], reading: Reading, view: string, keep?: (part: Part) => boolean): Match {
	const { cut } = reading, scene = buildScene(snapshot, { meshes, ...(keep ? { keep } : {}) });
	const { grid, camera, traced, zoom, margin, spill, width, height } = align([...scenePoints(scene)], reading, view);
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
	const place = (k: number): [number, number] => [(k % cells.w) + 0.5 - (margin + spill) / zoom, Math.floor(k / cells.w) + 0.5 - margin / zoom];
	const spots = (map: Float32Array): Spot[] => groups(cells.w, cells.h, (k) => map[k] > area * 0.3).map((list) => ({ ...middle(list.map(place)), size: Math.round(list.reduce((s, k) => s + map[k], 0) / area) })).filter(({ size: n }) => n >= 2).slice(0, 6);
	const off = groups(cells.w, cells.h, (k) => wrong[k] === 1).filter((list) => list.length >= 3).slice(0, 5).map((list) => {
		const avg = (map: Float64Array) => list.map((k) => colorAt(map, k)).reduce((s, c) => [s[0] + c[0] / list.length, s[1] + c[1] / list.length, s[2] + c[2] / list.length] as Lab, [0, 0, 0] as Lab);
		return { ...middle(list.map(place)), size: list.length, wanted: hexOf(toRgb(avg(mean.a))), got: hexOf(toRgb(avg(mean.b))) };
	});
	const image = new Image(width * 3 + 16, height + 16, PAPER);
	[picture, drawn.image, marked].forEach((part, i) => {
		image.blit(part, i * (width + 8), 16);
		image.text(i * (width + 8) + 4, 4, ['picture', 'model', 'difference'][i], hex('#20242b'), width < 110 ? 1 : 1);
	});
	return { image, outline: sum.both / Math.max(1, sum.any), colour: near / Math.max(1, counted), missing: spots(gone), extra: spots(more), off, fitted: !traced };
}
const middle = (list: [number, number][]) => ({ x: Math.round(list.reduce((s, p) => s + p[0], 0) / list.length), y: Math.round(list.reduce((s, p) => s + p[1], 0) / list.length) });
export function describe({ outline, colour, missing, extra, off, fitted }: Match): string[] {
	const percent = (v: number) => `${Math.round(v * 100)}%`, list = (spots: Spot[]) => spots.map(({ x, y, size }) => `${x},${y} (${size} px)`).join(', ');
	const out = [`Outline ${percent(outline)} the same, colour close on ${percent(colour)} of the common area.${fitted ? ' The model was laid over the picture by its size.' : ''} Pixels cannot follow every curve: 80 to 90% of the outline is as good as it gets. Colour falls when you repaint in clearer shapes, and that is fine: trust your eye there.`];
	if (missing.length) out.push(`Red, in the picture but not in the model, at grid ${list(missing)}.`);
	if (extra.length) out.push(`Blue, only in the model, at ${list(extra)}.`);
	if (off.length) out.push(`Amber, another colour: ${off.map(({ x, y, size, wanted, got }) => `${x},${y} (${size} px) ${got} instead of ${wanted}`).join('; ')}.`);
	return out;
}
export type { Rgb };
