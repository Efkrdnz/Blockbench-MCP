import type { Cube, CubeFaceData, FaceName, Vec2, Vec3, Vec4 } from './model.ts';

/**
 * Box UV layout in UV units. GeckoLib floors sizes; vanilla Java entities (`floats`) use them as they are.
 * Returns x1, y1, x2, y2 per face; reversed pairs mean the picture is mirrored on that axis.
 */
export function boxUvFaces(size: Vec3, offset: Vec2, mirror = false, floats = false): Record<FaceName, Vec4> {
	const [x, y, z] = size.map((v) => (floats ? Math.abs(v) : Math.floor(Math.abs(v) + 1e-7)));
	const [u, v] = offset;
	const rect = (left: number, top: number, width: number, height: number): Vec4 => [
		u + left,
		v + top,
		u + left + width,
		v + top + height,
	];
	const faces: Record<FaceName, Vec4> = {
		east: rect(0, z, z, y),
		west: rect(z + x, z, z, y),
		up: rect(z + x, z, -x, -z),
		down: rect(z + x * 2, 0, -x, z),
		south: rect(z * 2 + x, z, x, y),
		north: rect(z, z, x, y),
	};
	if (mirror) {
		for (const face of Object.values(faces)) [face[0], face[2]] = [face[2], face[0]];
		[faces.east, faces.west] = [faces.west, faces.east];
	}
	return faces;
}

/** Bitmap area a box UV cube occupies: width 2(x+z), height y+z. */
export function boxUvSize(size: Vec3, floats = false): Vec2 {
	const [x, y, z] = size.map((v) => (floats ? Math.abs(v) : Math.floor(Math.abs(v) + 1e-7)));
	return [2 * (x + z), y + z];
}

/** Width and height in model pixels of a cube face, before its UV rotation. */
export function faceSize(cube: Pick<Cube, 'from' | 'to'>, face: FaceName): Vec2 {
	const [x, y, z] = cube.to.map((v, i) => Math.abs(v - cube.from[i]));
	switch (face) {
		case 'north':
		case 'south':
			return [x, y];
		case 'east':
		case 'west':
			return [z, y];
		default:
			return [x, z];
	}
}

/**
 * Texel density of a face on both axes: UV units per model pixel, 1 is vanilla. The UV rotation is taken into account.
 * Multiply by texture.width / texture.uvWidth for bitmap pixels.
 */
export function faceDensity(cube: Cube, face: FaceName): Vec2 {
	const data: CubeFaceData = cube.faces[face];
	const [w, h] = faceSize(cube, face);
	let uw = Math.abs(data.uv[2] - data.uv[0]), uh = Math.abs(data.uv[3] - data.uv[1]);
	if (data.rotation % 180) [uw, uh] = [uh, uw];
	return [w ? uw / w : 0, h ? uh / h : 0];
}

/**
 * Maps a point on a face to UV units. `s` runs left to right and `t` top to bottom, both 0..1, as seen from outside
 * the cube with the face upright (for `up`: north edge at the top; for `down`: south edge at the top).
 */
export function faceToUv(data: Pick<CubeFaceData, 'uv' | 'rotation'>, s: number, t: number): Vec2 {
	const [x1, y1, x2, y2] = data.uv;
	let a = s, b = t;
	// The picture is turned clockwise on the face by `rotation`, so the lookup turns the other way.
	switch (data.rotation) {
		case 90:
			[a, b] = [t, 1 - s];
			break;
		case 180:
			[a, b] = [1 - s, 1 - t];
			break;
		case 270:
			[a, b] = [1 - t, s];
	}
	return [x1 + (x2 - x1) * a, y1 + (y2 - y1) * b];
}
