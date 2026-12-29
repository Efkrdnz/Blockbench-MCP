import type { Vec3 } from '@bbmcp/contract';

/** Column-major 4x4, as glTF writes it. */
export type Mat4 = Float64Array;

export interface Material {
	name: string;
	/** sRGB 0..255, already multiplied by the file's colour factor. Alpha 0..255. */
	color: [number, number, number, number];
	/** Index into `images`, or null. The picture is multiplied by `color`. */
	image: number | null;
	/** Light of its own: sRGB colour (multiplied with `glowImage` when there is one), or null. */
	glow: [number, number, number] | null;
	glowImage: number | null;
	/** Pixels below half opacity are holes. */
	cutout: boolean;
}
/** Not decoded: bytes as they lie in the file. */
export interface Picture {
	name: string;
	bytes: Uint8Array;
	/** image/png, image/jpeg, image/webp, or what the file calls it. */
	mime: string;
}
export interface Joint {
	name: string;
	/** Index into `joints`, parents before children, or -1. */
	parent: number;
	/** Resting matrix (bind pose) in the space of `position`. */
	rest: Mat4;
}
export interface Clip {
	name: string;
	/** Seconds. */
	length: number;
	/** Matrix of every joint at that moment, in the space of `position`. Same order as `joints`. */
	sample(seconds: number): Mat4[];
}

/**
 * What every file type becomes: one list of triangles with all transforms applied, in the file's own axes and units,
 * at rest (bind pose for skinned models). Nothing is turned, scaled or repaired here.
 */
export interface SourceMesh {
	format: 'glb' | 'gltf' | 'obj' | 'fbx' | 'stl' | 'ply';
	/** x, y, z per vertex. */
	position: Float32Array;
	/** Three vertices per triangle, counter-clockwise seen from outside, mirrored nodes already corrected. */
	index: Uint32Array;
	/** u, v per vertex, 0,0 is the TOP left of the picture. Texture transforms applied. null when no part has any. */
	uv: Float32Array | null;
	/** sRGB r, g, b, a per vertex, or null. */
	color: Uint8Array | null;
	/** Index into `materials` per triangle. */
	material: Uint16Array;
	/** Index into `objects` per triangle: the named thing in the file it belongs to. */
	object: Uint16Array;
	materials: Material[];
	images: Picture[];
	/** Named nodes, groups or objects that hold triangles. */
	objects: { name: string }[];
	joints: Joint[];
	/** Four joints and weights per vertex (sum 1, or all 0 where nothing holds it). null without a skin. */
	skin: { joint: Uint16Array; weight: Float32Array } | null;
	clips: Clip[];
	/** Which way is up, and whether the file says so or it is only the habit of its kind. */
	up: { axis: 'x' | 'y' | 'z'; sign: 1 | -1; known: boolean };
	/** The side the thing looks to, by the file or by habit, or null. */
	front: { axis: 'x' | 'y' | 'z'; sign: 1 | -1; known: boolean } | null;
	/** Metres per unit when the file says so. */
	unit: number | null;
	/** What was left out or guessed while reading, in plain words, for the AI: "2 clips move blend shapes, which are not read". */
	notes: string[];
}

/** Reads a file that lies beside the first one (texture, .bin, .mtl). Returns null when it is not there. */
export type Beside = (relative: string) => Promise<Uint8Array | null>;
export type Loader = (bytes: Uint8Array, beside: Beside) => Promise<SourceMesh>;

export type Point = Vec3;
