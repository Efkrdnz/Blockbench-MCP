import type { Attachment } from '../../core/api.ts';
import { encodePng, hex, Image, mix, type Rgb } from '../vision/image.ts';
import { direction, project } from '../vision/camera.ts';
import { scenePoints, type Scene } from '../vision/scene.ts';
import { backdrop, drawView } from '../vision/view.ts';
import type { Reading } from './state.ts';
import { toPicture } from './grid.ts';

const INK = hex('#20242b'), PAPER = hex('#eef0f3'), GRID = hex('#59616b'), LINE = hex('#868e99'), LIGHT = hex('#12d18e');
export const attach = (image: Image, label: string): Attachment => ({ mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label });

/** The picture with a ruler in its own pixels. What was taken for background is faded, lines of light carry their names. */
export function pictureSheet({ cut, by, streaks, note }: Reading): Image {
	const { source: { w, h, data }, solid, glow } = cut, scale = by > 1 || w < 200 ? Math.max(1, Math.floor(420 / Math.max(w, h))) : Math.min(1, 620 / Math.max(w, h));
	const rim = 26, out = new Image(Math.round(w * scale) + rim, Math.round(h * scale) + rim, PAPER);
	const covered = new Set(streaks.flatMap(({ pixels }) => pixels));
	for (let y = 0; y < out.height - rim; y++) for (let x = 0; x < out.width - rim; x++) {
		const at = Math.min(h - 1, Math.floor(y / scale)) * w + Math.min(w - 1, Math.floor(x / scale)), own: Rgb = [data[at * 4], data[at * 4 + 1], data[at * 4 + 2]];
		const ground: Rgb = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? [150, 156, 164] : [132, 139, 148];
		out.set(x + rim, y + rim, covered.has(at) ? mix(own, LIGHT, 0.75) : solid[at] ? own : mix(ground, own, glow[at] * 0.8));
	}
	const total = Math.max(w, h) * by, step = [4, 8, 16, 32, 50, 100, 200, 500].find((n) => (n * scale) / by >= 44) ?? 500;
	for (let n = 0; n <= total; n += step) {
		const at = Math.round((n / by) * scale) + rim;
		if (n <= w * by && at < out.width) (out.rect(at, rim - 5, 1, 5, INK), out.text(Math.min(at + 2, out.width - 18), 6, String(n), INK, 1));
		if (n <= h * by && at < out.height) (out.rect(rim - 5, at, 5, 1, INK), out.text(2, Math.min(at + 2, out.height - 9), String(n), INK, 1));
		for (let k = rim; k < Math.max(out.width, out.height); k += 6) {
			if (n <= w * by) out.set(at, k, INK, 0.35);
			if (n <= h * by) out.set(k, at, INK, 0.35);
		}
	}
	if (note.kind === 'picture') for (const { id, paths } of streaks) {
		const [x, y] = paths[0][Math.floor(paths[0].length / 2)];
		out.tag(x * scale + rim + 5, y * scale + rim - 4, id.replace('streak_', 's'), INK, LIGHT, 1);
	}
	return out;
}

/** The thing upright on model pixels, with the ruler that areas are given in. Long things are cut in two, so that their pixels stay large. */
export function gridSheet({ cut, frame, sampled, on, ink }: Reading): Image {
	const rim = 22, long = frame.h > frame.w * 1.8 && frame.h > 40, half = long ? Math.ceil(frame.h / 2 / 8) * 8 + 4 : frame.h;
	const pieces = long ? [[0, half], [half - 8, frame.h]] : [[0, frame.h]];
	const zoom = Math.max(6, Math.min(24, Math.floor(Math.min(680 / half, 1400 / (frame.w * 2 * pieces.length))))), wide = frame.w * zoom;
	const out = new Image((wide + rim + 4) * 2 * pieces.length, half * zoom + rim, PAPER);
	const { source: { w, h, data } } = cut;
	const panel = (left: number, [from, to]: number[], exact: boolean) => {
		const high = (to - from) * zoom;
		out.rect(left, rim, wide, high, GRID);
		for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) if (exact) {
			const [px, py] = toPicture(frame, [(x + 0.5) / zoom, from + (y + 0.5) / zoom]).map(Math.floor), at = py * w + px;
			if (px >= 0 && py >= 0 && px < w && py < h && cut.solid[at]) out.set(left + x, rim + y, [data[at * 4], data[at * 4 + 1], data[at * 4 + 2]]);
		}
		if (!exact) for (let k = from * frame.w; k < to * frame.w; k++) {
			if (!on[k]) continue;
			const list = sampled.inside[k], own = list.filter((i) => !ink[i]), use = own.length ? own : list;
			const mean = use.length ? ([0, 1, 2].map((c) => use.reduce((s, i) => s + data[i * 4 + c], 0) / use.length) as unknown as Rgb) : LINE;
			out.rect(left + (k % frame.w) * zoom, rim + (Math.floor(k / frame.w) - from) * zoom, zoom, zoom, mean);
		}
		for (let x = 0; x <= frame.w; x++) if (x % 4 === 0) {
			for (let y = 0; y < high; y++) if (x % 8 === 0 || y % 4 < 2) out.set(left + x * zoom, rim + y, PAPER, x % 8 ? 0.3 : 0.5);
			if (x % (zoom >= 7 ? 4 : 8) === 0 && x < frame.w) out.text(left + x * zoom - (x > 9 ? 5 : 2), 9, String(x), INK, 1);
		}
		for (let y = from; y <= to; y++) if (y % 4 === 0) {
			for (let x = 0; x < wide; x++) if (y % 8 === 0 || x % 4 < 2) out.set(left + x, rim + (y - from) * zoom, PAPER, y % 8 ? 0.3 : 0.5);
			out.text(left - (y > 99 ? 19 : 14), rim + (y - from) * zoom - 3, String(y), INK, 1);
		}
	};
	pieces.forEach((piece, i) => [true, false].forEach((exact, j) => panel(rim + (i * 2 + j) * (wide + rim + 4), piece, exact)));
	return out;
}

/** The model from its face, from both corners and from its edge, each as large as it fits. */
export function sides(scene: Scene): Image {
	const names: [string, number, number][] = [['front', 0, 0], ['corner', 40, 20], ['other corner', -40, 20], ['edge', 90, 0]], points = [...scenePoints(scene)];
	const height = 560, margin = 10;
	const flat = names.map(([name, yaw, pitch]) => {
		const from = direction(name, yaw, pitch), at = points.map((p) => project({ ...from, scale: 1, cx: 0, cy: 0 }, p)), xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
		return { from, x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
	});
	const wide = flat.reduce((sum, { x1, x2 }) => sum + x2 - x1, 0), high = Math.max(...flat.map(({ y1, y2 }) => y2 - y1));
	const scale = Math.max(2, Math.min(24, Math.floor(Math.min((height - 2 * margin) / high, (1200 - 8 * margin) / wide))));
	const background = backdrop(scene, 'textured'), tall = Math.ceil(high * scale) + 2 * margin;
	const cells = flat.map(({ from, x1, x2, y1, y2 }) => {
		const width = Math.max(52, Math.ceil((x2 - x1) * scale) + 2 * margin);
		return drawView(scene, { ...from, scale, cx: width / 2 - ((x1 + x2) / 2) * scale, cy: tall / 2 - ((y1 + y2) / 2) * scale }, { show: 'textured', width, height: tall, background, label: false, clashes: false }).image;
	});
	const out = new Image(cells.reduce((sum, cell) => sum + cell.width + 6, -6), tall + 14, background);
	let x = 0;
	cells.forEach((cell, i) => {
		out.blit(cell, x, 14);
		out.text(x + 4, 4, names[i][0], INK, 1);
		x += cell.width + 6;
	});
	return out;
}
