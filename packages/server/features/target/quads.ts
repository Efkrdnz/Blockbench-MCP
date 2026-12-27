import { apply, boneTransforms, cubeTransform, FACES, faceCorners, faceToUv, type Bone, type Cube, type Ref, type Snapshot, type Vec2, type Vec3 } from '@bbmcp/contract';

/**
 * The common ground of all formats: what ends up on the screen. Every exported file is read the way the game reads it
 * and turned into textured quads, then compared with the quads of the model in Blockbench. How a format stores bones,
 * flips axes or lays out box UV does not matter here, only whether the same picture sits in the same place.
 */
export interface Corner {
	/** Blockbench coordinates in pixels. */
	at: Vec3;
	/** 0..1 across the texture. */
	uv: Vec2;
}
export interface Quad {
	corners: [Corner, Corner, Corner, Corner];
	/** Only for formats with several textures. */
	texture?: string;
	/** For messages. */
	label: string;
}

/** Cubes that an exporter writes: switched on, and inside bones that are switched on. */
export function exportedCubes(snapshot: Snapshot): Cube[] {
	const bones = new Map(snapshot.bones.map((bone) => [bone.ref, bone]));
	const on = (ref: Ref | null): boolean => {
		const bone = ref ? bones.get(ref) : undefined;
		return !bone || (bone.export && on(bone.parent));
	};
	return snapshot.cubes.filter((cube) => cube.export && on(cube.parent));
}

export function snapshotQuads(snapshot: Snapshot): Quad[] {
	const bones = boneTransforms(snapshot);
	const { uvWidth, uvHeight } = snapshot.project;
	const several = !snapshot.project.singleTexture;
	return exportedCubes(snapshot).flatMap((cube) => {
		const transform = cubeTransform(snapshot, cube, bones);
		return FACES.filter((face) => cube.boxUv || cube.faces[face].enabled).map((face): Quad => {
			const data = cube.faces[face];
			const [topLeft, topRight, bottomRight, bottomLeft] = faceCorners(cube, face, transform);
			const corner = (at: Vec3, s: number, t: number): Corner => {
				const [u, v] = faceToUv(data, s, t);
				return { at, uv: [u / uvWidth, v / uvHeight] };
			};
			const quad: Quad = { corners: [corner(topLeft, 0, 0), corner(topRight, 1, 0), corner(bottomRight, 1, 1), corner(bottomLeft, 0, 1)], label: `${cube.ref} ${face}` };
			if (several) quad.texture = data.texture ?? 'missing';
			return quad;
		});
	});
}

/** Where a bone turns, and which way its x and y point: three points in Blockbench coordinates. */
export type BoneFrame = [pivot: Vec3, alongX: Vec3, alongY: Vec3];

export function compareBones(snapshot: Snapshot, file: Map<string, BoneFrame>): string[] {
	const transforms = boneTransforms(snapshot);
	const parents = new Map(snapshot.bones.map((bone) => [bone.ref, bone]));
	const exported = (bone: Bone): boolean => bone.export && (!bone.parent || exported(parents.get(bone.parent)!));
	return snapshot.bones.filter(exported).flatMap((bone) => {
		const frame = file.get(bone.name);
		if (!frame) return [`${bone.ref}: this bone is missing in the file`];
		const matrix = transforms.get(bone.ref)!;
		const [x, y, z] = bone.pivot;
		const own: BoneFrame = [apply(matrix, [x, y, z]), apply(matrix, [x + 1, y, z]), apply(matrix, [x, y + 1, z])];
		return own.every((point, i) => distance(point, frame[i]) <= TOLERANCE.position) ? [] : [`${bone.ref}: its pivot or rotation is another one in the file`];
	});
}

export function transformQuad(quad: Quad, matrix: Parameters<typeof apply>[0]): Quad {
	return { ...quad, corners: quad.corners.map(({ at, uv }) => ({ at: apply(matrix, at), uv })) as Quad['corners'] };
}

const distance = (a: readonly number[], b: readonly number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const centre = (quad: Quad): Vec3 => [0, 1, 2].map((axis) => quad.corners.reduce((sum, corner) => sum + corner.at[axis], 0) / 4) as Vec3;

function area({ corners: [a, b, , d] }: Quad): number {
	const [u, v] = [b, d].map((corner) => corner.at.map((value, i) => value - a.at[i]));
	return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
}

export interface Tolerance {
	/** Pixels. */
	position: number;
	/** Fraction of the texture. */
	uv: number;
}
export const TOLERANCE: Tolerance = { position: 0.01, uv: 0.0005 };

/** Same four corners, whichever comes first and whichever way round. */
function fits(a: Quad, b: Quad, tolerance: Tolerance, withUv: boolean): boolean {
	const free = [...b.corners];
	return a.corners.every((corner) => {
		const hit = free.findIndex((other) => distance(corner.at, other.at) <= tolerance.position && (!withUv || distance(corner.uv, other.uv) <= tolerance.uv));
		if (hit < 0) return false;
		free.splice(hit, 1);
		return true;
	});
}

export interface Comparison {
	/** Faces in the model that can be seen. */
	expected: number;
	/** One line per difference, written for people. */
	differences: string[];
}

export function compareQuads(model: Quad[], file: Quad[], tolerance: Tolerance = TOLERANCE): Comparison {
	// Side faces of flat planes have no area. Some formats write them, some do not.
	const seen = (quads: Quad[]) => quads.filter((quad) => area(quad) > 1e-4).map((quad) => ({ quad, at: centre(quad) }));
	const expected = seen(model), left = seen(file);
	const take = (wanted: { quad: Quad; at: Vec3 }, withUv: boolean) => {
		const hit = left.findIndex((other) => distance(wanted.at, other.at) <= tolerance.position && wanted.quad.texture === other.quad.texture && fits(wanted.quad, other.quad, tolerance, withUv));
		return hit < 0 ? undefined : left.splice(hit, 1)[0];
	};
	const unmatched = expected.filter((wanted) => !take(wanted, true));
	const differences = unmatched.map((wanted) =>
		take(wanted, false) ? `${wanted.quad.label}: right place, wrong part of the texture` : `${wanted.quad.label}: missing or in another place`,
	);
	differences.push(...left.map((extra) => `${extra.quad.label} in the file has no counterpart in the model`));
	return { expected: expected.length, differences };
}
