import { makeRef, type Ref } from '@bbmcp/contract';

/** Triangles of an element that is not a cube, in editor coordinates (bone rotations not applied). */
export interface MeshData {
	ref: Ref;
	parent: Ref | null;
	name: string;
	position: number[];
	uv: number[];
	texture: (Ref | null)[];
}

const round = (value: number) => Math.round(value * 1e4) / 1e4;

/** Reads what Blockbench has built for the 3D view. Locators and other elements without a surface are left out. */
export function meshesOf(): MeshData[] {
	const out: MeshData[] = [];
	const textureOf = new Map<unknown, Ref>();
	for (const texture of Texture.all) {
		textureOf.set((texture as any).getMaterial?.(), makeRef(texture.name, texture.uuid));
		textureOf.set((Project as any).materials?.[texture.uuid], makeRef(texture.name, texture.uuid));
	}
	textureOf.delete(undefined);
	for (const element of Outliner.elements as any[]) {
		if (element instanceof (Cube as any)) continue;
		const { mesh } = element;
		const positions = mesh?.isMesh && mesh.geometry?.attributes?.position;
		if (!positions?.count || !['mesh', 'texture_mesh', 'billboard'].includes(element.type)) continue;
		const { index, groups, attributes } = mesh.geometry;
		const bone = element.parent && element.parent !== 'root' ? element.parent : null;
		const pivot = bone && Format.bone_rig ? bone.origin : [0, 0, 0];
		mesh.updateMatrix();
		const data: MeshData = { ref: makeRef(element.name, element.uuid), parent: bone ? makeRef(bone.name, bone.uuid) : null, name: element.name, position: [], uv: [], texture: [] };
		const total = index ? index.count : positions.count;
		const parts = Array.isArray(mesh.material) && groups.length ? groups : [{ start: 0, count: total, materialIndex: 0 }];
		const point = new THREE.Vector3();
		for (const part of parts) {
			const material = Array.isArray(mesh.material) ? mesh.material[part.materialIndex] : mesh.material;
			const end = Math.min(total, part.start + part.count);
			for (let i = part.start; i + 2 < end; i += 3) {
				for (let k = 0; k < 3; k++) {
					const at = index ? index.getX(i + k) : i + k;
					point.fromBufferAttribute(positions, at).applyMatrix4(mesh.matrix);
					data.position.push(round(point.x + pivot[0]), round(point.y + pivot[1]), round(point.z + pivot[2]));
					data.uv.push(attributes.uv ? round(attributes.uv.getX(at)) : 0, attributes.uv ? round(1 - attributes.uv.getY(at)) : 0);
				}
				data.texture.push(textureOf.get(material) ?? null);
			}
		}
		if (data.texture.length) out.push(data);
	}
	return out;
}
