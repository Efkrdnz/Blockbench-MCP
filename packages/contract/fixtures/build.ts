import { makeRef, type Bone, type Cube, type Snapshot } from '../src/index.ts';

/** A readable uuid; its handle suffix is the number in hex. */
export const id = (n: number) => `${n.toString(16).padStart(6, '0')}00-0000-0000-0000-000000000000`;
/** Minimal parts for unit tests of rules and maths. */
export function bone(n: number, name: string, extra: Partial<Bone> = {}): Bone {
	return { kind: 'bone', ref: makeRef(name, id(n)), uuid: id(n), name, parent: null, index: n, pivot: [0, 0, 0], rotation: [0, 0, 0], visible: true, export: true, ...extra };
}
export function cube(n: number, name: string, extra: Partial<Cube> = {}): Cube {
	const face = () => ({ uv: [0, 0, 1, 1] as [number, number, number, number], texture: null, rotation: 0 as const, enabled: true });
	return {
		kind: 'cube', ref: makeRef(name, id(n)), uuid: id(n), name, parent: null, index: n, from: [0, 0, 0], to: [1, 1, 1], origin: [0, 0, 0], rotation: [0, 0, 0], inflate: 0,
		boxUv: false, uvOffset: [0, 0], mirrorUv: false, shade: true, visible: true, export: true,
		faces: { north: face(), east: face(), south: face(), west: face(), up: face(), down: face() }, ...extra,
	};
}
export function model(parts: Partial<Snapshot> = {}): Snapshot {
	return {
		epoch: 'e', rev: 0, meta: { v: 1 }, bones: [], cubes: [], others: [], textures: [], animations: [],
		project: { kind: 'project', ref: 'p~000001', uuid: id(1), name: 'p', format: 'free', boxUv: false, optionalBoxUv: true, singleTexture: false, boneRig: true, animated: true, uvWidth: 16, uvHeight: 16, eulerOrder: 'ZYX', saved: false },
		...parts,
	};
}
