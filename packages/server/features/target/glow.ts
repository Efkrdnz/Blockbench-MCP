import type { Ref, Snapshot, Texture } from '@bbmcp/contract';
import type { BlockModelJson } from './blockModel.ts';
import type { Quad } from './quads.ts';

const SUFFIX = /_(glowmask|eyes|emissive)$/;
const bare = (texture: Texture) => texture.name.replace(/\.png$/i, '');

export interface Glow {
	mask: Texture;
	/** The texture whose pixels it repeats. */
	base: Texture;
}

const FRAME_NAME = /_fx_(\d+)(\.png)?$/i;
/** Entities of the game itself know no moving textures: `bb_effect` keeps each frame as a picture of its own, and a layer plays them. In order. */
export const framePictures = (snapshot: Snapshot): Texture[] =>
	snapshot.project.format !== 'modded_entity' ? [] : snapshot.textures.filter(({ name }) => FRAME_NAME.test(name)).sort((a, b) => Number(FRAME_NAME.exec(a.name)![1]) - Number(FRAME_NAME.exec(b.name)![1]));
/** What `bb_effect` notes in the project about each effect. */
interface EffectNote {
	frametime: number;
	glow: boolean;
	texture?: string;
}
export const effectNotes = (snapshot: Snapshot): EffectNote[] => Object.values((snapshot.meta.ext?.effects ?? {}) as Record<string, EffectNote>);
/** Whether a cube is a plane of an effect, which nobody can stand on. */
export function effectParts(snapshot: Snapshot): (name: string) => boolean {
	const names = new Set(Object.keys(snapshot.meta.ext?.effects ?? {}));
	return (name) => names.has(name.replace(/_\d+$/, ''));
}
/** Textures of block and item models that shine as a whole. */
export const litTextures = (snapshot: Snapshot): Set<Ref> => {
	const lit = new Set(effectNotes(snapshot).filter(({ glow }) => glow).map(({ texture }) => texture));
	return new Set(snapshot.textures.filter(({ uuid }) => lit.has(uuid)).map(({ ref }) => ref));
};

/** Pictures that only say what shines, as `bb_texture glow` makes them. One that lies on a face is a texture like any other. */
function sort(snapshot: Snapshot): { masks: Texture[]; others: Texture[] } {
	const shown = new Set(snapshot.project.singleTexture ? [] : snapshot.cubes.flatMap((cube) => Object.values(cube.faces).map((face) => face.texture)));
	const masks = snapshot.textures.filter((texture) => (SUFFIX.test(bare(texture)) || texture.renderMode === 'emissive') && !shown.has(texture.ref));
	const frames = framePictures(snapshot);
	return { masks, others: snapshot.textures.filter((texture) => !masks.includes(texture) && !frames.includes(texture)) };
}
/** The texture of a format that takes only one. */
export const mainTexture = (snapshot: Snapshot): Texture => sort(snapshot).others[0] ?? snapshot.textures[0];

/** At most one mask per texture. */
export function glowMasks(snapshot: Snapshot): Glow[] {
	const { masks, others } = sort(snapshot);
	const bases = snapshot.project.singleTexture ? others.slice(0, 1) : others;
	const found = masks.map((mask) => ({ mask, base: bases.find((texture) => bare(texture) === bare(mask).replace(SUFFIX, '')) ?? bases[0] }));
	return found.filter(({ base }, i) => base && found.findIndex((other) => other.base === base) === i);
}

/** What makes a mask look wrong in the game. */
export function maskNotes(snapshot: Snapshot, { mask, base }: Glow): string[] {
	if (mask.width !== base.width || mask.height !== base.height) return [`${mask.ref} is ${mask.width}x${mask.height}, but ${base.ref} is ${base.width}x${base.height}. The mask must have the same size: make it again with bb_texture glow.`];
	const [glow, paint] = [snapshot.pixels![mask.ref], snapshot.pixels![base.ref]];
	let lit = 0, other = 0;
	for (let at = 0; at < glow.length; at += 4) {
		if (!glow[at + 3]) continue;
		lit++;
		if (glow[at] !== paint[at] || glow[at + 1] !== paint[at + 1] || glow[at + 2] !== paint[at + 2]) other++;
	}
	if (!lit) return [`${mask.ref} is empty, so nothing glows.`];
	return other ? [`${other} of ${lit} px in ${mask.ref} have another colour than ${base.ref}. If you repainted them since, run bb_texture glow again.`] : [];
}

/** Whether a piece of the mask, 0..1 across the picture, holds a pixel that shines. */
function shines(snapshot: Snapshot, mask: Texture, points: (readonly number[])[]): boolean {
	const pixels = snapshot.pixels![mask.ref];
	const range = (axis: 0 | 1, size: number) => {
		const values = points.map((point) => point[axis] * size);
		return [Math.floor(Math.min(...values) + 0.01), Math.ceil(Math.max(...values) - 0.01)];
	};
	// Of a film strip the first frame decides.
	const [x1, x2] = range(0, mask.width), [y1, y2] = range(1, mask.width * (mask.uvHeight / mask.uvWidth));
	for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) if (pixels[(y * mask.width + x) * 4 + 3]) return true;
	return false;
}
export const shiningQuads = (snapshot: Snapshot, { mask, base }: Glow, quads: Quad[]): Quad[] =>
	quads.filter((quad) => quad.texture === base.ref && shines(snapshot, mask, quad.corners.map((corner) => corner.uv))).map((quad) => ({ ...quad, texture: mask.ref }));

const FULL = { block_light: 15, sky_light: 15, ambient_occlusion: false };
/** Faces that show a shining texture get full light themselves. Says how many. */
export function light(elements: NonNullable<BlockModelJson['elements']>, links: ReadonlySet<string>, key: 'forge_data' | 'neoforge_data'): number {
	let count = 0;
	for (const element of elements) {
		const faces = Object.values(element.faces), lit = faces.filter((face) => links.has(face.texture));
		count += lit.length;
		if (lit.length === faces.length) Object.assign(element, { shade: false, [key]: FULL });
		else for (const face of lit) Object.assign(face, { [key]: FULL });
	}
	return count;
}

/**
 * Block and item models know no masks. Forge and NeoForge can light single faces fully, so every face with shining pixels
 * is laid over itself once more, the way vanilla lays the green over the side of a grass block.
 */
export function overlay(snapshot: Snapshot, { mask, base }: Glow, elements: NonNullable<BlockModelJson['elements']>, ids: Map<Ref, string>, key: 'forge_data' | 'neoforge_data'): NonNullable<BlockModelJson['elements']> {
	return elements.flatMap((element) => {
		const faces = Object.entries(element.faces).filter(([, face]) => face.texture === `#${ids.get(base.ref)}` && face.uv && shines(snapshot, mask, [[face.uv[0] / 16, face.uv[1] / 16], [face.uv[2] / 16, face.uv[3] / 16]]));
		if (!faces.length) return [];
		return [{ ...element, shade: false, [key]: FULL, faces: Object.fromEntries(faces.map(([side, face]) => [side, { ...face, texture: `#${ids.get(mask.ref)}` }])) }];
	});
}
