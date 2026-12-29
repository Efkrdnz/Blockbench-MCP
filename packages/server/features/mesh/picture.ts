import { apply, FACES, faceCorners, IDENTITY, multiply, rotation, translation, type Cube, type Matrix, type Vec3 } from '@bbmcp/contract';
import { NEAR, project, type Camera } from '../vision/camera.ts';
import { Image, mix, type Rgb } from '../vision/image.ts';
import { cross, dot, normalise, shadeOf, type Scene } from '../vision/scene.ts';
import { CLAY, INK, mark } from '../vision/view.ts';
import type { Cast } from './cast.ts';
import type { Stage } from './stage.ts';
import type { Volume } from './volume.ts';

export type Look = 'colour' | 'clay' | 'parts' | 'silhouette';

/** Colour of a point of the surface: picture, vertex colour and material together. Alpha 0 is a hole. */
export function surfaceColor(stage: Stage, t: number, a: number, b: number, out: Float64Array): void {
	const { mesh, images } = stage, material = mesh.materials[mesh.material[t]], i = mesh.index[t * 3], j = mesh.index[t * 3 + 1], k = mesh.index[t * 3 + 2], c = 1 - a - b;
	const base = material?.color ?? [200, 200, 200, 255];
	out[0] = base[0]; out[1] = base[1]; out[2] = base[2]; out[3] = base[3];
	const { uv, color } = mesh, image = material && material.image !== null ? images[material.image] : null;
	if (color) for (let n = 0; n < 4; n++) out[n] *= (color[i * 4 + n] * c + color[j * 4 + n] * a + color[k * 4 + n] * b) / 255;
	if (image && uv) {
		const u = uv[i * 2] * c + uv[j * 2] * a + uv[k * 2] * b, v = uv[i * 2 + 1] * c + uv[j * 2 + 1] * a + uv[k * 2 + 1] * b;
		const x = Math.min(image.width - 1, Math.floor((u - Math.floor(u)) * image.width)), y = Math.min(image.height - 1, Math.floor((v - Math.floor(v)) * image.height)), at = (y * image.width + x) * 4;
		for (let n = 0; n < 3; n++) out[n] *= image.data[at + n] / 255;
		if (material.cutout && image.data[at + 3] < 128) out[3] = 0;
	}
}

/** The file as it is, lit like the game lights a model, so that both can be compared. */
export function drawSource(stage: Stage, camera: Camera, width: number, height: number, background: Image, look: Look, parts?: { volume: Volume; at: Int16Array }): Image {
	const n = 2, w = width * n, h = height * n, { position, mesh } = stage, { index } = mesh;
	const fine: Camera = { ...camera, scale: camera.scale * n, cx: camera.cx * n, cy: camera.cy * n };
	const depth = new Float32Array(w * h).fill(Infinity), color = new Uint8Array(w * h * 3), hit = new Uint8Array(w * h);
	const c = new Float64Array(4), p = [0, 0, 0].map(() => [0, 0, 0]);
	for (let t = 0; t < index.length / 3; t++) {
		const v = [0, 1, 2].map((k) => {
			const i = index[t * 3 + k] * 3;
			return [position[i], position[i + 1], position[i + 2]] as Vec3;
		});
		const s = v.map((point) => project(fine, point));
		if (camera.eye && s.some(([, , z]) => z < NEAR)) continue;
		const area = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]);
		if (Math.abs(area) < 1e-9) continue;
		let normal = normalise(cross([v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]], [v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]]));
		if (dot(normal, camera.forward) > 0) normal = normal.map((q) => -q) as Vec3;
		const shade = shadeOf(normal), soft = 0.35 + shade * 0.65;
		const x1 = Math.max(0, Math.floor(Math.min(s[0][0], s[1][0], s[2][0]))), x2 = Math.min(w - 1, Math.ceil(Math.max(s[0][0], s[1][0], s[2][0])));
		const y1 = Math.max(0, Math.floor(Math.min(s[0][1], s[1][1], s[2][1]))), y2 = Math.min(h - 1, Math.ceil(Math.max(s[0][1], s[1][1], s[2][1])));
		for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
			const px = x + 0.5, py = y + 0.5;
			const a = ((s[2][0] - px) * (s[0][1] - py) - (s[0][0] - px) * (s[2][1] - py)) / area, b = ((s[0][0] - px) * (s[1][1] - py) - (s[1][0] - px) * (s[0][1] - py)) / area, q = 1 - a - b;
			if (a < 0 || b < 0 || q < 0) continue;
			const z = q * s[0][2] + a * s[1][2] + b * s[2][2], i = y * w + x;
			if (z >= depth[i]) continue;
			let light = shade;
			if (look === 'colour') {
				surfaceColor(stage, t, a, b, c);
				if (c[3] < 26) continue;
			} else if (look === 'silhouette') (light = 1), c.set(INK);
			else {
				light = soft;
				let own: Rgb = CLAY;
				if (parts) {
					for (let k = 0; k < 3; k++) p[0][k] = q * v[0][k] + a * v[1][k] + b * v[2][k];
					const part = partAt(parts, p[0] as Vec3, normal);
					own = part < 0 ? [150, 150, 150] : mix(mark(part), [255, 255, 255], 0.25);
				}
				c.set(own);
			}
			depth[i] = z;
			hit[i] = 1;
			for (let k = 0; k < 3; k++) color[i * 3 + k] = c[k] * light;
		}
	}
	const out = new Image(width, height);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const sum = [0, 0, 0], under = background.at(x, y);
		for (let dy = 0; dy < n; dy++) for (let dx = 0; dx < n; dx++) {
			const i = (y * n + dy) * w + x * n + dx;
			for (let k = 0; k < 3; k++) sum[k] += hit[i] ? color[i * 3 + k] : under[k];
		}
		out.set(x, y, [sum[0] / n ** 2, sum[1] / n ** 2, sum[2] / n ** 2]);
	}
	return out;
}
function partAt({ volume, at }: { volume: Volume; at: Int16Array }, point: Vec3, normal: Vec3): number {
	const { n, lo, res } = volume;
	for (const inward of [0.3, 0.8, 0, 1.5]) {
		const c = point.map((v, k) => Math.floor((v - (normal[k] * inward) / res - lo[k]) * res));
		if (c.some((v, k) => v < 0 || v >= n[k])) continue;
		const part = at[(c[2] * n[1] + c[1]) * n[0] + c[0]];
		if (part >= 0) return part;
	}
	return -1;
}

/** Cubes that are not in Blockbench yet, as something to look at. */
export function castScene(casts: Cast[]): Scene {
	const scene: Scene = { parts: [], faces: [], doubleSided: true, hidden: [], bones: new Map() };
	for (const { part, cubes } of casts) for (const { frame, box } of cubes) {
		const at = scene.parts.push({ ref: part.name, name: part.name, kind: 'cube', bones: [] }) - 1;
		const turn = turnOf(frame.pivot, frame.rotation);
		for (const side of FACES) {
			const points = faceCorners({ from: box.from, to: box.from.map((v, k) => v + box.size[k]), inflate: 0 } as unknown as Cube, side, turn);
			const normal = normalise(cross([points[2][0] - points[0][0], points[2][1] - points[0][1], points[2][2] - points[0][2]], [points[1][0] - points[0][0], points[1][1] - points[0][1], points[1][2] - points[0][2]]));
			scene.faces.push({ part: at, side, points, normal, uv: [[0, 0], [1, 0], [1, 1], [0, 1]], bitmap: null, shade: shadeOf(normal) });
		}
	}
	return scene;
}
export function turnOf(pivot: Vec3, angles: Vec3): Matrix {
	if (angles.every((v) => !v)) return IDENTITY;
	return multiply(multiply(translation(pivot), rotation(angles)), translation(pivot.map((v) => -v) as Vec3));
}
export const place = (matrix: Matrix, point: Vec3) => apply(matrix, point);
