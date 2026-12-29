import { boneTransforms, cubeTransform, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { Attachment } from '../../core/api.ts';
import type { Camera } from '../vision/camera.ts';
import { encodePng, hex, Image, textWidth } from '../vision/image.ts';
import { buildScene, scenePoints, type Mesh, type Scene } from '../vision/scene.ts';
import { frameSheet, parseViews } from '../vision/studio.ts';
import { drawView, INK, mark, PAPER, sheet } from '../vision/view.ts';
import type { Opened } from './open.ts';
import { shapeOf } from './frame.ts';
import { drawSource, type Look } from './picture.ts';
import { project } from '../vision/camera.ts';

const LIGHT = hex('#cfd5dd'), LINE = hex('#9aa4b1');
export const asPng = (image: Image, label: string): Attachment => ({ mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label });

function* corners(opened: Opened): Iterable<Vec3> {
	const { position } = opened.stage;
	const step = Math.max(1, Math.floor(position.length / 3 / 20000)) * 3;
	for (let i = 0; i < position.length; i += step) yield [position[i], position[i + 1], position[i + 2]];
}
function cameras(opened: Opened, views: string[], cell: number, columns: number, extra: Vec3[] = [], whole = false) {
	const points = [...corners(opened), ...extra], { min, max } = opened.stage;
	return frameSheet(parseViews(views).map((request) => request.direction({ min, max })), () => points, cell, columns, false, whole);
}

/** Model pixels along both edges of a straight view, so that places can be read off. */
function rulers(image: Image, camera: Camera, opened: Opened): void {
	if (!camera.straight) return;
	const { min, max } = opened.stage;
	for (const [axis, sideways] of [[camera.right, true], [camera.up, false]] as const) {
		const k = axis.findIndex((v) => Math.abs(v) > 0.5), name = 'xyz'[k];
		const every = camera.scale >= 9 ? 2 : camera.scale >= 4.5 ? 4 : 8;
		for (let v = Math.ceil(min[k] / every) * every; v <= max[k]; v += every) {
			const point: Vec3 = [0, 0, 0];
			point[k] = v;
			const [x, y] = project(camera, point), text = `${v}`;
			if (sideways) {
				image.rect(x, image.height - 5, 1, 5, INK);
				image.text(x - textWidth(text, 1) / 2, image.height - 14, text, INK, 1);
			} else {
				image.rect(0, y, 5, 1, INK);
				image.text(7, y - 3, text, INK, 1);
			}
			if (v % (every * 2) === 0) for (let at = 0; at < (sideways ? image.height - 16 : image.width); at += 6) image.set(sideways ? Math.round(x) : at, sideways ? at : Math.round(y), LINE);
		}
		image.text(sideways ? image.width - 10 : 7, sideways ? image.height - 14 : 18, name, hex('#b3261e'), 2);
	}
}

/** The file from outside, and its parts in colours with rulers. */
export function openSheet(opened: Opened, views?: string[], show: Look = 'parts'): Image {
	const parts = { volume: opened.volume, at: opened.at };
	const draw = (names: string[], cell: number, look: Look) => {
		const { cameras: cams, heights } = cameras(opened, names, cell, names.length, [], look === 'parts');
		return cams.map((camera, i) => {
			const image = drawSource(opened.stage, camera, cell, heights[i], new Image(cell, heights[i], look === 'silhouette' ? PAPER : LIGHT), look, look === 'parts' ? parts : undefined);
			if (look === 'parts') label(image, camera, opened);
			rulers(image, camera, opened);
			image.text(6, 5, camera.name.replace(/_/g, ' '), INK, 2);
			return image;
		});
	};
	if (views) return sheet(chunks(draw(views, views.length > 2 ? 420 : 640, show), 3));
	return sheet([draw(['front_left', 'back_right'], 631, 'colour'), draw(['front', 'left', 'top'], 420, 'parts')]);
}
const chunks = <T>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

function label(image: Image, camera: Camera, { parts, volume }: Opened): void {
	const taken: [number, number, number][] = [];
	parts.forEach((part, i) => {
		const { mean } = shapeOf(volume, part.cells), [x, y] = project(camera, mean), text = part.name.replace(/^left_/, 'l ').replace(/^right_/, 'r ').replace(/_/g, ' '), w = textWidth(text, 1);
		// From the side both twins lie behind each other.
		let at = Math.round(y);
		while (taken.some(([a, b, c]) => Math.abs(b - at) < 10 && a < x + w / 2 && a + c > x - w / 2)) at += 10;
		taken.push([x - w / 2, at, w]);
		image.tag(x - w / 2, at - 4, text, PAPER, mark(i), 1);
	});
}

export interface Closeness {
	view: string;
	/** Shared area of both outlines against all of it. */
	outline: number;
}
/** The file above, the model below, from the same places. */
export function besides(opened: Opened, snapshot: Snapshot, meshes: Mesh[], views: string[], show: 'textured' | 'unlit' | 'clay' | 'silhouette', cell: number): { image: Image; close: Closeness[] } {
	const scene = buildScene(snapshot, { meshes }), extra = [...scenePoints(scene)];
	const { cameras: cams, heights } = cameras(opened, views, cell, views.length, extra);
	const above = cams.map((camera, i) => {
		const image = drawSource(opened.stage, camera, cell, heights[i], new Image(cell, heights[i], show === 'silhouette' ? PAPER : LIGHT), show === 'silhouette' ? 'silhouette' : show === 'clay' ? 'clay' : 'colour');
		image.text(6, 5, `file, ${camera.name.replace(/_/g, ' ')}`, INK, 2);
		return image;
	});
	const below = cams.map((camera, i) => drawView(show === 'clay' ? whole(scene, snapshot) : scene, { ...camera, name: `model, ${camera.name}` }, { show: show === 'clay' ? 'textured' : show, width: cell, height: heights[i], background: show === 'silhouette' ? PAPER : LIGHT, clashes: false }).image);
	return { image: sheet([above, below]), close: closeness(opened, whole(scene, snapshot)) };
}
/** A cube that is not painted yet is still there. Only planes have holes. */
function whole(scene: Scene, { cubes }: Snapshot): Scene {
	const planes = new Set(cubes.filter(({ from, to }) => to.some((v, k) => v === from[k])).map(({ ref }) => ref));
	return { ...scene, faces: scene.faces.map((face) => (planes.has(scene.parts[face.part].ref) ? face : { ...face, bitmap: null })) };
}
function closeness(opened: Opened, scene: Scene): Closeness[] {
	const views = ['front', 'left', 'top'], { cameras: cams, heights } = cameras(opened, views, 200, 3, [...scenePoints(scene)]);
	return cams.map((camera, i) => {
		const white = new Image(200, heights[i], [255, 255, 255]);
		const a = drawSource(opened.stage, camera, 200, heights[i], white, 'silhouette'), b = drawView(scene, camera, { show: 'silhouette', width: 200, height: heights[i], background: [255, 255, 255], label: false, clashes: false }).image;
		let same = 0, any = 0;
		for (let k = 0; k < a.data.length; k += 3) {
			const [p, q] = [a.data[k] < 128, b.data[k] < 128];
			if (p && q) same++;
			if (p || q) any++;
		}
		return { view: views[i], outline: any ? same / any : 0 };
	});
}

/** Share of each part that no cube covers, worst first. */
export function uncovered(opened: Opened, snapshot: Snapshot): { name: string; share: number }[] {
	const bones = boneTransforms(snapshot), { volume } = opened, { n, res, lo } = volume;
	const cubes = snapshot.cubes.filter((cube) => cube.visible).map((cube) => ({ cube, m: cubeTransform(snapshot, cube, bones) }));
	return opened.parts.filter((part) => part.form !== 'skip').map((part) => {
		// Something thin may lie a little beside its plane and still be there.
		const near = shapeOf(volume, part.cells).thick < 1.3 ? 2 : 0.3;
		let out = 0, count = 0;
		const step = Math.max(1, Math.floor(part.cells.length / 1500));
		for (let k = 0; k < part.cells.length; k += step) {
			const i = part.cells[k], p = [((i % n[0]) + 0.5) / res + lo[0], ((Math.floor(i / n[0]) % n[1]) + 0.5) / res + lo[1], (Math.floor(i / (n[0] * n[1])) + 0.5) / res + lo[2]];
			count++;
			if (!cubes.some(({ cube, m }) => {
				const d = [p[0] - m[3], p[1] - m[7], p[2] - m[11]];
				return [0, 1, 2].every((a) => {
					const v = m[a] * d[0] + m[a + 4] * d[1] + m[a + 8] * d[2];
					return v > cube.from[a] - near && v < cube.to[a] + near;
				});
			})) out++;
		}
		return { name: part.name, share: out / (count || 1) };
	}).sort((a, b) => b.share - a.share);
}
