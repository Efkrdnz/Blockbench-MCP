/** Two plain bodies to move: a fox on four legs with a three-part tail, and a brute with arms and knees. Input for bb_build. */
type Vec3 = [number, number, number];
type Bone = { name: string; parent?: string; pivot: Vec3; rotation?: Vec3 };
type Cube = { name: string; bone: string; from: Vec3; size: Vec3; uv?: [number, number] };
const pair = <T>(make: (side: 'left' | 'right', k: 1 | -1) => T[]) => [...make('left', -1), ...make('right', 1)];
/** Lowest corner of a box of width `w` whose middle is at x. */
const box = (x: number, w: number) => x - w / 2;

export const FOX: { label: string; bones: Bone[]; cubes: Cube[] } = {
	label: 'fox',
	bones: [
		{ name: 'root', pivot: [0, 0, 0] },
		{ name: 'body', parent: 'root', pivot: [0, 9, 4] },
		{ name: 'chest', parent: 'body', pivot: [0, 9, -1] },
		{ name: 'head', parent: 'chest', pivot: [0, 11, -6] },
		{ name: 'jaw', parent: 'head', pivot: [0, 9.5, -8] },
		...pair<Bone>((side, k) => [
			{ name: `${side}_ear`, parent: 'head', pivot: [2 * k, 14, -8] },
			{ name: `${side}_front_leg`, parent: 'chest', pivot: [2 * k, 7, -4] },
			{ name: `${side}_back_leg`, parent: 'body', pivot: [2 * k, 7, 6] },
		]),
		{ name: 'tail1', parent: 'body', pivot: [0, 10, 8], rotation: [-20, 0, 0] },
		{ name: 'tail2', parent: 'tail1', pivot: [0, 10, 12] },
		{ name: 'tail3', parent: 'tail2', pivot: [0, 10, 16] },
	],
	cubes: [
		{ name: 'rump', bone: 'body', from: [-3, 6, 0], size: [6, 6, 8], uv: [0, 0] },
		{ name: 'ribs', bone: 'chest', from: [-3.5, 5, -7], size: [7, 7, 7], uv: [0, 14] },
		{ name: 'skull', bone: 'head', from: [-3, 9, -12], size: [6, 5, 6], uv: [28, 0] },
		{ name: 'snout', bone: 'head', from: [-1, 9.5, -15], size: [2, 2, 3], uv: [28, 11] },
		{ name: 'jaw', bone: 'jaw', from: [-1, 8.5, -14.5], size: [2, 1, 6], uv: [28, 16] },
		...pair<Cube>((side, k) => [
			{ name: `${side}_ear`, bone: `${side}_ear`, from: [box(2 * k, 2), 14, -8.5], size: [2, 3, 1], uv: [52, 0] },
			{ name: `${side}_front_leg`, bone: `${side}_front_leg`, from: [box(2 * k, 2), 0, -5], size: [2, 8, 2], uv: [44, 16] },
			{ name: `${side}_back_leg`, bone: `${side}_back_leg`, from: [box(2 * k, 2), 0, 5], size: [2, 8, 2], uv: [44, 16] },
		]),
		{ name: 'tail1', bone: 'tail1', from: [-1, 9, 8], size: [2, 2, 4], uv: [0, 28] },
		{ name: 'tail2', bone: 'tail2', from: [-1.5, 8.5, 12], size: [3, 3, 4], uv: [12, 28] },
		{ name: 'tail3', bone: 'tail3', from: [-1, 9, 16], size: [2, 2, 3], uv: [26, 28] },
	],
};

export const BRUTE: typeof FOX = {
	label: 'brute',
	bones: [
		{ name: 'root', pivot: [0, 0, 0] },
		{ name: 'hips', parent: 'root', pivot: [0, 13, 0] },
		{ name: 'chest', parent: 'hips', pivot: [0, 16, 0] },
		{ name: 'head', parent: 'chest', pivot: [0, 26, -1] },
		...pair<Bone>((side, k) => [
			{ name: `${side}_arm`, parent: 'chest', pivot: [7.5 * k, 24, 0] },
			{ name: `${side}_forearm`, parent: `${side}_arm`, pivot: [7.5 * k, 17, 0] },
			{ name: `${side}_leg`, parent: 'hips', pivot: [3 * k, 13, 0] },
			{ name: `${side}_shin`, parent: `${side}_leg`, pivot: [3 * k, 7, 0] },
		]),
		{ name: 'cloth1', parent: 'hips', pivot: [0, 13, 3] },
		{ name: 'cloth2', parent: 'cloth1', pivot: [0, 9, 3] },
	],
	cubes: [
		{ name: 'hips', bone: 'hips', from: [-5, 12, -3], size: [10, 4, 6], uv: [0, 0] },
		{ name: 'chest', bone: 'chest', from: [-6, 16, -4], size: [12, 10, 8], uv: [0, 10] },
		{ name: 'head', bone: 'head', from: [-3, 26, -5], size: [6, 6, 6], uv: [40, 0] },
		{ name: 'brow', bone: 'head', from: [-3, 29, -6], size: [6, 2, 1], uv: [64, 0] },
		...pair<Cube>((side, k) => [
			{ name: `${side}_arm`, bone: `${side}_arm`, from: [box(7.5 * k, 3), 17, -2], size: [3, 9, 4], uv: [40, 12] },
			{ name: `${side}_forearm`, bone: `${side}_forearm`, from: [box(7.5 * k, 4), 8, -2.5], size: [4, 9, 5], uv: [54, 12] },
			{ name: `${side}_leg`, bone: `${side}_leg`, from: [box(3 * k, 4), 6, -2], size: [4, 7, 4], uv: [0, 28] },
			{ name: `${side}_shin`, bone: `${side}_shin`, from: [box(3 * k, 4), 0, -2.5], size: [4, 7, 5], uv: [16, 28] },
		]),
		{ name: 'cloth1', bone: 'cloth1', from: [-3, 9, 3], size: [6, 4, 1], uv: [40, 28] },
		{ name: 'cloth2', bone: 'cloth2', from: [-3, 5, 3], size: [6, 4, 1], uv: [40, 33] },
	],
};
