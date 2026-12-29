import { randomUUID } from 'node:crypto';
import { ToolError, type FaceName, type Snapshot } from '@bbmcp/contract';
import { detailOf, LEVELS } from '@bbmcp/quality';
import { basename } from 'node:path';
import type { Sketch, Sketched } from '../../../plugin/features/flat/wire.ts';
import type { Applied, Creation } from '../../../plugin/features/modeling/wire.ts';
import type { ToolContext, ToolOutput } from '../../core/api.ts';
import { planBuild } from '../modeling/build.ts';
import type { DraftCube } from '../modeling/draft.ts';
import { cloudOf, reduce, sample } from './bake.ts';
import { castAll } from './cast.ts';
import { fineOf, paintOn, pickTexture } from './colour.ts';
import { compared, keep, kindOf, turningOf, type Memory } from './memory.ts';
import type { Opened } from './open.ts';
import { toBuild } from './plan.ts';

export async function shape(ctx: ToolContext, memory: Memory, { label, cubes }: { label?: string; cubes?: number }): Promise<ToolOutput> {
	const { opened } = memory;
	for (let attempt = 0; attempt < 5; attempt++) {
		const now = await ctx.snapshot({ pixels: true });
		// A part with a new name is still the same bone, with its animations and what else hangs on it.
		const renamed = opened.parts.flatMap(({ name, made }) => {
			const bone = made && made !== name && !now.bones.some((one) => one.name === name) && now.bones.find((one) => one.name === made);
			return bone ? [{ uuid: bone.uuid, name }] : [];
		});
		const snapshot = { ...now, bones: now.bones.map((bone) => ({ ...bone, name: renamed.find(({ uuid }) => uuid === bone.uuid)?.name ?? bone.name })) }, detail = detailOf(snapshot.meta.brief), kind = kindOf(snapshot);
		const casts = castAll(opened.volume, opened.parts, { detail, kind, turning: turningOf(snapshot), middle: opened.stage.middle, symmetric: opened.symmetric, cubes, ...(snapshot.project.format === 'java_block' ? { room: [-16, 32] as [number, number] } : {}) });
		if (!casts.some((one) => one.cubes.length)) throw new ToolError('BAD_INPUT', 'No part gave a cube.', 'Open the file larger, or join the parts.');
		const old = (snapshot.meta.ext?.meshMade as string[] | undefined) ?? [], names = new Set(opened.parts.map(({ name }) => name));
		const again = snapshot.bones.some(({ name }) => names.has(name) || old.includes(name));
		const { input, sheets } = toBuild(casts, snapshot, label ?? `From ${basename(opened.path)}`, again);
		const plan = planBuild(snapshot, input), { change } = plan;
		// Parts of the last try that are no parts any more.
		const gone = snapshot.bones.filter(({ name }) => old.includes(name) && !input.bones.some((bone) => bone.name === name)), inside = new Set(gone.map(({ ref }) => ref));
		change.remove.push(...gone.filter(({ parent }) => !parent || !inside.has(parent)).map(({ uuid }) => uuid).filter((uuid) => !change.remove.includes(uuid)));
		for (const { uuid, name } of renamed) {
			const known = change.update.find((one) => one.uuid === uuid);
			if (known) known.fields.name = name;
			else change.update.push({ uuid, kind: 'bone', fields: { name } });
		}
		const lost = new Set<string>();
		for (const uuid of change.remove) for (const { uuid: own, ref } of snapshot.bones) if (own === uuid || isInside(snapshot, ref, uuid)) lost.add(own);
		change.order = change.order.filter(({ parent }) => !parent || !lost.has(parent));
		let stale: boolean, texture: Sketched | undefined;
		const flat = change.create.filter((one): one is Extract<Creation, { kind: 'cube' }> => one.kind === 'cube' && sheets.includes(one.fields.name));
		if (flat.length) {
			const { value } = await ctx.call<Sketched>('flat.apply', sketchSheets(opened, snapshot, change, flat));
			({ stale } = value);
			texture = value;
		} else ({ stale } = (await ctx.call<Applied>('modeling.apply', change)).value);
		if (stale) continue;
		await keep(ctx, memory, { ext: { ...snapshot.meta.ext, mesh: memory.kept, meshMade: input.bones.map(({ name }) => name), meshSheets: sheets } });
		for (const part of opened.parts) part.made = part.name;
		const told = casts.filter(({ why, form, gap }) => why || form !== 'boxes' || gap).map(({ part, form, why, gap }) => `${part.name}: ${form === 'bent' ? 'a bent row' : form === 'sheet' ? 'a flat plane' : 'boxes'}${why ? `, ${why}` : ''}${gap ? `; does not touch ${part.parent}` : ''}`);
		const fewer = casts.filter(({ part, cubes: made }) => part.boxes && made.length < part.boxes).map(({ part, cubes: made }) => `${part.name} ${made.length} of ${part.boxes}`);
		const result = await compared(ctx, opened, undefined, 'clay'), count = casts.reduce((sum, one) => sum + one.cubes.length, 0);
		return {
			...result,
			text: [`${count} cubes in ${casts.length} bones, level ${detail} (usual ${LEVELS[detail].usual[kind].join(' to ')}).`, ...(count < LEVELS[detail].usual[kind][0] ? ['Fewer than usual for the level, because the file itself is plain there. Keep these as the ground and add what a modeller would: layers of fur or plates, brows, toes, straps, trim.'] : []), ...(fewer.length ? [`Asked for more cubes than the form has a use for: ${fewer.join(', ')}.`] : []), ...(told.length ? [`Not plain boxes: ${told.join('; ')}.`] : []), ...plan.lines, result.text].join('\n'),
			snapped: plan.snaps.list,
			next: `Judge the lower row as an art director: does it read at once, does every cube earn its place, does something stick out oddly? Too few or too many: detail in bb_brief, or cubes per part with bb_mesh parts, set. ${snapshot.project.format === 'java_block' && !texture ? 'Then bb_uv trim, ' : 'Then '}bb_cast colour${texture ? ': only the planes have their picture so far, the rest is not painted yet, whatever the findings say' : ''}.`,
		};
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}

function isInside(snapshot: Snapshot, ref: string, uuid: string): boolean {
	const bone = snapshot.bones.find((one) => one.ref === ref), above = bone?.parent && snapshot.bones.find((one) => one.ref === bone.parent);
	return !!above && (above.uuid === uuid || isInside(snapshot, above.ref, uuid));
}

/** Planes need their holes at once, or they would stand there as plates. So they come with their picture. */
function sketchSheets(opened: Opened, snapshot: Snapshot, change: ReturnType<typeof planBuild>['change'], flat: Extract<Creation, { kind: 'cube' }>[]): Sketch {
	const cubes = flat.map(({ uuid, parent, fields }): DraftCube => ({ kind: 'cube', uuid, parent, ...structuredClone(fields), faces: Object.fromEntries((['north', 'east', 'south', 'west', 'up', 'down'] as FaceName[]).map((face) => [face, { uv: [0, 0, 0, 0], rotation: 0, cullface: '', tint: -1, ...fields.faces[face] }])) as DraftCube['faces'] }));
	const like = asSnapshotCubes(snapshot, change.create, cubes);
	const known = pickTexture(snapshot), uuid = known?.uuid ?? randomUUID(), fine = fineOf(snapshot, known);
	const { pictures } = reduce(sample(opened, cloudOf(opened), like.snapshot, like.cubes, fine), { ramps: 4 });
	const layout = paintOn(snapshot, known, uuid, cubes.map((cube) => ({ cube, faces: pictures.get(cube.uuid) ?? {} })), new Set(), fine);
	for (const one of flat) {
		const cube = cubes.find((c) => c.uuid === one.uuid)!;
		one.fields.uvOffset = cube.uvOffset;
		one.fields.mirrorUv = cube.mirrorUv;
		one.fields.faces = facesOf(cube);
	}
	return { label: change.label, basis: change.basis, create: change.create, update: change.update, remove: change.remove, ...layout };
}
const facesOf = (cube: DraftCube) => Object.fromEntries(Object.entries(cube.faces).map(([face, { uv, rotation, ...rest }]) => [face, cube.boxUv ? rest : { uv, rotation, ...rest }]));
/** New cubes as if they were in the model already, for whoever only reads snapshots. */
function asSnapshotCubes(snapshot: Snapshot, create: Creation[], cubes: DraftCube[]) {
	const refs = new Map(snapshot.bones.map((bone) => [bone.uuid, bone.ref]));
	const bones = create.flatMap((one) => (one.kind === 'bone' ? [{ kind: 'bone' as const, ref: `${one.fields.name}~${one.uuid.slice(0, 6)}`, uuid: one.uuid, parent: one.parent, index: 0, ...one.fields }] : []));
	for (const bone of bones) refs.set(bone.uuid, bone.ref);
	const all = [...snapshot.bones, ...bones.map((bone) => ({ ...bone, parent: bone.parent ? (refs.get(bone.parent) ?? null) : null }))] as Snapshot['bones'];
	return {
		snapshot: { ...snapshot, bones: all },
		cubes: cubes.map((cube) => ({ ...cube, ref: cube.uuid, parent: cube.parent ? (refs.get(cube.parent) ?? null) : null, index: 0, faces: Object.fromEntries(Object.entries(cube.faces).map(([face, data]) => [face, { ...data, enabled: true, texture: null }])) })) as unknown as Snapshot['cubes'],
	};
}
