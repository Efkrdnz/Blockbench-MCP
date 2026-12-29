import { boneTransforms, cubeTransform, faceCorners, FACES, faceToUv, makeRef, type Cube, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { bone, cube, id, model } from '../../../../contract/fixtures/build.ts';
import { applied, block, mob } from '../../modeling/test/help.ts';
import { z } from '../../../core/api.ts';
import { planDraw } from '../plan.ts';
import { drawInput } from '../schema.ts';

export { block, bone, cube, id, model };
/** A creature for GeckoLib: single planes may have per-face UV. */
export const gecko = (parts: Partial<Snapshot> = {}): Snapshot => {
	const m = mob(parts);
	return { ...m, project: { ...m.project, optionalBoxUv: true } };
};
/** The game's own entities: box UV for everything. */
export const vanilla = (parts: Partial<Snapshot> = {}): Snapshot => {
	const m = mob(parts);
	return { ...m, project: { ...m.project, format: 'modded_entity' }, meta: { ...m.meta, target: 'vanilla_entity.1_21_1' } };
};

export type Ask = z.input<z.ZodObject<typeof drawInput>>;
export const parse = (input: Omit<Ask, 'label'>) => z.strictObject(drawInput).parse({ label: 'test', ...input });

/** Does to a snapshot what the plugin does to Blockbench. */
export function drawn(snapshot: Snapshot, input: Omit<Ask, 'label'>) {
	const plan = planDraw(snapshot, parse(input)), { sketch } = plan;
	const base = structuredClone({ ...snapshot, pixels: undefined });
	const pixels = new Map(Object.entries(snapshot.pixels ?? {}).map(([ref, data]) => [ref, data.slice()]));
	const [width, height] = sketch.size ?? [snapshot.project.uvWidth, snapshot.project.uvHeight];
	for (const texture of base.textures) {
		const fine = texture.width / texture.uvWidth, before = pixels.get(texture.ref) ?? new Uint8Array(texture.width * texture.height * 4), after = new Uint8Array(width * height * fine * fine * 4);
		for (let y = 0; y < texture.height; y++) after.set(before.subarray(y * texture.width * 4, (y + 1) * texture.width * 4), y * width * fine * 4);
		pixels.set(texture.ref, after);
		Object.assign(texture, { width: width * fine, height: height * fine, uvWidth: width, uvHeight: height });
	}
	const { create, uuid } = sketch.texture;
	if (create) {
		const ref = makeRef(create.name, uuid);
		base.textures.push({ kind: 'texture', ref, uuid, name: create.name, width, height, uvWidth: width, uvHeight: height, renderMode: 'default', hash: '' });
		pixels.set(ref, new Uint8Array(width * height * 4));
	}
	Object.assign(base.project, { uvWidth: width, uvHeight: height });
	const texture = base.textures.find((t) => t.uuid === uuid)!, data = pixels.get(texture.ref)!, fine = texture.width / width;
	for (const { x, y, w, h, rgba } of sketch.patches) {
		const patch = Buffer.from(rgba, 'base64');
		for (let row = 0; row < h * fine; row++) for (let col = 0; col < w * fine; col++) {
			const from = (Math.floor(row / fine) * w + Math.floor(col / fine)) * 4;
			data.set(patch.subarray(from, from + 4), ((y * fine + row) * texture.width + x * fine + col) * 4);
		}
	}
	const refs = new Map([...base.bones, ...base.cubes].map((n) => [n.ref, n.uuid]));
	const order = new Map<string | null, string[]>();
	for (const n of [...base.bones, ...base.cubes].sort((a, b) => a.index - b.index)) order.set(n.parent && refs.get(n.parent)!, [...(order.get(n.parent && refs.get(n.parent)!) ?? []), n.uuid]);
	for (const { uuid, parent } of sketch.create) order.set(parent, [...(order.get(parent) ?? []), uuid]);
	const after = applied(base, { ...sketch, shift: [], order: [...order].map(([parent, children]) => ({ parent, children })) });
	after.pixels = Object.fromEntries(pixels);
	return { ...plan, text: plan.lines.join('\n'), after };
}

/** World position of the middle of every painted pixel of a face, with its colour. */
export function painted(snapshot: Snapshot, cube: Cube, face: FaceName): { at: Vec3; color: string }[] {
	const data = cube.faces[face], texture = snapshot.textures.find((t) => t.ref === data.texture);
	if (!data.enabled || !texture) return [];
	const [x, y, z] = cube.to.map((v, i) => Math.round(v - cube.from[i]));
	const [w, h] = face === 'up' || face === 'down' ? [x, z] : face === 'north' || face === 'south' ? [x, y] : [z, y];
	const corners = faceCorners(cube, face, cubeTransform(snapshot, cube, boneTransforms(snapshot)));
	const out: { at: Vec3; color: string }[] = [], pixels = snapshot.pixels![texture.ref];
	for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
		const [s, t] = [(col + 0.5) / w, (row + 0.5) / h], [u, v] = faceToUv(data, s, t);
		const i = (Math.floor((v * texture.height) / texture.uvHeight) * texture.width + Math.floor((u * texture.width) / texture.uvWidth)) * 4;
		if (!pixels[i + 3]) continue;
		const [a, b, , d] = corners;
		out.push({ at: a.map((n, k) => n + (b[k] - n) * s + (d[k] - n) * t) as Vec3, color: pixels.subarray(i, i + 3).join() });
	}
	return out;
}
export const everything = (snapshot: Snapshot) => snapshot.cubes.flatMap((cube) => FACES.map((face) => ({ cube, face, pixels: painted(snapshot, cube, face) })).filter(({ pixels }) => pixels.length));
