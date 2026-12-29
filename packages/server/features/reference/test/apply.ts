import { makeRef, type Snapshot } from '@bbmcp/contract';
import type { Sketch } from '../../../../plugin/features/flat/wire.ts';
import { applied } from '../../modeling/test/help.ts';

/** Does to a snapshot what the plugin does to Blockbench. */
export function after(snapshot: Snapshot, sketch: Sketch): Snapshot {
	const base = structuredClone({ ...snapshot, pixels: undefined }) as Snapshot, [width, height] = sketch.size ?? [snapshot.project.uvWidth, snapshot.project.uvHeight];
	const pixels = new Map(Object.entries(snapshot.pixels ?? {}).map(([ref, data]) => {
		const { uvWidth, uvHeight } = snapshot.project, out = new Uint8Array(width * height * 4);
		for (let y = 0; y < uvHeight; y++) out.set(data.subarray(y * uvWidth * 4, (y + 1) * uvWidth * 4), y * width * 4);
		return [ref, out];
	}));
	for (const texture of base.textures) Object.assign(texture, { width, height, uvWidth: width, uvHeight: height });
	const { create, uuid } = sketch.texture;
	if (create) {
		const ref = makeRef(create.name, uuid);
		base.textures.push({ kind: 'texture', ref, uuid, name: create.name, width, height, uvWidth: width, uvHeight: height, renderMode: 'default', hash: '' });
		pixels.set(ref, new Uint8Array(width * height * 4));
	}
	Object.assign(base.project, { uvWidth: width, uvHeight: height });
	const data = pixels.get(base.textures.find((t) => t.uuid === uuid)!.ref)!;
	for (const { x, y, w, h, rgba } of sketch.patches) {
		const patch = Buffer.from(rgba, 'base64');
		for (let row = 0; row < h; row++) data.set(patch.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * width + x) * 4);
	}
	const refs = new Map([...base.bones, ...base.cubes].map((n) => [n.ref, n.uuid])), order = new Map<string | null, string[]>();
	for (const n of [...base.bones, ...base.cubes].sort((a, b) => a.index - b.index)) order.set(n.parent && refs.get(n.parent)!, [...(order.get(n.parent && refs.get(n.parent)!) ?? []), n.uuid]);
	for (const { uuid: id, parent } of sketch.create) order.set(parent, [...(order.get(parent) ?? []), id]);
	const gone = new Set(sketch.remove);
	const model = applied(base, { ...sketch, shift: [], order: [...order].map(([parent, children]) => ({ parent, children: children.filter((id) => !gone.has(id)) })) });
	model.pixels = Object.fromEntries(pixels);
	return model;
}
