import { boxUvFaces, FACES, ToolError, type Cube, type FaceName, type Snapshot, type Texture, type Vec2, type Vec3, type Vec4 } from '@bbmcp/contract';
import { sizesFor } from '../../../plugin/features/texture/pack.ts';
import type { Patch } from '../../../plugin/features/flat/wire.ts';
import type { DraftCube } from '../modeling/draft.ts';
import { alike, blank, flip, framesOf, type Picture } from './drawing.ts';

/** A cube and what its faces show, each picture upright as seen from outside. Faces that are not listed stay empty. */
export interface Skin {
	cube: DraftCube;
	faces: Partial<Record<FaceName, Picture>>;
}
export interface Layout {
	/** UV space in model pixels. */
	size: Vec2;
	patches: Patch[];
	/** Skins that found their picture already drawn by another one. */
	shared: number;
}

/** `fine`: pixels per model pixel in the pictures. Places pictures on the texture and points the faces at them. The same drawing is stored once, however often and whichever way round it is used. */
export function layOut(snapshot: Snapshot, texture: Texture | undefined, skins: readonly Skin[], freed: ReadonlySet<string>, square: boolean, fine = 1): Layout {
	const { uvWidth, uvHeight, singleTexture } = snapshot.project;
	const others = snapshot.textures.filter((t) => t !== texture);
	const fixed = !singleTexture && others.length > 0;
	// A texture nobody has drawn or laid out anything on may be as small as it likes. Parts that are there already count on the size.
	const empty = !snapshot.textures.length && !(singleTexture && snapshot.cubes.some((cube) => skins.every((skin) => skin.cube.uuid !== cube.uuid)));
	const sizes = fixed ? [[uvWidth, uvHeight] as Vec2] : [...(empty ? [] : [[uvWidth, uvHeight] as Vec2]), ...sizesFor(square).filter(([w, h]) => empty || (w >= uvWidth && h >= uvHeight && w * h > uvWidth * uvHeight))];
	const taken = occupied(snapshot, texture, freed);
	for (const size of sizes) {
		const sheet = new Sheet(size, taken, fine);
		if (skins.every((skin) => sheet.add(skin))) return { size, patches: [...taken.clear, ...(fine > 1 ? sheet.patches.map((patch) => ({ ...patch, w: patch.w / fine, h: patch.h / fine, fine })) : sheet.patches)], shared: sheet.shared };
	}
	throw new ToolError('BAD_INPUT', fixed ? `The drawings do not fit on ${texture?.ref ?? 'the texture'}: with several textures its ${uvWidth}x${uvHeight} px cannot grow.` : 'The drawings do not fit on a 512x512 texture.', fixed ? 'Draw on a texture of their own: pass a new name as `texture`.' : 'Draw fewer or smaller planes, or use one drawing several times with like.');
}

interface Occupied {
	width: number;
	height: number;
	used: Uint8Array;
	/** Places of parts that are drawn again. */
	clear: Patch[];
}
/** What faces show, and paint that belongs to nobody yet. */
export function occupied(snapshot: Snapshot, texture: Texture | undefined, freed: ReadonlySet<string>): Occupied {
	const { uvWidth: width, uvHeight: height, singleTexture } = snapshot.project;
	const used = new Uint8Array(width * height), old = new Uint8Array(width * height);
	const out: Occupied = { width, height, used, clear: [] };
	// With one texture for all, parts that wait for their paint already have a place on it.
	if (!texture && !singleTexture) return out;
	const mark = (map: Uint8Array, cube: Cube) => {
		for (const face of FACES) {
			const { enabled, texture: ref, uv } = cube.faces[face];
			if (!enabled || (!singleTexture && ref !== texture!.ref)) continue;
			const [x1, x2] = [Math.floor(Math.min(uv[0], uv[2]) + 1e-4), Math.ceil(Math.max(uv[0], uv[2]) - 1e-4)], [y1, y2] = [Math.floor(Math.min(uv[1], uv[3]) + 1e-4), Math.ceil(Math.max(uv[1], uv[3]) - 1e-4)];
			for (let y = Math.max(0, y1); y < Math.min(height, y2); y++) map.fill(1, y * width + Math.max(0, x1), y * width + Math.max(0, Math.min(width, x2)));
		}
	};
	for (const cube of snapshot.cubes) mark(freed.has(cube.uuid) ? old : used, cube);
	const pixels = texture && snapshot.pixels?.[texture.ref], scale = texture ? texture.width / width : 1;
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const i = y * width + x;
		if (old[i] && !used[i]) out.clear.push({ x, y, w: 1, h: 1, rgba: '' });
		else if (pixels && !used[i] && pixels[(Math.floor((y + 0.5) * scale) * texture!.width + Math.floor((x + 0.5) * scale)) * 4 + 3]) used[i] = 1;
	}
	out.clear = joined(out.clear);
	return out;
}
/** Single pixels to runs, so that the message stays short. */
function joined(pixels: Patch[]): Patch[] {
	const out: Patch[] = [];
	for (const p of pixels) {
		const last = out[out.length - 1];
		if (last && last.y === p.y && last.x + last.w === p.x) last.w++;
		else out.push({ ...p });
	}
	return out.map((p) => ({ ...p, rgba: encode(blank(p.w, 1)) }));
}
const encode = ({ data }: Picture) => Buffer.from(data).toString('base64');

export class Sheet {
	/** Places in UV units, pictures in texture pixels. */
	readonly patches: Patch[] = [];
	shared = 0;
	readonly #size: Vec2;
	readonly #fine: number;
	readonly #used: Uint8Array;
	readonly #drawn: { picture: Picture; at: Vec2 }[] = [];
	readonly #boxes: { size: Vec3; mirror: boolean; at: Vec2; faces: Skin['faces'] }[] = [];

	/** `fine`: texture pixels per UV unit in the pictures it is given. */
	constructor(size: Vec2, { width, height, used }: Pick<Occupied, 'width' | 'height' | 'used'>, fine = 1) {
		this.#size = size;
		this.#fine = fine;
		this.#used = new Uint8Array(size[0] * size[1]);
		for (let y = 0; y < Math.min(height, size[1]); y++) this.#used.set(used.subarray(y * width, y * width + Math.min(width, size[0])), y * size[0]);
	}

	add(skin: Skin): boolean {
		return skin.cube.boxUv ? this.#box(skin) : this.#faces(skin);
	}

	#find(w: number, h: number): Vec2 | null {
		const [W, H] = this.#size;
		for (let y = 0; y + h <= H; y++) {
			search: for (let x = 0; x + w <= W; x++) {
				for (let row = y; row < y + h; row++) for (let col = x + w - 1; col >= x; col--) if (this.#used[row * W + col]) {
					x = col;
					continue search;
				}
				for (let row = y; row < y + h; row++) this.#used.fill(1, row * W + x, row * W + x + w);
				return [x, y];
			}
		}
		return null;
	}

	/** Per-face UV: both sides of a plane, and all its copies, look at one place. */
	#faces({ cube, faces }: Skin): boolean {
		for (const face of FACES) {
			const picture = faces[face];
			if (!picture) continue;
			const place = this.#picture(picture);
			if (!place) return false;
			cube.faces[face] = { ...cube.faces[face], uv: place, rotation: 0 };
		}
		return true;
	}
	#picture(picture: Picture): Vec4 | null {
		const [w, h] = [picture.w / this.#fine, picture.h / this.#fine];
		for (const { picture: known, at: [x, y] } of this.#drawn) {
			if (known.w !== picture.w || known.h !== picture.h) continue;
			for (const [fx, fy] of [[false, false], [true, false], [false, true], [true, true]]) {
				let wanted = picture;
				if (fx) wanted = flip(wanted, 'x');
				if (fy) wanted = flip(wanted, 'y');
				if (!alike(known, wanted)) continue;
				this.shared++;
				return [fx ? x + w : x, fy ? y + h : y, fx ? x : x + w, fy ? y : y + h];
			}
		}
		const at = this.#find(w, h);
		if (!at) return null;
		this.#drawn.push({ picture, at });
		this.#put(at[0], at[1], picture);
		return [at[0], at[1], at[0] + w, at[1] + h];
	}

	/** Box UV: six places in a fixed pattern. A twin may use the same pattern mirrored. */
	#box({ cube, faces }: Skin): boolean {
		const size = cube.to.map((v, i) => Math.round(v - cube.from[i])) as Vec3;
		for (const known of this.#boxes) {
			if (known.size.some((v, i) => v !== size[i])) continue;
			for (const mirror of [false, true]) {
				if (!FACES.every((face) => matches(known, faces[face], face, mirror))) continue;
				cube.uvOffset = [...known.at];
				cube.mirrorUv = mirror !== known.mirror;
				this.shared++;
				return true;
			}
		}
		const rects = boxUvFaces(size, [0, 0]);
		const width = Math.max(...Object.values(rects).map((r) => Math.max(r[0], r[2]))), height = Math.max(...Object.values(rects).map((r) => Math.max(r[1], r[3])));
		const at = this.#find(width, height);
		if (!at) return false;
		cube.uvOffset = at;
		cube.mirrorUv = false;
		this.#boxes.push({ size, mirror: false, at, faces });
		for (const face of FACES) {
			const picture = faces[face];
			if (!picture) continue;
			const [x1, y1, x2, y2] = rects[face];
			let stored = picture;
			if (x1 > x2) stored = flip(stored, 'x');
			if (y1 > y2) stored = flip(stored, 'y');
			this.#put(at[0] + Math.min(x1, x2), at[1] + Math.min(y1, y2), stored);
		}
		return true;
	}

	#put(x: number, y: number, picture: Picture): void {
		const frames = framesOf(picture), still = frames.length === 1;
		frames.forEach((one, frame) => this.patches.push({ x, y, w: one.w, h: one.h, rgba: encode(one), ...(still ? {} : { frame }) }));
	}
}
const ACROSS: Partial<Record<FaceName, FaceName>> = { east: 'west', west: 'east' };
/** Would this face show the wanted picture if the cube took the known one's place on the texture? */
function matches(known: { faces: Skin['faces'] }, wanted: Picture | undefined, face: FaceName, mirror: boolean): boolean {
	const there = known.faces[mirror ? (ACROSS[face] ?? face) : face];
	if (!there || !wanted) return there === wanted;
	return alike(mirror ? flip(there, 'x') : there, wanted);
}
