import { randomUUID } from 'node:crypto';
import { ToolError, type FaceName, type Palette, type Snapshot } from '@bbmcp/contract';
import { basename } from 'node:path';
import type { Sketch, Sketched } from '../../../plugin/features/flat/wire.ts';
import type { ToolContext, ToolOutput } from '../../core/api.ts';
import type { Picture } from '../flat/drawing.ts';
import { layOut, type Skin } from '../flat/sheet.ts';
import { Draft, type DraftCube } from '../modeling/draft.ts';
import { cloudOf, reduce, sample } from './bake.ts';
import { compared, keep, type Memory } from './memory.ts';

export function pickTexture(snapshot: Snapshot) {
	const plain = snapshot.textures.filter((t) => !/_(glowmask|eyes|emissive)(\.png)?$/i.test(t.name));
	if (!snapshot.project.singleTexture && plain.length > 1) throw new ToolError('AMBIGUOUS', 'This model has several textures.', 'Colours from a file go onto one. Remove the others or paint by hand.');
	return plain[0];
}
/** Texture pixels per model pixel: what the texture has, else what the brief asks for. */
export const fineOf = (snapshot: Snapshot, known: Snapshot['textures'][number] | undefined): number => (known ? Math.max(1, Math.round(known.width / snapshot.project.uvWidth)) : (snapshot.meta.brief?.pixels ?? 1));
export function paintOn(snapshot: Snapshot, known: Snapshot['textures'][number] | undefined, uuid: string, skins: Skin[], freed: Set<string>, fine = 1): Pick<Sketch, 'texture' | 'patches' | 'size'> {
	for (const { cube, faces } of skins) for (const face of Object.keys(cube.faces) as FaceName[]) {
		if (cube.boxUv) cube.faces[face] = { ...cube.faces[face], texture: uuid };
		else cube.faces[face] = { ...cube.faces[face], texture: faces[face] ? uuid : null, rotation: 0, ...(faces[face] ? {} : { uv: [0, 0, 0, 0] }) };
	}
	// Large ones first: small ones find a gap.
	const order = skins.slice().sort((a, b) => area(b.faces) - area(a.faces));
	const layout = layOut(snapshot, known, order, freed, snapshot.project.format === 'java_block', fine);
	const grown = layout.size[0] !== snapshot.project.uvWidth || layout.size[1] !== snapshot.project.uvHeight;
	const name = snapshot.project.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'texture';
	return { texture: { uuid, ...(known ? {} : { create: { name, width: layout.size[0] * fine, height: layout.size[1] * fine } }) }, patches: layout.patches, ...(grown ? { size: layout.size } : {}) };
}
const area = (faces: Skin['faces']) => Object.values(faces).reduce((sum, picture) => sum + (picture as Picture).w * (picture as Picture).h, 0);

export async function colour(ctx: ToolContext, memory: Memory, { label, parts, ramps, ramp_names }: { label?: string; parts?: string[]; ramps: number; ramp_names?: string[] }): Promise<ToolOutput> {
	const { opened } = memory, cloud = cloudOf(opened);
	for (let attempt = 0; attempt < 5; attempt++) {
		const snapshot = await ctx.snapshot({ pixels: true }), draft = new Draft(snapshot);
		const wanted = parts && new Set(parts.flatMap((ref) => {
			const node = draft.bones.filter((bone) => bone.name === ref).length === 1 ? draft.bone(ref) : draft.part(ref);
			return draft.subtree(node).map(({ uuid }) => uuid);
		}));
		// What somebody drew by hand on a plane stays, unless it is asked for by name.
		const ours = new Set((snapshot.meta.ext?.meshSheets as string[] | undefined) ?? []);
		const drawn = snapshot.cubes.filter((cube) => !wanted && !ours.has(cube.name) && cube.to.some((v, k) => v === cube.from[k]) && Object.values(cube.faces).some(({ texture }) => texture));
		const cubes = snapshot.cubes.filter((cube) => (wanted ? wanted.has(cube.uuid) : !drawn.includes(cube)));
		if (!cubes.length) throw new ToolError('BAD_INPUT', 'There are no cubes to colour.', 'Make them first with bb_cast shape.');
		const known = pickTexture(snapshot), uuid = known?.uuid ?? randomUUID(), fine = fineOf(snapshot, known);
		const { pictures, palette, share } = reduce(sample(opened, cloud, snapshot, cubes, fine), { ramps, names: ramp_names, materials: opened.stage.mesh.materials.map(({ name }) => name) });
		const skins = cubes.flatMap((cube): Skin[] => {
			const faces = pictures.get(cube.uuid);
			return faces ? [{ cube: draft.nodes.get(cube.uuid) as DraftCube, faces }] : [];
		});
		const layout = paintOn(snapshot, known, uuid, skins, new Set(cubes.map((cube) => cube.uuid)), fine);
		const change = draft.change(label ?? `Colours from ${basename(opened.path)}`);
		const { value } = await ctx.call<Sketched>('flat.apply', { label: change.label, basis: change.basis, create: [], update: change.update, remove: [], ...layout } satisfies Sketch);
		if (value.stale) continue;
		const merged: Palette = parts ? { locked: false, ramps: [...(snapshot.meta.palette?.ramps ?? []).filter(({ name }) => !palette.ramps.some((ramp) => ramp.name === name)), ...palette.ramps] } : palette;
		await keep(ctx, memory, { palette: merged });
		const result = await compared(ctx, opened, undefined, 'colour');
		return {
			...result,
			text: [`${skins.length} cubes coloured on ${value.texture}. Materials: ${share.map(({ name, pixels }) => `${name} ${pixels} px (${palette.ramps.find((ramp) => ramp.name === name)!.colors.join(' ')})`).join('; ')}.`, `They are the palette now, dark to light. These cubes got new places on the texture, equal faces share one: so paint left and right alike, or bb_uv pack with share none first.${drawn.length ? ` ${drawn.length} drawn planes were left alone.` : ''} bb_undo brings the pixels back, not the palette of before.`, result.text].join('\n'),
			next: `This is the ground. Now by hand: look at it (bb_look), then bb_paint with light "soft" or "hard" on *.all, material steps with from: "${share[0].name}" where a surface should look like fur, wood or metal, and the face or other focal point drawn sharp. Judge it at real size.`,
		};
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}
