import type { Vec2, Vec3 } from '@bbmcp/contract';
import { NEAR, project, type Camera, type Projected } from './camera.ts';
import type { Image } from './image.ts';
import { dot, type Face, type Scene } from './scene.ts';

/** RGBA, 0..255. */
export type Paint = (face: Face, u: number, v: number, out: Float64Array) => void;

export interface RasterOptions {
	paint: Paint;
	/** What is behind the model, at the size of the picture. */
	background: Image;
	/** Samples per picture pixel and axis. */
	samples: number;
	/** Two faces in the same plane fight in the game. `always`: report it; `different`: only when they do not look the same. */
	clashes?: 'always' | 'different' | 'off';
}
export interface Raster {
	/** Samples, not picture pixels. */
	width: number;
	height: number;
	samples: number;
	color: Uint8Array;
	/** Index into scene.faces of what is seen, or -1. */
	face: Int32Array;
	depth: Float32Array;
	/** Index into scene.faces of a second face at the same place, or -1. */
	clash: Int32Array;
}

const BACK_BIAS = 0.004;
const SAME_PLANE = 0.01;
/** Closer than this is the same place: the face drawn first stays, or rounding would sprinkle both over the surface. */
const TIE = 0.001;

interface Vertex {
	at: Projected;
	uv: Vec2;
}

/**
 * Draws a scene the way the game does: nearest texture pixel, no smoothing. Runs on the processor, so the result does not
 * depend on a graphics card, a window, or on what the user is looking at.
 */
export function rasterise(scene: Scene, camera: Camera, width: number, height: number, options: RasterOptions): Raster {
	const n = options.samples;
	const w = width * n, h = height * n;
	const out: Raster = { width: w, height: h, samples: n, color: new Uint8Array(w * h * 3), face: new Int32Array(w * h).fill(-1), depth: new Float32Array(w * h).fill(Infinity), clash: new Int32Array(w * h).fill(-1) };
	const behind = options.background.data;
	for (let y = 0, i = 0; y < h; y++) {
		const row = Math.floor(y / n) * width;
		for (let x = 0; x < w; x++, i += 3) {
			const from = (row + Math.floor(x / n)) * 3;
			out.color[i] = behind[from];
			out.color[i + 1] = behind[from + 1];
			out.color[i + 2] = behind[from + 2];
		}
	}
	const fine: Camera = { ...camera, scale: camera.scale * n, cx: camera.cx * n, cy: camera.cy * n };
	const see = (point: Vec3): Vec3 => (camera.eye ? [point[0] - camera.eye[0], point[1] - camera.eye[1], point[2] - camera.eye[2]] : point);

	const later: { index: number; distance: number }[] = [];
	const triangles = (index: number, soft: boolean) => {
		const face = scene.faces[index];
		const front = camera.eye ? dot(face.normal, see(face.points[0])) < 0 : dot(face.normal, camera.forward) < 0;
		if (!front && !scene.doubleSided) return;
		const corners = clipNear(face, fine);
		for (let k = 2; k < corners.length; k++) triangle(out, scene, index, front, soft, [corners[0], corners[k - 1], corners[k]], !!camera.eye, options);
	};
	scene.faces.forEach((face, index) => {
		triangles(index, false);
		if (face.bitmap && (face.bitmap.soft || face.bitmap.mode === 'additive')) {
			const middle = face.points.reduce((sum, p) => sum + dot(see(p), camera.forward), 0) / face.points.length;
			later.push({ index, distance: middle });
		}
	});
	// See-through pixels go on top of the solid ones, far to near.
	later.sort((a, b) => b.distance - a.distance || a.index - b.index);
	for (const { index } of later) triangles(index, true);
	return out;
}

function clipNear(face: Face, camera: Camera): Vertex[] {
	const vertices = face.points.map((point, i) => ({ point, uv: face.uv[i], z: project(camera, point)[2] }));
	if (!camera.eye || vertices.every(({ z }) => z >= NEAR)) return vertices.map(({ point, uv }) => ({ at: project(camera, point), uv }));
	const out: Vertex[] = [];
	vertices.forEach((a, i) => {
		const b = vertices[(i + 1) % vertices.length];
		if (a.z >= NEAR) out.push({ at: project(camera, a.point), uv: a.uv });
		if (a.z >= NEAR !== b.z >= NEAR) {
			const t = (NEAR - a.z) / (b.z - a.z);
			const lerp = (p: number, q: number) => p + (q - p) * t;
			const point = a.point.map((v, k) => lerp(v, b.point[k])) as Vec3;
			out.push({ at: project(camera, point), uv: [lerp(a.uv[0], b.uv[0]), lerp(a.uv[1], b.uv[1])] });
		}
	});
	return out;
}

const texel = new Float64Array(4);

function triangle(out: Raster, scene: Scene, index: number, front: boolean, soft: boolean, vertices: [Vertex, Vertex, Vertex], perspective: boolean, options: RasterOptions): void {
	let [a, b, c] = vertices;
	let area = (b.at[0] - a.at[0]) * (c.at[1] - a.at[1]) - (c.at[0] - a.at[0]) * (b.at[1] - a.at[1]);
	if (Math.abs(area) < 1e-9 || !Number.isFinite(area)) return;
	if (area < 0) {
		[b, c] = [c, b];
		area = -area;
	}
	const { width, height, color, face: ids, depth, clash } = out;
	const x1 = Math.max(0, Math.floor(Math.min(a.at[0], b.at[0], c.at[0]))), x2 = Math.min(width - 1, Math.ceil(Math.max(a.at[0], b.at[0], c.at[0])));
	const y1 = Math.max(0, Math.floor(Math.min(a.at[1], b.at[1], c.at[1]))), y2 = Math.min(height - 1, Math.ceil(Math.max(a.at[1], b.at[1], c.at[1])));
	if (x1 > x2 || y1 > y2) return;
	const edges = [[b, c], [c, a], [a, b]].map(([p, q]) => {
		const dx = q.at[0] - p.at[0], dy = q.at[1] - p.at[1];
		// Pixels exactly on an edge belong to one side only, so shared edges are neither doubled nor left out.
		return { px: p.at[0], py: p.at[1], dx, dy, owns: dy < 0 || (dy === 0 && dx > 0) };
	});
	const face = scene.faces[index];
	const { part, normal } = face;
	const iz = perspective ? [1 / a.at[2], 1 / b.at[2], 1 / c.at[2]] : [1, 1, 1];
	const us = face.uv.map((p) => p[0]), vs = face.uv.map((p) => p[1]);
	const limits = [Math.min(...us), Math.max(...us) - 1e-4, Math.min(...vs), Math.max(...vs) - 1e-4];
	const bias = front ? 0 : BACK_BIAS;
	const clashing = options.clashes ?? 'off';

	for (let y = y1; y <= y2; y++) {
		const py = y + 0.5;
		// Where the row enters and leaves the triangle, with a pixel to spare; the exact test follows.
		let from = x1, to = x2;
		for (const edge of edges) {
			if (edge.dy === 0) continue;
			const at = edge.px + (edge.dx * (py - edge.py)) / edge.dy;
			if (edge.dy > 0) to = Math.min(to, Math.ceil(at) + 1);
			else from = Math.max(from, Math.floor(at) - 1);
		}
		for (let x = from; x <= to; x++) {
			const px = x + 0.5;
			const w0 = edges[0].dx * (py - edges[0].py) - edges[0].dy * (px - edges[0].px);
			if (w0 < 0 || (w0 === 0 && !edges[0].owns)) continue;
			const w1 = edges[1].dx * (py - edges[1].py) - edges[1].dy * (px - edges[1].px);
			if (w1 < 0 || (w1 === 0 && !edges[1].owns)) continue;
			const w2 = edges[2].dx * (py - edges[2].py) - edges[2].dy * (px - edges[2].px);
			if (w2 < 0 || (w2 === 0 && !edges[2].owns)) continue;
			let l0 = w0 / area, l1 = w1 / area, l2 = w2 / area;
			let z: number;
			if (perspective) {
				l0 *= iz[0];
				l1 *= iz[1];
				l2 *= iz[2];
				const sum = l0 + l1 + l2;
				z = 1 / sum;
				l0 *= z;
				l1 *= z;
				l2 *= z;
			} else z = l0 * a.at[2] + l1 * b.at[2] + l2 * c.at[2];
			z += bias;
			const i = y * width + x;
			const gap = z - depth[i];
			if (gap > SAME_PLANE) continue;
			const u = clamp(l0 * a.uv[0] + l1 * b.uv[0] + l2 * c.uv[0], limits[0], limits[1]);
			const v = clamp(l0 * a.uv[1] + l1 * b.uv[1] + l2 * c.uv[1], limits[2], limits[3]);
			options.paint(face, u, v, texel);
			const alpha = texel[3];
			if (alpha < 2.5) continue;
			const o = i * 3;
			const solid = alpha >= 250 && face.bitmap?.mode !== 'additive';
			if (solid === soft) continue;
			if (soft) {
				if (gap > 1e-3) continue;
				const t = alpha / 255;
				for (let k = 0; k < 3; k++) {
					const under = color[o + k];
					color[o + k] = face.bitmap!.mode === 'additive' ? Math.min(255, under + texel[k] * t) : under + (texel[k] - under) * t;
				}
				// Whatever is seen best owns the pixel.
				if (ids[i] < 0 || alpha > 127) ids[i] = index;
				continue;
			}
			let rival = -1;
			if (clashing !== 'off' && front && Math.abs(gap) <= SAME_PLANE && ids[i] >= 0) {
				const other = scene.faces[ids[i]];
				if (other.part !== part && dot(other.normal, normal) > 0.9999) {
					const differs = Math.abs(color[o] - texel[0]) + Math.abs(color[o + 1] - texel[1]) + Math.abs(color[o + 2] - texel[2]) > 12;
					if (clashing === 'always' || differs) rival = ids[i];
				}
			}
			// The game would flicker between the two. Here the first one always wins, so that the picture stays the same.
			if (rival >= 0) {
				depth[i] = Math.min(z, depth[i]);
				clash[i] = Math.max(rival, index);
				if (rival < index) continue;
				ids[i] = index;
				color[o] = texel[0];
				color[o + 1] = texel[1];
				color[o + 2] = texel[2];
			} else if (gap < -TIE) {
				depth[i] = z;
				ids[i] = index;
				color[o] = texel[0];
				color[o + 1] = texel[1];
				color[o + 2] = texel[2];
				// Clearly in front: whatever fought behind it is out of sight.
				if (gap < -SAME_PLANE) clash[i] = -1;
			}
		}
	}
}

const clamp = (value: number, low: number, high: number) => (value < low ? low : value > high ? Math.max(low, high) : value);
