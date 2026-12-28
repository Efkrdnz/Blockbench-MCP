import {
	add, apply, boneTransforms, cubeTransform, faceCorners, FACES, faceToUv, IDENTITY, subtract, translation,
	type Cube, type FaceName, type Matrix, type MotionFrame, type Ref, type Snapshot, type Vec2, type Vec3,
} from '@bbmcp/contract';
import type { Rgb } from './image.ts';

export interface Bitmap {
	ref: Ref;
	width: number;
	/** Height of one animation frame. */
	height: number;
	data: Uint8Array;
	mode: 'default' | 'emissive' | 'additive';
	/** Has pixels that are neither solid nor empty. */
	soft: boolean;
	/** Nobody has painted on it yet. */
	blank: boolean;
}
export interface Part {
	ref: Ref;
	name: string;
	kind: 'cube' | 'other' | 'ghost';
	/** Bones above it, nearest first. */
	bones: Ref[];
}
export interface Face {
	part: number;
	side: FaceName | null;
	/** Three or four points in world space, clockwise seen from outside. */
	points: Vec3[];
	normal: Vec3;
	/** Bitmap pixels, one per point. */
	uv: Vec2[];
	bitmap: Bitmap | null;
	/** Brightness from the direction the face points in. */
	shade: number;
}
export interface Scene {
	parts: Part[];
	faces: Face[];
	/** Every face is seen from both sides, as entities are in the game. Blocks show the outside only. */
	doubleSided: boolean;
	/** Left out because the user hid them. */
	hidden: Ref[];
	bones: Map<Ref, Matrix>;
}

/** Triangles of elements that are not cubes, delivered by the plugin in editor coordinates. */
export interface Mesh {
	ref: Ref;
	parent: Ref | null;
	name: string;
	/** x, y, z per corner, three corners per triangle. */
	position: number[];
	/** 0..1 from the top left of the picture. */
	uv: number[];
	/** Texture handle per triangle. */
	texture: (Ref | null)[];
}

const SHADE: Record<'x' | 'up' | 'down' | 'z', number> = { x: 0.6, up: 1, down: 0.5, z: 0.8 };
/** Fixed light from above, the brightness steps blocks have in the game, blended for rotated faces. */
export function shadeOf([x, y, z]: Vec3): number {
	return x * x * SHADE.x + y * y * (y > 0 ? SHADE.up : SHADE.down) + z * z * SHADE.z;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function normalise(v: Vec3): Vec3 {
	const length = Math.hypot(...v) || 1;
	return [v[0] / length, v[1] / length, v[2] / length];
}

export function bitmaps(snapshot: Snapshot): Map<Ref, Bitmap> {
	const out = new Map<Ref, Bitmap>();
	for (const texture of snapshot.textures) {
		const data = snapshot.pixels?.[texture.ref];
		if (!data) continue;
		// A picture taller than its UV space is an animation strip: show the first frame.
		const wanted = texture.uvWidth / texture.uvHeight, ratio = texture.width / texture.height;
		const frames = texture.frameTime === undefined ? 1 : Math.max(1, Math.ceil(wanted / ratio - 0.05));
		let soft = false, blank = true;
		for (let i = 3; i < data.length && (!soft || blank); i += 4) {
			soft ||= data[i] > 2 && data[i] < 250;
			blank &&= data[i] <= 25;
		}
		out.set(texture.ref, {
			ref: texture.ref, width: texture.width, height: texture.height / frames, data, soft, blank,
			mode: texture.renderMode === 'emissive' ? 'emissive' : texture.renderMode === 'additive' ? 'additive' : 'default',
		});
	}
	return out;
}

export interface SceneOptions {
	frame?: MotionFrame;
	meshes?: readonly Mesh[];
	/** Leave out every part this refuses. */
	keep?: (part: Part) => boolean;
}

export function buildScene(snapshot: Snapshot, options: SceneOptions = {}): Scene {
	const bones = boneTransforms(snapshot, options.frame);
	const pictures = bitmaps(snapshot);
	const textures = new Map(snapshot.textures.map((t) => [t.ref, t]));
	const above = ancestry(snapshot);
	const scene: Scene = { parts: [], faces: [], doubleSided: snapshot.project.format !== 'java_block', hidden: [], bones };
	const start = (part: Part, visible: boolean): number => {
		if (options.keep && !options.keep(part)) return -1;
		if (!visible) {
			scene.hidden.push(part.ref);
			return -1;
		}
		return scene.parts.push(part) - 1;
	};

	for (const cube of snapshot.cubes) {
		const part = start({ ref: cube.ref, name: cube.name, kind: 'cube', bones: above(cube.parent) }, cube.visible);
		if (part < 0) continue;
		const transform = cubeTransform(snapshot, cube, bones);
		for (const side of FACES) {
			const data = cube.faces[side];
			if (!data.enabled) continue;
			const points = faceCorners(cube, side, transform);
			const normal = faceNormal(points);
			if (!normal) continue;
			const bitmap = (data.texture && pictures.get(data.texture)) || null;
			const texture = bitmap && textures.get(bitmap.ref)!;
			const uv = CORNERS.map(([s, t]): Vec2 => {
				const [u, v] = faceToUv(data, s, t);
				return texture ? [(u / texture.uvWidth) * bitmap.width, (v / texture.uvHeight) * bitmap.height] : [u, v];
			});
			scene.faces.push({ part, side, points, normal, uv, bitmap, shade: cube.shade ? shadeOf(normal) : 1 });
		}
	}
	for (const mesh of options.meshes ?? []) {
		const node = snapshot.others.find((other) => other.ref === mesh.ref);
		const part = start({ ref: mesh.ref, name: mesh.name, kind: 'other', bones: above(mesh.parent) }, node?.visible !== false);
		if (part < 0) continue;
		const transform = (mesh.parent && bones.get(mesh.parent)) || IDENTITY;
		for (let i = 0; i < mesh.texture.length; i++) {
			const points = [0, 1, 2].map((k) => apply(transform, mesh.position.slice(i * 9 + k * 3, i * 9 + k * 3 + 3) as Vec3));
			const normal = faceNormal(points);
			if (!normal) continue;
			const bitmap = (mesh.texture[i] && pictures.get(mesh.texture[i]!)) || null;
			const uv = [0, 1, 2].map((k): Vec2 => [mesh.uv[i * 6 + k * 2] * (bitmap?.width ?? 16), mesh.uv[i * 6 + k * 2 + 1] * (bitmap?.height ?? 16)]);
			scene.faces.push({ part, side: null, points, normal, uv, bitmap, shade: shadeOf(normal) });
		}
	}
	return scene;
}
const CORNERS: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

function faceNormal(points: Vec3[]): Vec3 | null {
	// Clockwise from outside.
	const n = cross(subtract(points[2], points[0]), subtract(points[1], points[0]));
	return Math.hypot(...n) < 1e-7 ? null : normalise(n);
}

/** Bones above a node, nearest first. */
export function ancestry(snapshot: Snapshot): (parent: Ref | null) => Ref[] {
	const parents = new Map(snapshot.bones.map((bone) => [bone.ref, bone.parent]));
	return (parent) => {
		const out: Ref[] = [];
		for (let at = parent; at && !out.includes(at); at = parents.get(at) ?? null) out.push(at);
		return out;
	};
}

export interface Bounds {
	min: Vec3;
	max: Vec3;
}
export function boundsOf(points: Iterable<Vec3>): Bounds | null {
	const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
	for (const point of points) {
		for (let i = 0; i < 3; i++) {
			min[i] = Math.min(min[i], point[i]);
			max[i] = Math.max(max[i], point[i]);
		}
	}
	return min[0] === Infinity ? null : { min, max };
}
export function* scenePoints(...scenes: Scene[]): Iterable<Vec3> {
	for (const scene of scenes) for (const face of scene.faces) yield* face.points;
}
export function boxPoints({ min, max }: Bounds): Vec3[] {
	return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 4 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 1 ? max[2] : min[2]]);
}

export const GHOSTS = ['player', 'door', 'block'] as const;
export type GhostId = (typeof GHOSTS)[number];
/** Plain boxes with the outer sizes things have in the game, in pixels, standing on y = 0. No game assets. */
const GHOST_BOXES: Record<GhostId, [from: Vec3, size: Vec3][]> = {
	// A player is drawn at 15/16 size: 30 px tall, 1.8 blocks of it hitbox.
	player: [
		[[-3.75, 22.5, -3.75], [7.5, 7.5, 7.5]],
		[[-3.75, 11.25, -1.875], [7.5, 11.25, 3.75]],
		[[-7.5, 11.25, -1.875], [3.75, 11.25, 3.75]],
		[[3.75, 11.25, -1.875], [3.75, 11.25, 3.75]],
		[[-3.75, 0, -1.875], [3.75, 11.25, 3.75]],
		[[0, 0, -1.875], [3.75, 11.25, 3.75]],
	],
	door: [[[-8, 0, -1.5], [16, 32, 3]]],
	block: [[[-8, 0, -8], [16, 16, 16]]],
};

/** Adds figures beside the model, on its right-hand side in the picture, so that they never cover it. */
export function addGhosts(scene: Scene, ghosts: readonly GhostId[], right: Vec3, around: Bounds): void {
	const flat = normalise([right[0], 0, right[2]]);
	const middle: Vec3 = [(around.min[0] + around.max[0]) / 2, 0, (around.min[2] + around.max[2]) / 2];
	let edge = Math.max(...boxPoints(around).map((p) => dot(subtract(p, middle), flat)));
	for (const ghost of ghosts) {
		const corners = GHOST_BOXES[ghost].flatMap(([from, size]) => boxPoints({ min: from, max: add(from, size) }));
		const reach = Math.max(...corners.map((p) => Math.abs(dot(p, flat))));
		const at = edge + 5 + reach;
		edge = at + reach;
		const move = translation([middle[0] + flat[0] * at, 0, middle[2] + flat[2] * at]);
		const part = scene.parts.push({ ref: ghost, name: ghost, kind: 'ghost', bones: [] }) - 1;
		for (const [from, size] of GHOST_BOXES[ghost]) {
			for (const side of FACES) {
				const points = faceCorners({ from, to: add(from, size), inflate: 0 } as Cube, side, move);
				const normal = faceNormal(points)!;
				scene.faces.push({ part, side, points, normal, uv: CORNERS, bitmap: null, shade: shadeOf(normal) });
			}
		}
	}
}

/** Average colour of the solid pixels in use, for choosing a background that shows the outline. */
export function averageColor(scene: Scene): Rgb | null {
	const seen = new Set<Bitmap>();
	let r = 0, g = 0, b = 0, n = 0;
	for (const { bitmap } of scene.faces) {
		if (!bitmap || seen.has(bitmap)) continue;
		seen.add(bitmap);
		for (let i = 0; i < bitmap.data.length; i += 4) {
			if (bitmap.data[i + 3] < 128) continue;
			r += bitmap.data[i];
			g += bitmap.data[i + 1];
			b += bitmap.data[i + 2];
			n++;
		}
	}
	return n ? [r / n, g / n, b / n] : null;
}

/** Surfaces without a single visible pixel. Whole parts of that kind cannot be seen at all, in the game either. */
export function unpainted(scene: Scene): { parts: Set<number>; faces: Face[] } {
	const empty = scene.faces.filter((face) => {
		const { bitmap } = face;
		if (!bitmap) return false;
		const us = face.uv.map((p) => p[0]), vs = face.uv.map((p) => p[1]);
		const [x1, x2] = [Math.max(0, Math.floor(Math.min(...us) + 0.01)), Math.min(bitmap.width, Math.ceil(Math.max(...us) - 0.01))];
		const [y1, y2] = [Math.max(0, Math.floor(Math.min(...vs) + 0.01)), Math.min(bitmap.height, Math.ceil(Math.max(...vs) - 0.01))];
		if (x2 <= x1 || y2 <= y1) return false;
		for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) if (bitmap.data[(y * bitmap.width + x) * 4 + 3] > 25) return false;
		return true;
	});
	const count = (faces: Face[]) => faces.reduce((map, face) => map.set(face.part, (map.get(face.part) ?? 0) + 1), new Map<number, number>());
	const all = count(scene.faces), without = count(empty);
	const parts = new Set([...without].filter(([part, n]) => n === all.get(part)).map(([part]) => part));
	return { parts, faces: empty.filter((face) => !parts.has(face.part)) };
}
