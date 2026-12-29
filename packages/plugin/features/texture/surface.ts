import { faceSize, FACES, type Cube, type FaceName, type Texture, type Vec4 } from '@bbmcp/contract';

/**
 * A rectangle of pixels as a painter sees it: upright, from outside the model, first row at the top. It knows which
 * bitmap pixel lies behind each of its pixels, whatever the UV does (mirrored, rotated, upside down).
 */
export interface Surface {
	label: string;
	width: number;
	height: number;
	/** Bitmap pixel index (y * bitmap width + x), or -1 outside the bitmap. */
	at(x: number, y: number): number;
	/** Pictures of a whole side: every bitmap pixel that is seen here. */
	spots?(x: number, y: number): readonly number[];
	/** The same with the back and the rim of thin parts, for cutting them out. */
	through?(x: number, y: number): readonly number[];
	/** Pictures of several cubes: where the middle of every pixel really lies. Lines go by that, not by the raster of the picture. */
	field?: readonly Placed[];
	/** The faces a picture of a whole side is made of. */
	faces?: string[];
	/** Rolled out ring: the right end runs on into the left one. */
	/** Where the upper left corner of a side picture is in the model. */
	origin?: string;
	/** A place in the model, across and up as on the picture, as a place on the picture. */
	fromModel?(at: [number, number]): [number, number];
	loop?: boolean;
	/** Rolled out: rows of the outer rim, rows of the front. */
	zones?: [number, number];
}

export interface Placed {
	at: number;
	x: number;
	y: number;
	/** Its raster is turned or shifted against that of the picture. */
	off: boolean;
}

export interface Sheet {
	/** Bitmap size, all animation frames included. */
	width: number;
	height: number;
	uvWidth: number;
	uvHeight: number;
	frames: number;
}
export const sheetOf = (texture: Texture, frames = 1): Sheet => ({ width: texture.width, height: texture.height, uvWidth: texture.uvWidth, uvHeight: texture.uvHeight, frames });

/** Whole-pixel area of a UV rectangle on the bitmap (first frame), and whether the picture is mirrored on each axis. */
export function bitmapRect(uv: Vec4, sheet: Sheet): { rect: Vec4; flipX: boolean; flipY: boolean } {
	const sx = sheet.width / sheet.uvWidth, sy = sheet.height / sheet.frames / sheet.uvHeight;
	const span = (a: number, b: number, scale: number): [number, number] => {
		const lo = Math.min(a, b) * scale, hi = Math.max(a, b) * scale;
		const start = Math.floor(lo + 1e-4);
		return [start, Math.max(0, Math.ceil(hi - 1e-4) - start)];
	};
	const [x, w] = span(uv[0], uv[2], sx), [y, h] = span(uv[1], uv[3], sy);
	return { rect: [x, y, w, h], flipX: uv[0] > uv[2], flipY: uv[1] > uv[3] };
}

/** null when the face is switched off or has no area. */
export function faceSurface(cube: Cube, face: FaceName, sheet: Sheet, frame = 0): Surface | null {
	const data = cube.faces[face];
	if (!data.enabled) return null;
	const [w, h] = faceSize(cube, face);
	if (!w || !h) return null;
	const { rect, flipX, flipY } = bitmapRect(data.uv, sheet);
	const [left, top, cols, rows] = rect;
	if (!cols || !rows) return null;
	const turned = data.rotation % 180 !== 0;
	const [width, height] = turned ? [rows, cols] : [cols, rows];
	const frameHeight = sheet.height / sheet.frames;
	return {
		label: `${cube.ref}.${face}`,
		width,
		height,
		at(x, y) {
			let a = x, b = y;
			// The picture is turned clockwise on the face, so the lookup turns the other way.
			if (data.rotation === 90) [a, b] = [y, rows - 1 - x];
			else if (data.rotation === 180) [a, b] = [cols - 1 - x, rows - 1 - y];
			else if (data.rotation === 270) [a, b] = [cols - 1 - y, x];
			const px = left + (flipX ? cols - 1 - a : a), py = top + (flipY ? rows - 1 - b : b);
			if (px < 0 || py < 0 || px >= sheet.width || py >= frameHeight) return -1;
			return (py + frame * frameHeight) * sheet.width + px;
		},
	};
}

/** Sides in the order you see them when you walk around the cube to the right. */
export const RING = ['east', 'north', 'west', 'south'] as const satisfies readonly FaceName[];

/** The four sides as one strip, so that bands, belts and cracks run around corners. */
export function ringSurface(cube: Cube, sheet: Sheet, frame = 0): Surface | null {
	const sides = RING.map((face) => faceSurface(cube, face, sheet, frame)).filter((side) => side !== null);
	if (!sides.length || sides.some((side) => side.height !== sides[0].height)) return null;
	return {
		label: `${cube.ref}.around`,
		width: sides.reduce((sum, side) => sum + side.width, 0),
		height: sides[0].height,
		at(x, y) {
			for (const side of sides) {
				if (x < side.width) return side.at(x, y);
				x -= side.width;
			}
			return -1;
		},
	};
}

/** The bitmap itself, one frame of it. */
export function sheetSurface(label: string, sheet: Sheet, frame = 0): Surface {
	const height = sheet.height / sheet.frames;
	return { label, width: sheet.width, height, at: (x, y) => (y + frame * height) * sheet.width + x };
}

/** Which faces show each bitmap pixel. Used to say what else a stroke changes. */
export function facesBehind(cubes: readonly Cube[], sheet: Sheet, usesTexture: (cube: Cube, face: FaceName) => boolean, frame = 0): Map<number, string[]> {
	const out = new Map<number, string[]>();
	for (const cube of cubes) {
		for (const face of FACES) {
			if (!usesTexture(cube, face)) continue;
			const surface = faceSurface(cube, face, sheet, frame);
			if (!surface) continue;
			for (let y = 0; y < surface.height; y++) {
				for (let x = 0; x < surface.width; x++) {
					const at = surface.at(x, y);
					if (at < 0) continue;
					const list = out.get(at);
					if (list) list.push(surface.label);
					else out.set(at, [surface.label]);
				}
			}
		}
	}
	return out;
}
