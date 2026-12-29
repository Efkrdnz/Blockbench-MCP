import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { decodePng, decodeTga, type Picture } from './images.ts';

/** One mob of the official Mojang/bedrock-samples resource pack, ready for Blockbench's own importer. Local use only. */
export interface Job {
	name: string;
	geometry: any;
	picture?: Picture;
	animations: Record<string, any>;
	/** false: the game puts the parts in place with a setup animation, so the file alone shows them lying around. */
	assembled: boolean;
}

const read = (path: string) => {
	const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
	try {
		return JSON.parse(text);
	} catch {
		// Some files carry comments. Strings may contain `//`, so skip over them.
		return JSON.parse(text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (part) => (part[0] === '"' ? part : '')).replace(/,(\s*[}\]])/g, '$1'));
	}
};
const files = (folder: string): string[] =>
	readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json')).sort().map((f) => join(folder, f));

export function bedrockJobs(pack: string): Job[] {
	const geometries = new Map<string, any>();
	const legacy = new Map<string, { parent?: string; body: any }>();
	for (const file of files(join(pack, 'models'))) {
		const json = read(file);
		for (const geometry of json['minecraft:geometry'] ?? []) geometries.set(geometry.description.identifier, geometry);
		for (const [key, body] of Object.entries(json)) {
			if (!key.startsWith('geometry.')) continue;
			const [id, parent] = key.split(':');
			if (!legacy.has(id)) legacy.set(id, { parent, body });
		}
	}
	const resolve = (id: string): any => {
		const entry = legacy.get(id);
		if (!entry) return undefined;
		const base = entry.parent ? resolve(entry.parent) : undefined;
		const bones = new Map<string, any>((base?.bones ?? []).map((bone: any) => [bone.name, bone]));
		for (const bone of entry.body.bones ?? []) bones.set(bone.name, { ...bones.get(bone.name), ...bone });
		return {
			description: { identifier: id, texture_width: entry.body.texturewidth ?? base?.description.texture_width ?? 64, texture_height: entry.body.textureheight ?? base?.description.texture_height ?? 32 },
			bones: [...bones.values()].map(({ bind_pose_rotation, ...bone }) => ({ ...bone, ...(bind_pose_rotation ? { rotation: bind_pose_rotation } : {}) })),
		};
	};
	const clips = new Map<string, any>();
	for (const file of files(join(pack, 'animations'))) for (const [id, clip] of Object.entries(read(file).animations ?? {})) clips.set(id, clip);

	const version = (d: any) => String(d.min_engine_version ?? '0').split('.').reduce((n, part) => n * 1000 + (parseInt(part, 10) || 0), 0);
	const entities = new Map<string, any>();
	for (const file of files(join(pack, 'entity'))) {
		const description = read(file)['minecraft:client_entity']?.description;
		const known = description && entities.get(description.identifier);
		if (description && (!known || version(description) >= version(known))) entities.set(description.identifier, description);
	}
	const jobs = new Map<string, Job>();
	for (const description of entities.values()) {
		const mob = description.identifier.replace('minecraft:', '');
		const animations: Record<string, any> = {};
		for (const key of Object.values<string>(description.animations ?? {})) {
			const clip = clips.get(key);
			if (clip && Object.values<any>(clip.bones ?? {}).some((bone) => Object.values<any>(bone).some((channel) => channel && typeof channel === 'object' && !Array.isArray(channel) && Object.keys(channel).filter((k) => /^[\d.]+$/.test(k)).length > 1))) animations[key] = clip;
		}
		const upright = (bone: any) => Array.isArray(bone.rotation) && bone.rotation.some((v: unknown) => /^\s*-?90(\.0)?\b/.test(String(v)));
		const setup = Object.values<any>(description.animations ?? {}).some((key) => typeof key === 'string' && Object.values<any>(clips.get(key)?.bones ?? {}).some((bone) => upright(bone) || (/setup|bob|default_leg_pose|base_pose/.test(key) && (bone.rotation || bone.position))));
		const textures = Object.entries<string>(description.textures ?? {});
		Object.entries<string>(description.geometry ?? {}).forEach(([variant, id], i) => {
			const geometry = geometries.get(id) ?? resolve(id);
			if (jobs.has(id) || !geometry?.bones?.some((bone: any) => bone.cubes?.length)) return;
			// Meshes and voxel shapes made from a texture are not cubic modelling.
			if (geometry.bones.some((bone: any) => bone.poly_mesh || bone.texture_meshes)) return;
			const texture = i === 0 ? textures[0]?.[1] : textures.find(([key]) => key === variant)?.[1];
			let picture: Picture | undefined;
			try {
				if (texture && existsSync(join(pack, `${texture}.png`))) picture = decodePng(readFileSync(join(pack, `${texture}.png`)));
				else if (texture && existsSync(join(pack, `${texture}.tga`))) picture = decodeTga(readFileSync(join(pack, `${texture}.tga`)));
			} catch {
				// A file kind the small readers do not know. The shape still counts.
			}
			const raw = setup || (!geometries.has(id) && JSON.stringify(legacy.get(id)?.body ?? {}).includes('bind_pose_rotation'));
			const own = Object.fromEntries(Object.entries(animations).filter(([key]) => /baby/.test(key) === /baby/.test(id)));
			jobs.set(id, { name: i === 0 ? mob : `${mob}-${variant}`, geometry, picture, animations: i === 0 || /baby/.test(id) ? own : {}, assembled: !raw });
		});
	}
	return [...jobs.values()];
}

/** Rigs and clips of a GeckoLib mod: `assets/<mod>` with `geo` and `animations` inside. Local use only. */
export function geckoJobs(assets: string): Job[] {
	const clips = files(join(assets, 'animations')).map((path) => ({ name: basename(path).split('.')[0], path }));
	return clips.flatMap(({ name, path }) => {
		const geo = join(assets, 'geo', `${name}.geo.json`);
		const geometry = existsSync(geo) && read(geo)['minecraft:geometry']?.[0];
		return geometry ? [{ name, geometry, animations: read(path).animations, assembled: true }] : [];
	});
}
/** Every rig of a mod that has a picture of its own name, for the texture rules. */
export function geckoSkins(assets: string): Job[] {
	const pictures = new Map(readdirSync(join(assets, 'textures'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.png')).map((f) => [basename(f, '.png').toLowerCase(), join(assets, 'textures', f)]));
	return files(join(assets, 'geo')).flatMap((path) => {
		const name = basename(path).split('.')[0], picture = pictures.get(name.toLowerCase()), geometry = read(path)['minecraft:geometry']?.[0];
		return geometry && picture ? [{ name, geometry, picture: decodePng(readFileSync(picture)), animations: {}, assembled: true }] : [];
	});
}
