import { makeRef, type Snapshot } from '@bbmcp/contract';
import type { Sketch } from '../../../../plugin/features/flat/wire.ts';
import { applied } from '../../modeling/test/help.ts';

/** Does to a snapshot what the plugin does to Blockbench. */
export function after(snapshot: Snapshot, sketch: Sketch): Snapshot {
	const base = structuredClone({ ...snapshot, pixels: undefined }) as Snapshot, { uvWidth, uvHeight } = snapshot.project, [width, height] = sketch.size ?? [uvWidth, uvHeight];
	const pixels = new Map<string, Uint8Array>();
	for (const texture of base.textures) {
		const by = texture.width / uvWidth, out = new Uint8Array(width * by * height * by * 4), old = snapshot.pixels![texture.ref];
		for (let y = 0; y < uvHeight * by; y++) out.set(old.subarray(y * uvWidth * by * 4, (y + 1) * uvWidth * by * 4), y * width * by * 4);
		pixels.set(texture.ref, out);
		Object.assign(texture, { width: width * by, height: height * by, uvWidth: width, uvHeight: height });
	}
	const { create, uuid } = sketch.texture;
	if (create) {
		const ref = makeRef(create.name, uuid);
		base.textures.push({ kind: 'texture', ref, uuid, name: create.name, width: create.width, height: create.height, uvWidth: width, uvHeight: height, renderMode: 'default', hash: '' });
		pixels.set(ref, new Uint8Array(create.width * create.height * 4));
	}
	Object.assign(base.project, { uvWidth: width, uvHeight: height });
	const texture = base.textures.find((t) => t.uuid === uuid)!, data = pixels.get(texture.ref)!, by = texture.width / width;
	for (const { x, y, w, h, rgba, fine = 1 } of sketch.patches) {
		const patch = Buffer.from(rgba, 'base64');
		for (let row = 0; row < h * by; row++) for (let col = 0; col < w * by; col++) {
			const from = (Math.floor((row * fine) / by) * w * fine + Math.floor((col * fine) / by)) * 4;
			data.set(patch.subarray(from, from + 4), ((y * by + row) * texture.width + x * by + col) * 4);
		}
	}
	const refs = new Map([...base.bones, ...base.cubes].map((n) => [n.ref, n.uuid])), order = new Map<string | null, string[]>();
	for (const n of [...base.bones, ...base.cubes].sort((a, b) => a.index - b.index)) order.set(n.parent && refs.get(n.parent)!, [...(order.get(n.parent && refs.get(n.parent)!) ?? []), n.uuid]);
	for (const { uuid: id, parent } of sketch.create) order.set(parent, [...(order.get(parent) ?? []), id]);
	const gone = new Set(sketch.remove);
	const model = applied(base, { ...sketch, shift: [], order: [...order].map(([parent, children]) => ({ parent, children: children.filter((id) => !gone.has(id)) })) });
	model.pixels = Object.fromEntries(pixels);
	return model;
}
