import {
	apply, boneTransforms, cubeCorners, cubeTransform, FACES, faceCorners, faceSize, faceToUv, TARGETS, toRefMap, type Bone, type Brief, type Cube, type CubeFaceData, type FaceName,
	type Matrix, type Ref, type Snapshot, type StageId, type TargetId, type TargetProfile, type Texture, type Vec2, type Vec3,
} from './contract.ts';
import { colour, type Colour } from './colour.ts';

/** The picture on a face as seen from outside: column 0, row 0 is its top left. One cell per texture pixel. */
export interface Grid {
	w: number;
	h: number;
	/** 0xRRGGBB per cell, -1 where the pixel is invisible. */
	rgb: Int32Array;
	alpha: Uint8Array;
	/** 1 where the cell can be seen, 0 where another part covers it. */
	seen: Uint8Array;
	/** Bitmap position of the cell, x + y * texture width. */
	at: Int32Array;
}
export interface FaceFacts {
	cube: CubeFacts;
	face: FaceName;
	data: CubeFaceData;
	/** Width and height in model pixels. */
	size: Vec2;
	area: number;
	corners: [Vec3, Vec3, Vec3, Vec3];
	normal: Vec3;
	texture?: Texture;
	/** Bitmap pixels per model pixel, across and down. Zero without a texture. */
	density: Vec2;
	/** 0..1: how much of the face no other part covers. */
	exposed: number;
	/** Missing without pixels. */
	grid?: Grid;
}
export interface CubeFacts {
	cube: Cube;
	ref: Ref;
	matrix: Matrix;
	inverse: Matrix;
	corners: Vec3[];
	/** World bounds. */
	min: Vec3;
	max: Vec3;
	size: Vec3;
	volume: number;
	/** At least one side is (next to) nothing: a sheet, not a box. */
	plane: boolean;
	/** Drawn over another cube, like the hat layer of the player. */
	overlay: boolean;
	/** Closed and without see-through pixels, so it hides what is inside. */
	opaque: boolean;
	faces: FaceFacts[];
}
/** Colours of the visible part of the model. */
export interface Used {
	texture: Texture;
	/** rgb to number of bitmap pixels, each pixel counted once however many faces show it. */
	colours: Map<number, number>;
	pixels: number;
	soft: number;
	faces: FaceFacts[];
}

export interface Facts {
	snapshot: Snapshot;
	target?: TargetId;
	profile?: TargetProfile;
	/** What the thing is, as far as budgets and habits go. */
	kind: 'entity' | 'block' | 'item';
	brief?: Brief;
	stage: StageId;
	cubes: CubeFacts[];
	byCube: Map<Ref, CubeFacts>;
	bones: Map<Ref, Bone>;
	/** Cubes per bone, without those of its child bones. */
	inBone: Map<Ref | null, CubeFacts[]>;
	min: Vec3;
	max: Vec3;
	/** Faces with pixels of which something can be seen. */
	painted: FaceFacts[];
	used: Used[];
	limit(name: string): number | boolean | undefined;
	colour(rgb: number): Colour;
}

const PLANE = 0.05;

export function gatherFacts(snapshot: Snapshot, options: { target?: TargetId; brief?: Brief; stage: StageId }): Facts {
	const target = options.target ?? snapshot.meta.target;
	const profile = target && TARGETS[target];
	const brief = options.brief ?? snapshot.meta.brief;
	const transforms = boneTransforms(snapshot);
	const textures = toRefMap(snapshot.textures);
	const hiddenBones = new Set(snapshot.bones.filter((bone) => !bone.export).map((bone) => bone.ref));

	const cubes = snapshot.cubes.filter((cube) => cube.export && cube.visible && !(cube.parent && hiddenBones.has(cube.parent))).map((cube): CubeFacts => {
		const matrix = cubeTransform(snapshot, cube, transforms);
		const corners = cubeCorners(cube, matrix);
		const size = cube.to.map((v, i) => Math.abs(v - cube.from[i])) as Vec3;
		const facts: CubeFacts = {
			cube, ref: cube.ref, matrix, inverse: invert(matrix), corners, size,
			min: [0, 1, 2].map((i) => Math.min(...corners.map((c) => c[i]))) as Vec3,
			max: [0, 1, 2].map((i) => Math.max(...corners.map((c) => c[i]))) as Vec3,
			volume: size[0] * size[1] * size[2],
			plane: size.some((side) => side + cube.inflate * 2 < PLANE || side === 0),
			overlay: false, opaque: true, faces: [],
		};
		for (const face of FACES) {
			const data = cube.faces[face];
			if (!data.enabled) continue;
			const dims = faceSize(cube, face);
			if (dims[0] === 0 || dims[1] === 0) continue;
			const worldCorners = faceCorners(cube, face, matrix);
			const texture = data.texture ? textures.get(data.texture) : undefined;
			const entry: FaceFacts = { cube: facts, face, data, size: dims, area: dims[0] * dims[1], corners: worldCorners, normal: normalOf(face, matrix), texture, density: [0, 0], exposed: 1 };
			if (texture) {
				const [sx, sy] = pixelScale(texture);
				let across = Math.abs(data.uv[2] - data.uv[0]) * sx, down = Math.abs(data.uv[3] - data.uv[1]) * sy;
				if (data.rotation % 180) [across, down] = [Math.abs(data.uv[3] - data.uv[1]) * sy, Math.abs(data.uv[2] - data.uv[0]) * sx];
				entry.density = [across / dims[0], down / dims[1]];
				const pixels = snapshot.pixels?.[texture.ref];
				if (pixels) entry.grid = readGrid(texture, pixels, data, across, down);
			}
			facts.faces.push(entry);
		}
		facts.opaque = !facts.plane && facts.faces.length === 6 && facts.faces.every((f) => !f.grid || f.grid.rgb.every((v) => v >= 0));
		return facts;
	});
	const byCube = new Map(cubes.map((cube) => [cube.ref, cube]));
	const inBone = new Map<Ref | null, CubeFacts[]>();
	for (const cube of cubes) {
		const list = inBone.get(cube.cube.parent);
		if (list) list.push(cube);
		else inBone.set(cube.cube.parent, [cube]);
	}
	for (const cube of cubes) {
		cube.overlay = cube.cube.inflate > 0 && cubes.some((other) => other !== cube && other.cube.inflate < cube.cube.inflate && encloses(cube, other));
	}
	for (const cube of cubes) for (const face of cube.faces) face.exposed = expose(face, cubes);

	const painted = cubes.flatMap((cube) => cube.faces).filter((face) => face.grid && face.exposed > 0 && face.grid.rgb.some((v) => v >= 0));
	const min = [0, 1, 2].map((i) => Math.min(...cubes.map((c) => c.min[i]))) as Vec3;
	const max = [0, 1, 2].map((i) => Math.max(...cubes.map((c) => c.max[i]))) as Vec3;
	const kind = target ? (target.startsWith('java_block') || target === 'geckolib4.block' ? 'block' : target === 'geckolib4.item' ? 'item' : 'entity') : snapshot.project.format === 'java_block' ? 'block' : 'entity';
	return {
		snapshot, target, profile, kind, brief, stage: options.stage, cubes, byCube, bones: toRefMap(snapshot.bones), inBone, min, max, painted,
		used: collectUsed(snapshot, painted), limit: (name) => brief?.limits?.[name], colour,
	};
}

/** Bitmap pixels per UV unit. A picture that is taller than its UV space is a film strip: the frames have square pixels. */
export function pixelScale(texture: Texture): Vec2 {
	const sx = texture.width / texture.uvWidth, sy = texture.height / texture.uvHeight;
	return texture.height > texture.width && sy > sx && Number.isInteger(sy / sx) ? [sx, sx] : [sx, sy];
}

function readGrid(texture: Texture, pixels: Uint8Array, data: CubeFaceData, across: number, down: number): Grid {
	const w = Math.min(512, Math.max(1, Math.round(across))), h = Math.min(512, Math.max(1, Math.round(down)));
	const [sx, sy] = pixelScale(texture);
	const grid: Grid = { w, h, rgb: new Int32Array(w * h).fill(-1), alpha: new Uint8Array(w * h), seen: new Uint8Array(w * h).fill(1), at: new Int32Array(w * h).fill(-1) };
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const [u, v] = faceToUv(data, (x + 0.5) / w, (y + 0.5) / h);
			const px = Math.floor(u * sx), py = Math.floor(v * sy);
			if (px < 0 || py < 0 || px >= texture.width || py >= texture.height) continue;
			const i = y * w + x, at = py * texture.width + px;
			grid.at[i] = at;
			grid.alpha[i] = pixels[at * 4 + 3];
			if (grid.alpha[i]) grid.rgb[i] = (pixels[at * 4] << 16) | (pixels[at * 4 + 1] << 8) | pixels[at * 4 + 2];
		}
	}
	return grid;
}

/** Not even a sliver of the face shows. `exposed` looks once per pixel, which misses a ledge of half a pixel. */
export function buried(face: FaceFacts, cubes: CubeFacts[]): boolean {
	const near = cubes.filter((other) => other !== face.cube && other.opaque && other.min.every((v, i) => v <= Math.max(...face.corners.map((c) => c[i])) + 0.05) && other.max.every((v, i) => v >= Math.min(...face.corners.map((c) => c[i])) - 0.05));
	const [w, h] = face.size.map((side) => Math.min(128, Math.ceil(side * 5) + 1));
	// Points on the rim itself belong to both neighbours, so the outermost ones sit a hair inside.
	const spot = (i: number, n: number, side: number) => Math.min(1 - 0.02 / side, Math.max(0.02 / side, i / (n - 1)));
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const point = pointOn(face, spot(x, w, face.size[0]), spot(y, h, face.size[1]), 0.01);
		if (!near.some((other) => contains(other, point))) return false;
	}
	return true;
}
function expose(face: FaceFacts, cubes: CubeFacts[]): number {
	const lo = [0, 1, 2].map((i) => Math.min(...face.corners.map((c) => c[i])) - 0.05), hi = [0, 1, 2].map((i) => Math.max(...face.corners.map((c) => c[i])) + 0.05);
	const near = cubes.filter((other) => other !== face.cube && other.opaque && other.min.every((v, i) => v <= hi[i]) && other.max.every((v, i) => v >= lo[i]));
	if (!near.length) return 1;
	const w = face.grid?.w ?? Math.min(32, Math.max(1, Math.ceil(face.size[0]))), h = face.grid?.h ?? Math.min(32, Math.max(1, Math.ceil(face.size[1])));
	let open = 0;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const point = pointOn(face, (x + 0.5) / w, (y + 0.5) / h, 0.03);
			const covered = near.some((other) => contains(other, point));
			if (!covered) open++;
			else if (face.grid) face.grid.seen[y * w + x] = 0;
		}
	}
	return open / (w * h);
}

function collectUsed(snapshot: Snapshot, painted: FaceFacts[]): Used[] {
	const out: Used[] = [];
	for (const texture of snapshot.textures) {
		const faces = painted.filter((face) => face.texture === texture);
		if (!faces.length) continue;
		const done = new Set<number>();
		const colours = new Map<number, number>();
		let soft = 0;
		for (const { grid } of faces) {
			for (let i = 0; i < grid!.rgb.length; i++) {
				if (!grid!.seen[i] || grid!.rgb[i] < 0 || done.has(grid!.at[i])) continue;
				done.add(grid!.at[i]);
				colours.set(grid!.rgb[i], (colours.get(grid!.rgb[i]) ?? 0) + 1);
				if (grid!.alpha[i] < 255) soft++;
			}
		}
		if (done.size) out.push({ texture, colours, pixels: done.size, soft, faces });
	}
	return out;
}

/** World position on a face. `s` right, `t` down, both 0..1; `out` lifts it off the surface. */
export function pointOn(face: FaceFacts, s: number, t: number, out = 0): Vec3 {
	const [a, b, , d] = face.corners;
	return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * s + (d[i] - a[i]) * t + face.normal[i] * out) as Vec3;
}
/** Is a world point inside the cube? `grow` widens the cube. */
export function contains(cube: CubeFacts, point: Vec3, grow = 0): boolean {
	const p = apply(cube.inverse, point), more = cube.cube.inflate + grow;
	for (let i = 0; i < 3; i++) if (p[i] < Math.min(cube.cube.from[i], cube.cube.to[i]) - more || p[i] > Math.max(cube.cube.from[i], cube.cube.to[i]) + more) return false;
	return true;
}
function encloses(outer: CubeFacts, inner: CubeFacts): boolean {
	return inner.corners.every((corner) => contains(outer, corner, 0.01));
}

const DIRECTION: Record<FaceName, Vec3> = { north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
function normalOf(face: FaceName, m: Matrix): Vec3 {
	const [x, y, z] = DIRECTION[face];
	return unit([m[0] * x + m[1] * y + m[2] * z, m[4] * x + m[5] * y + m[6] * z, m[8] * x + m[9] * y + m[10] * z]);
}
export function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
export function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function unit(a: Vec3): Vec3 {
	const length = Math.hypot(...a) || 1;
	return [a[0] / length, a[1] / length, a[2] / length];
}
/** Inverse of an affine transform. A bone scaled to nothing gives the zero matrix. */
export function invert(m: Matrix): Matrix {
	const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m;
	const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
	if (Math.abs(det) < 1e-9) return [0, 0, 0, 1e9, 0, 0, 0, 1e9, 0, 0, 0, 1e9];
	const k = 1 / det;
	const r = [(e * i - f * h) * k, (c * h - b * i) * k, (b * f - c * e) * k, (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k, (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k];
	return [r[0], r[1], r[2], -(r[0] * tx + r[1] * ty + r[2] * tz), r[3], r[4], r[5], -(r[3] * tx + r[4] * ty + r[5] * tz), r[6], r[7], r[8], -(r[6] * tx + r[7] * ty + r[8] * tz)];
}
