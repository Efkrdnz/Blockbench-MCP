import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { FACES, makeRef, type Cube, type CubeFaceData, type FaceName, type Snapshot, type Texture, type Vec3, type Vec4 } from '@bbmcp/contract';
import { id, model } from '@bbmcp/contract/fixtures';
import { decodePng } from './images.ts';

/** Java block models of a mod's `assets` folder (several may be layered), as snapshots. Local use only. */
export function javaBlocks(roots: string[], namespace: string): { name: string; snapshot: Snapshot }[] {
	const find = (path: string) => roots.map((root) => join(root, path)).find((file) => existsSync(file));
	const readModel = (ref: string): any => {
		const [space, path] = ref.includes(':') ? ref.split(':') : ['minecraft', ref];
		const file = find(`${space}/models/${path}.json`);
		if (!file) return { path: ref };
		const own = JSON.parse(readFileSync(file, 'utf8'));
		const parent = own.parent ? readModel(own.parent) : {};
		return { ...parent, ...own, textures: { ...parent.textures, ...own.textures }, elements: own.elements ?? parent.elements };
	};
	const names = new Set<string>();
	for (const root of roots) {
		const folder = join(root, namespace, 'models/block');
		if (existsSync(folder)) for (const f of readdirSync(folder, { recursive: true, encoding: 'utf8' })) if (f.endsWith('.json')) names.add(f.replaceAll('\\', '/').replace(/\.json$/, ''));
	}
	const out: { name: string; snapshot: Snapshot }[] = [];
	const shapes = new Set<string>();
	for (const name of [...names].sort()) {
		const { elements, textures } = readModel(`${namespace}:block/${name}`);
		if (!elements?.length) continue;
		// The same shape in ten colours counts once.
		const shape = JSON.stringify(elements.map((e: any) => [e.from, e.to, e.rotation]));
		if (shapes.has(shape)) continue;
		const pictures = new Map<string, Texture>();
		const pixels: Record<string, Uint8Array> = {};
		const lookup = (key: string): string | undefined => {
			let value: string | undefined = key;
			for (let i = 0; i < 10 && value?.startsWith('#'); i++) value = textures?.[value.slice(1)];
			if (!value || value.startsWith('#')) return undefined;
			if (pictures.has(value)) return pictures.get(value)!.ref;
			const [space, path] = value.includes(':') ? value.split(':') : ['minecraft', value];
			const file = find(`${space}/textures/${path}.png`);
			if (!file) {
				// A vanilla picture we do not have: known by name, without pixels.
				const uuid = id(0xa00000 + pictures.size), ref = makeRef(basename(path), uuid);
				pictures.set(value, { kind: 'texture', ref, uuid, name: basename(path), width: 16, height: 16, uvWidth: 16, uvHeight: 16, renderMode: 'default', hash: value });
				return ref;
			}
			let picture;
			try {
				picture = decodePng(readFileSync(file));
			} catch {
				return undefined;
			}
			const { width, height, rgba } = picture;
			const uuid = id(0xa00000 + pictures.size);
			const ref = makeRef(basename(path), uuid);
			pictures.set(value, { kind: 'texture', ref, uuid, name: basename(path), width, height, uvWidth: 16, uvHeight: 16, renderMode: 'default', hash: value, ...(height > width ? { frameTime: 1 } : {}) });
			pixels[ref] = rgba;
			return ref;
		};
		const cubes = elements.map((element: any, i: number): Cube => {
			const [from, to]: [Vec3, Vec3] = [element.from, element.to];
			const fallback: Record<FaceName, Vec4> = {
				north: [16 - to[0], 16 - to[1], 16 - from[0], 16 - from[1]], south: [from[0], 16 - to[1], to[0], 16 - from[1]],
				west: [from[2], 16 - to[1], to[2], 16 - from[1]], east: [16 - to[2], 16 - to[1], 16 - from[2], 16 - from[1]],
				up: [from[0], from[2], to[0], to[2]], down: [from[0], 16 - to[2], to[0], 16 - from[2]],
			};
			const faces = Object.fromEntries(FACES.map((face): [FaceName, CubeFaceData] => {
				const data = element.faces?.[face];
				if (!data) return [face, { uv: [0, 0, 0, 0], texture: null, rotation: 0, enabled: false }];
				return [face, { uv: data.uv ?? fallback[face], texture: lookup(data.texture) ?? null, rotation: data.rotation ?? 0, enabled: true, ...(data.cullface ? { cullface: data.cullface } : {}) }];
			})) as Record<FaceName, CubeFaceData>;
			const turn: Vec3 = [0, 0, 0];
			if (element.rotation) turn['xyz'.indexOf(element.rotation.axis)] = element.rotation.angle;
			const label = String(element.name ?? `nameless-json-${i}`);
			return {
				kind: 'cube', ref: makeRef(label, id(0xc00000 + i)), uuid: id(0xc00000 + i), name: label, parent: null, index: i, from, to, origin: element.rotation?.origin ?? [8, 8, 8], rotation: turn,
				inflate: 0, boxUv: false, uvOffset: [0, 0], mirrorUv: false, shade: element.shade !== false, visible: true, export: true, faces,
			};
		});
		shapes.add(shape);
		const base = model();
		out.push({ name: name.replaceAll('/', '_'), snapshot: { ...base, meta: { v: 1, target: 'java_block.1_20_1' }, project: { ...base.project, name, format: 'java_block', boneRig: false, animated: false, javaBlockVersion: '1.9.0' }, cubes, textures: [...pictures.values()], pixels, motion: [] } });
	}
	return out;
}
