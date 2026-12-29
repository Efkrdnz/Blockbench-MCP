import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { FACES, makeRef, type Bone, type Cube, type Snapshot, type TargetId, type Vec3 } from '@bbmcp/contract';

/**
 * Shapes out of .geo.json files, without Blockbench and without pictures: enough for the geometry rules. Local use only,
 * nothing of a file may be committed.
 */
export function geoFiles(folder: string): string[] {
	const seen = new Set<string>();
	return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.geo.json') && !/(^|[\\/])build[\\/]/.test(f) && !seen.has(basename(f)) && !!seen.add(basename(f))).sort().map((f) => join(folder, f));
}
export function readGeo(path: string, target: TargetId = 'geckolib4.entity'): Snapshot | null {
	const geometry = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))['minecraft:geometry']?.[0];
	if (!geometry?.bones) return null;
	let n = 0;
	const id = () => `${(++n).toString(16).padStart(6, '0')}00-0000-4000-8000-000000000000`;
	const v3 = (v: unknown): Vec3 => (Array.isArray(v) ? (v.map((x) => Number(x) || 0) as Vec3) : [0, 0, 0]);
	// The file looks at the model from behind: x and the turns around x and y are the other way round.
	const flip = (v: unknown): Vec3 => { const [x, y, z] = v3(v); return [-x || 0, y, z]; }, turn = (v: unknown): Vec3 => { const [x, y, z] = v3(v); return [-x || 0, -y || 0, z]; };
	const refs = new Map<string, string>(), bones: Bone[] = [], cubes: Cube[] = [];
	geometry.bones.forEach((bone: any, index: number) => {
		const uuid = id(), ref = makeRef(bone.name, uuid);
		refs.set(bone.name, ref);
		bones.push({ kind: 'bone', ref, uuid, name: bone.name, parent: bone.parent ?? null, index, pivot: flip(bone.pivot), rotation: turn(bone.rotation), visible: true, export: true });
		(bone.cubes ?? []).forEach((cube: any, i: number) => {
			const [ox, oy, oz] = v3(cube.origin), [w, h, d] = v3(cube.size), own = id(), name = `${bone.name}_${i + 1}`;
			const face = () => ({ uv: [0, 0, 1, 1] as [number, number, number, number], texture: null, rotation: 0 as const, enabled: true });
			cubes.push({
				kind: 'cube', ref: makeRef(name, own), uuid: own, name, parent: ref, index: i, from: [-(ox + w), oy, oz], to: [-ox, oy + h, oz + d], origin: cube.pivot ? flip(cube.pivot) : [0, 0, 0],
				rotation: turn(cube.rotation), inflate: cube.inflate ?? bone.inflate ?? 0, boxUv: Array.isArray(cube.uv), uvOffset: [0, 0], mirrorUv: false, shade: true, visible: true, export: true,
				faces: Object.fromEntries(FACES.map((f) => [f, face()])) as Cube['faces'],
			});
		});
	});
	for (const bone of bones) bone.parent = bone.parent ? (refs.get(bone.parent) ?? null) : null;
	const { texture_width: uvWidth = 64, texture_height: uvHeight = 64 } = geometry.description ?? {};
	return {
		epoch: 'e', rev: 0, meta: { v: 1, target }, bones, cubes, others: [], textures: [], animations: [],
		project: { kind: 'project', ref: 'p~000000', uuid: id(), name: basename(path, '.geo.json'), format: 'geckolib_model', boxUv: true, optionalBoxUv: false, singleTexture: true, boneRig: true, animated: true, uvWidth, uvHeight, eulerOrder: 'ZYX', saved: true },
	};
}
