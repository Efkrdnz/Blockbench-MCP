import { apply, multiply, rotation, ToolError, translation, type FaceName, type Matrix, type Vec2, type Vec3 } from '@bbmcp/contract';
import { transformQuad, type BoneFrame, type Quad } from './quads.ts';

/** Reads a .geo.json the way GeckoLib 4 does on 1.20.1 and 1.21.1. */
export interface GeoJson {
	format_version: string;
	'minecraft:geometry': {
		description: { identifier: string; texture_width: number; texture_height: number; [key: string]: unknown };
		bones?: GeoBone[];
	}[];
}
interface GeoBone {
	name: string;
	parent?: string;
	pivot?: Vec3;
	rotation?: Vec3;
	inflate?: number;
	mirror?: boolean;
	cubes?: GeoCube[];
	[key: string]: unknown;
}
interface GeoCube {
	origin: Vec3;
	size: Vec3;
	pivot?: Vec3;
	rotation?: Vec3;
	inflate?: number;
	mirror?: boolean;
	uv: Vec2 | Partial<Record<FaceName, { uv: Vec2; uv_size: Vec2; uv_rotation?: number }>>;
}

const refuse = (what: string) => new ToolError('TARGET_LIMIT', `GeckoLib would not load the exported model: ${what}.`);
const ZERO: Vec3 = [0, 0, 0];
const flip = ([x, y, z]: Vec3): Vec3 => [-x, y, z];
/** Files count two rotation axes the other way round than Blockbench. */
const turn = ([x, y, z]: Vec3): Vec3 => [-x, -y, z];
const around = (pivot: Vec3, angles: Vec3): Matrix => multiply(multiply(translation(pivot), rotation(angles)), translation(pivot.map((v) => -v) as Vec3));

/** Corner order of GeckoLib per side, as low/high end of each axis. */
const CORNERS: Record<FaceName, [number, number, number][]> = {
	west: [[0, 1, 1], [0, 1, 0], [0, 0, 0], [0, 0, 1]],
	east: [[1, 1, 0], [1, 1, 1], [1, 0, 1], [1, 0, 0]],
	north: [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]],
	south: [[1, 1, 1], [0, 1, 1], [0, 0, 1], [1, 0, 1]],
	up: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
	down: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
};

export function readGeo(file: GeoJson): { bones: Map<string, BoneFrame>; quads: Quad[] } {
	if (file.format_version !== '1.12.0') throw refuse(`its format version is ${file.format_version}, only 1.12.0 is supported on both versions`);
	const geometry = file['minecraft:geometry']?.[0];
	if (!geometry) throw refuse('it holds no geometry');
	const { texture_width: width, texture_height: height } = geometry.description;
	const bones = new Map<string, GeoBone>();
	for (const bone of geometry.bones ?? []) {
		if (!bone.name) throw refuse('a bone has no name');
		if (bones.has(bone.name)) throw refuse(`two bones are called "${bone.name}"`);
		bones.set(bone.name, bone);
	}
	const world = new Map<string, Matrix>();
	const place = (bone: GeoBone, depth = 0): Matrix => {
		const known = world.get(bone.name);
		if (known) return known;
		if (depth > bones.size) throw refuse(`bone "${bone.name}" is its own ancestor`);
		let matrix = around(flip(bone.pivot ?? ZERO), turn(bone.rotation ?? ZERO));
		if (bone.parent !== undefined) {
			const parent = bones.get(bone.parent);
			if (!parent) throw refuse(`bone "${bone.name}" hangs on "${bone.parent}", which is not in the file`);
			matrix = multiply(place(parent, depth + 1), matrix);
		}
		world.set(bone.name, matrix);
		return matrix;
	};
	const quads = [...bones.values()].flatMap((bone) =>
		(bone.cubes ?? []).flatMap((cube, index) => {
			let matrix = place(bone);
			if (cube.rotation?.some((v) => v !== 0)) matrix = multiply(matrix, around(flip(cube.pivot ?? ZERO), turn(cube.rotation)));
			return cubeQuads(cube, cube.inflate ?? bone.inflate ?? 0, `${bone.name} cube ${index}`).map((quad) => {
				quad.corners.forEach((corner) => (corner.uv = [corner.uv[0] / width, corner.uv[1] / height]));
				return transformQuad(quad, matrix);
			});
		}),
	);
	const frames = new Map([...bones.values()].map((bone): [string, BoneFrame] => {
		const matrix = place(bone);
		const [x, y, z] = flip(bone.pivot ?? ZERO);
		return [bone.name, [apply(matrix, [x, y, z]), apply(matrix, [x + 1, y, z]), apply(matrix, [x, y + 1, z])]];
	}));
	return { quads, bones: frames };
}

function cubeQuads(cube: GeoCube, inflate: number, label: string): Quad[] {
	const { origin, size } = cube;
	const low: Vec3 = [-(origin[0] + size[0]) - inflate, origin[1] - inflate, origin[2] - inflate];
	const high: Vec3 = [-origin[0] + inflate, origin[1] + size[1] + inflate, origin[2] + size[2] + inflate];
	const mirror = cube.mirror === true;
	const box = Array.isArray(cube.uv);
	return (Object.keys(CORNERS) as FaceName[]).flatMap((side): Quad[] => {
		let start: Vec2, extent: Vec2, turned = 0;
		if (box) [start, extent] = boxFace(side, cube.uv as Vec2, size.map(Math.floor) as Vec3);
		else {
			const face = (cube.uv as Record<FaceName, { uv: Vec2; uv_size: Vec2; uv_rotation?: number }>)[side];
			if (!face) return [];
			[start, extent, turned] = [face.uv, face.uv_size, (((face.uv_rotation ?? 0) % 360) + 360) % 360];
		}
		// Mirrored cubes swap the sides; per-face UV swaps top and bottom as well.
		const swap: Partial<Record<FaceName, FaceName>> = { west: 'east', east: 'west', ...(box ? {} : { up: 'down', down: 'up' }) };
		const corners = CORNERS[(mirror && swap[side]) || side];
		let [left, right] = [start[0] + extent[0], start[0]];
		if (mirror) [left, right] = [right, left];
		const [top, bottom] = [start[1], start[1] + extent[1]];
		const uvs: Vec2[] = [[left, top], [right, top], [right, bottom], [left, bottom]];
		return [{
			label: `${label} ${side}`,
			corners: corners.map((ends, i) => ({ at: ends.map((end, axis) => (end ? high : low)[axis]) as Vec3, uv: [...uvs[(i + turned / 90) % 4]] as Vec2 })) as Quad['corners'],
		}];
	});
}

function boxFace(side: FaceName, [u, v]: Vec2, [x, y, z]: Vec3): [Vec2, Vec2] {
	switch (side) {
		case 'west':
			return [[u + z + x, v + z], [z, y]];
		case 'east':
			return [[u, v + z], [z, y]];
		case 'north':
			return [[u + z, v + z], [x, y]];
		case 'south':
			return [[u + z + x + z, v + z], [x, y]];
		case 'up':
			return [[u + z, v], [x, z]];
		case 'down':
			return [[u + z + x, v + z], [x, -z]];
	}
}
