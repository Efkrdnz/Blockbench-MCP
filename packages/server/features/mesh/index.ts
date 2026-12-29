import { randomUUID } from 'node:crypto';
import { ToolError, type FaceName, type Palette, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { vec3 } from '@bbmcp/contract/schemas';
import { DETAIL, detailOf, LEVELS, type Detail } from '@bbmcp/quality';
import { basename, dirname, join } from 'node:path';
import type { Decode, Decoded } from '../../../plugin/features/mesh/index.ts';
import type { Sketch, Sketched } from '../../../plugin/features/flat/wire.ts';
import type { Applied, Creation } from '../../../plugin/features/modeling/wire.ts';
import { defineFeature, defineTool, z, type ToolContext, type ToolOutput } from '../../core/api.ts';
import type { Picture } from '../flat/drawing.ts';
import { layOut, type Skin } from '../flat/sheet.ts';
import { planBuild } from '../modeling/build.ts';
import { Draft, type DraftCube } from '../modeling/draft.ts';
import { limitsOf } from '../modeling/snap.ts';
import { current, remember } from '../vision/studio.ts';
import { cloudOf, reduce, sample } from './bake.ts';
import { castAll, type Cast, type Kind } from './cast.ts';
import type { Turning } from './frame.ts';
import { loadFile } from './load/index.ts';
import { openMesh, type Opened } from './open.ts';
import { edit, editsInput, findPairs, reach, type Edits } from './parts.ts';
import { toBuild } from './plan.ts';
import { asPng, besides, openSheet, uncovered } from './show.ts';
import { heading, HEADINGS, type Bitmap, type Heading, type Placement } from './stage.ts';
import type { SourceMesh } from './source.ts';

/** What is kept in the project, so that work goes on after a restart. */
interface Kept {
	path: string;
	place: Placement;
	detail: Detail;
	edits: Edits[];
}
interface Memory {
	opened: Opened;
	kept: Kept;
}
const memoryOf = (ctx: ToolContext) => {
	const all = (ctx.session.data.get('mesh') as Map<string, Memory> | undefined) ?? new Map<string, Memory>();
	ctx.session.data.set('mesh', all);
	return all;
};
const list = (items: readonly string[], max = 10) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));
const num = (v: number) => String(Math.round(v * 10) / 10);

function kindOf(snapshot: Snapshot): Kind {
	const { meta, project } = snapshot;
	if (/item|armor/.test(meta.target ?? '')) return 'item';
	if (project.format !== 'java_block' && meta.target !== 'geckolib4.block') return 'entity';
	return /sword|blade|axe|weapon|staff|wand|bow|dagger|tool|held|hammer|spear/i.test(`${meta.brief?.idea ?? ''} ${project.name}`) ? 'item' : 'block';
}
const turningOf = (snapshot: Snapshot): Turning => {
	const { angles, singleAxis } = limitsOf(snapshot);
	return { angles, singleAxis };
};

async function readMesh(ctx: ToolContext, path: string): Promise<{ mesh: SourceMesh; images: (Bitmap | null)[]; notes: string[] }> {
	const bytes = await ctx.files.read(path), folder = dirname(await ctx.files.resolve(path)), notes: string[] = [];
	const mesh = await loadFile(basename(path), new Uint8Array(bytes), async (name) => {
		try {
			return new Uint8Array(await ctx.files.read(join(folder, name)));
		} catch {
			return null;
		}
	});
	const wanted = [...new Set(mesh.materials.map(({ image }) => image).filter((image): image is number => image !== null))];
	const images: (Bitmap | null)[] = mesh.images.map(() => null);
	// One after the other: some files carry a dozen pictures of 20 MB.
	for (const i of wanted) {
		const { mime, bytes, name } = mesh.images[i];
		const { value, files } = await ctx.call<Decoded>('mesh.decode', { pictures: [{ mime, data: Buffer.from(bytes).toString('base64') }], most: 1024 } satisfies Decode, { project: null, timeout: 60_000 });
		const [result] = value.pictures;
		if ('error' in result) notes.push(`The picture ${name || i + 1} could not be read (${result.error}), so those surfaces have only their plain colour.`);
		else images[i] = { width: result.width, height: result.height, data: files[0].data };
	}
	return { mesh, images, notes };
}

/** The file this project works with. After a restart it is opened again with all that was decided about it. */
async function recall(ctx: ToolContext): Promise<Memory> {
	const { uuid } = ctx.project(), all = memoryOf(ctx), known = all.get(uuid);
	if (known) return known;
	const snapshot = await ctx.snapshot(), kept = snapshot.meta.ext?.mesh as Kept | undefined;
	if (!kept) throw new ToolError('BAD_INPUT', 'No 3D file is open for this project.', 'Call bb_mesh with action open and the path of the file.');
	const { mesh, images } = await readMesh(ctx, kept.path);
	const opened = openMesh(kept.path, mesh, images, kept.place, { detail: kept.detail, kind: kindOf(snapshot), turning: turningOf(snapshot) });
	findPairs(opened);
	for (const edits of kept.edits) edit(opened, edits);
	const memory = { opened, kept };
	all.set(uuid, memory);
	return memory;
}
/** Kept in the project notes: no undo step. */
async function keep(ctx: ToolContext, { kept }: Memory, extra: object = {}): Promise<void> {
	const { meta } = await ctx.snapshot();
	await ctx.call('core.meta', { label: '3D file', patch: { ext: { ...meta.ext, mesh: kept }, ...extra } });
}

function describe(opened: Opened): string[] {
	const { parts, volume } = opened, total = volume.count;
	const lines = parts.slice().sort((a, b) => b.cells.length - a.cells.length).slice(0, 44).map((part) => {
		const share = Math.round((part.cells.length / total) * 100);
		const extra = [part.form !== 'auto' && `as ${part.form}`, part.boxes && `${part.boxes} cubes`, part.from.length && `in the file: ${list(part.from, 4)}`].filter(Boolean).join('; ');
		return `- ${part.name}${part.parent ? ` on ${part.parent}` : ' (root)'}: ${reach(part.cells, opened)}, ${share || '<1'}%${extra ? `; ${extra}` : ''}`;
	});
	return [`${parts.length} parts, each will be a bone:`, ...lines];
}

const mesh = defineTool({
	name: 'bb_mesh',
	title: 'Read a 3D file',
	description: [
		'Opens a 3D file of the user (GLB, glTF, FBX, OBJ, STL, PLY) as the source for a Minecraft model, and divides it into parts. Changes nothing in Blockbench. bb_cast then makes cubes of it.',
		'- open: reads the file, says what it found and what it had to guess (which way is up and front, the size), and shows it. Look first: is it upright, does it face front (its nose left in the picture "left")? If not, open again with up, front or straighten.',
		'- parts: you know what the thing is, the tool does not. Give the parts their names, cut out what should move or be shaped by itself (head, jaw, ears, each leg; blade, guard, grip, pommel), join what belongs together. Read coordinates off the rulers. A few parts well chosen beat many.',
		'- look: other sides. compare: the file above, your model below, from the same sides, with numbers. Do it after every bb_cast and after your own changes.',
	].join('\n'),
	scope: 'project',
	effect: 'read',
	input: {
		action: z.enum(['open', 'parts', 'look', 'compare']),
		path: z.string().optional().describe('open: the file, as the user gave it'),
		size: z.number().min(4).max(160).optional().describe('open: model pixels, 16 to a block. Default: from the units of the file if they make sense. A player is 32 high, a held sword 24 to 40 long, a block 16'),
		measure: z.enum(['longest', 'height']).default('longest').describe('open: which side `size` is'),
		up: z.enum(HEADINGS).optional().describe('open: axis of the file that should point up'),
		front: z.enum(HEADINGS).optional().describe('open: axis of the file it looks along'),
		straighten: z.enum(['upright', 'lying']).optional().describe('open: turn it by its own shape, for things that lie askew. upright: longest side up and the flat side to the left and right, for weapons; lying: longest side front to back'),
		...editsInput,
		views: z.array(z.string()).min(1).max(4).optional().describe('look, compare: front, left, back, right, top, bottom, front_left, back_right, ... or "yaw/pitch"'),
		show: z.enum(['colour', 'parts', 'clay', 'silhouette']).optional().describe('look: default parts. compare: default colour, clay when nothing is painted'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const { action } = input, snapshot = await ctx.snapshot();
		const edits = Object.fromEntries(Object.entries(input).filter(([key, value]) => key in editsInput && value !== undefined)) as Edits;
		const detail = detailOf(snapshot.meta.brief), kind = kindOf(snapshot);
		if (action === 'open') {
			const path = input.path ?? memoryOf(ctx).get(ctx.project().uuid)?.kept.path ?? (snapshot.meta.ext?.mesh as Kept | undefined)?.path;
			if (!path) throw new ToolError('BAD_INPUT', 'open needs the path of the file.');
			const { mesh, images, notes } = await readMesh(ctx, path), java = snapshot.project.format === 'java_block';
			const up: Heading = input.up ?? heading(mesh.up.axis, mesh.up.sign);
			const spare: Heading = up.endsWith('z') ? '-y' : 'z';
			const front: Heading = input.front ?? (mesh.front && !up.endsWith(mesh.front.axis) ? heading(mesh.front.axis, mesh.front.sign) : spare);
			if (up.slice(-1) === front.slice(-1)) throw new ToolError('BAD_INPUT', `up and front cannot both lie on ${up.slice(-1)}.`);
			const guesses: string[] = [];
			if (!input.up && !input.straighten) guesses.push(`up is ${up} (${mesh.up.known ? 'the file says so' : `usual for ${mesh.format.toUpperCase()}, the file does not say`})`);
			if (!input.front && !input.straighten) guesses.push(`front is ${front} (${mesh.front?.known ? 'the file says so' : 'only a habit, check the picture'})`);
			let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
			for (const i of mesh.index) for (let k = 0; k < 3; k++) {
				const v = mesh.position[i * 3 + k];
				if (v < min[k]) min[k] = v;
				if (v > max[k]) max[k] = v;
			}
			const extent = max.map((v, k) => v - min[k]), longest = Math.max(...extent), metres = mesh.unit === null ? null : longest * mesh.unit;
			let { size } = input;
			if (!size) {
				const real = metres === null ? 0 : metres * 16;
				const fallback = { entity: 32, block: 16, item: 32 }[kind];
				size = real >= 8 && real <= (java ? 48 : 96) ? Math.round(real) : fallback;
				guesses.push(size === Math.round(real) ? `size ${size} px, from its ${num(metres!)} m` : `size ${size} px${metres === null ? ', the file has no unit' : `, because ${metres < 0.05 ? metres.toPrecision(2) : num(metres)} m cannot be meant`}`);
			}
			if (java && size > 48) throw new ToolError('TARGET_LIMIT', `${size} px do not fit: block and item models end at 48 px (three blocks).`, 'Take a smaller size, or a GeckoLib target.');
			const place: Placement = { up, front, straighten: input.straighten ?? 'no', size, measure: input.measure, middle: java ? 8 : 0 };
			let opened = openMesh(path, mesh, images, place, { detail, kind, turning: turningOf(snapshot) });
			if (java && opened.stage.max[1] > 32) {
				place.floor = -16;
				opened = openMesh(path, mesh, images, place, { detail, kind, turning: turningOf(snapshot) });
			}
			findPairs(opened);
			if (Object.keys(edits).length) edit(opened, edits);
			const memory: Memory = { opened, kept: { path, place, detail, edits: Object.keys(edits).length ? [edits] : [] } };
			memoryOf(ctx).set(ctx.project().uuid, memory);
			const { stage, volume, symmetric, alike } = opened, { facts } = volume;
			const found = [
				`${mesh.format.toUpperCase()}, ${mesh.index.length / 3} triangles, ${mesh.materials.length} material${mesh.materials.length === 1 ? '' : 's'}, ${images.filter(Boolean).length} picture${images.filter(Boolean).length === 1 ? '' : 's'}${mesh.color ? ', painted corners' : ''}`,
				mesh.skin ? `a skeleton of ${mesh.joints.length} joints` : '', mesh.clips.length ? `${mesh.clips.length} movement${mesh.clips.length === 1 ? '' : 's'}: ${list(mesh.clips.map(({ name, length }) => `${name} ${num(length)} s`), 8)}` : '',
				symmetric ? 'the same left and right' : `left and right differ (${Math.round(alike * 100)}% alike)`,
			].filter(Boolean);
			const doubts = [...mesh.notes, ...notes];
			if (facts.open > 0.25) doubts.push(`${Math.round(facts.open * 100)}% of the surface has no inside at this size: thin sheets or an open shell. Such parts become planes or 1 px plates.`);
			if (facts.enclosed > 0.15) doubts.push(`${Math.round(facts.enclosed * 100)}% of the inside was found only because no air gets in: the surface is broken or turned inside out in places. The shape is right, check for lumps.`);
			if (!mesh.color && !images.some(Boolean) && mesh.materials.every(({ color }) => color.slice(0, 3).every((v) => Math.abs(v - color[0]) < 12))) doubts.push('The file has no colours. bb_cast colour would make it grey, so paint it yourself.');
			if (mesh.materials.some(({ glow, glowImage }) => glowImage !== null || glow?.some((v) => v > 40))) doubts.push('Some of it glows in the file. Afterwards bb_texture glow can do the same.');
			return {
				text: [`Found: ${found.join('; ')}.`, `It stands ${stage.max.map((v, k) => num(v - stage.min[k])).join(' x ')} px (x, y, z).`, ...(guesses.length ? [`Assumed: ${guesses.join('; ')}.`] : []), ...doubts.map((note) => `Note: ${note}`), ...describe(opened)].join('\n'),
				images: [asPng(openSheet(opened), 'the file, and its parts with rulers in model pixels')],
				next: 'Is it upright and does it look to the front? Then name and correct the parts (action parts), as somebody who knows what it is. After that bb_cast shape.',
			};
		}
		const memory = await recall(ctx), { opened } = memory;
		if (action === 'parts') {
			if (!Object.keys(edits).length) return { text: describe(opened).join('\n'), images: [asPng(openSheet(opened, ['front', 'left', 'top']), 'parts')] };
			const notes = edit(opened, edits);
			memory.kept.edits.push(edits);
			return { text: [...notes, ...describe(opened)].join('\n'), images: [asPng(openSheet(opened, ['front', 'left', 'top']), 'parts')], next: 'If the parts are right: bb_cast shape.' };
		}
		if (action === 'look') return { images: [asPng(openSheet(opened, input.views ?? ['front', 'left', 'top'], input.show ?? 'parts'), 'the file')] };
		const take = await current(ctx);
		if (!take.snapshot.cubes.length) throw new ToolError('BAD_INPUT', 'There is no model to compare with yet.', 'Make one with bb_cast.');
		return compared(ctx, opened, input.views, input.show);
	},
});

async function compared(ctx: ToolContext, opened: Opened, views?: string[], show?: string): Promise<ToolOutput> {
	const take = await current(ctx), painted = Object.values(take.snapshot.pixels ?? {}).some((data) => data.some((v, i) => i % 4 === 3 && v > 25));
	const names = views ?? ['front_left', 'front', 'left', 'back_right'], mode = show === 'silhouette' || show === 'clay' ? show : show === 'colour' || painted ? 'textured' : 'clay';
	const { image, close } = besides(opened, take.snapshot, take.meshes, names, mode, names.length > 3 ? 390 : names.length > 2 ? 500 : 640);
	if (mode === 'silhouette') remember(ctx, take, 'silhouette', names);
	const missing = uncovered(opened, take.snapshot).filter(({ share }) => share > 0.3);
	return {
		text: [
			`${take.snapshot.cubes.length} cubes. Outlines that match: ${close.map(({ view, outline }) => `${view} ${Math.round(outline * 100)}%`).join(', ')}. 75 to 90% is usual for a good model: whole pixels cannot do more, and 100% would be a heap of small cubes.`,
			...(missing.length ? [`Little of these is there: ${list(missing.map(({ name, share }) => `${name} (${Math.round(share * 100)}% uncovered)`), 6)}.`] : []),
		].join('\n'),
		images: [asPng(image, 'the file above, the model below')],
	};
}

/* ---------- bb_cast ---------- */

const cast = defineTool({
	name: 'bb_cast',
	title: 'Turn the 3D file into cubes',
	description: [
		'Makes the Minecraft model from the file opened with bb_mesh, in the steps you would take by hand. Each is one undo step and shows the file beside the model.',
		'- shape: few cubes per part, placed where they cover most of it, turned where the part leans, a row of them where it bends, a flat plane where it is thinner than a pixel. How many follows the level of detail in bb_brief. Every part becomes a bone with its joint. Not happy? Correct the parts with bb_mesh and call it again: it rebuilds in place. Or change single cubes with bb_edit, that is what a modeller does last.',
		'- colour: brings the colours of the file onto the cubes, as a few ramps of close shades in clean patches, lays out the UV and sets the palette. It is the ground, not the finished texture: then add light and materials with bb_paint, and draw eyes and other small marks by hand, sharper than they come out here.',
		'- motion: brings movements of a skeleton over as clips. For GeckoLib and vanilla entities.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		what: z.enum(['shape', 'colour', 'motion']),
		label: z.string().min(1).max(60).optional().describe('For the undo history'),
		cubes: z.number().int().min(1).max(300).optional().describe('shape: about how many in all, instead of what the level of detail gives'),
		parts: z.array(z.string()).optional().describe('colour: only these bones or cubes. Default: everything'),
		ramps: z.number().int().min(1).max(8).default(5).describe('colour: at most this many materials'),
		ramp_names: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,23}$/)).max(8).optional().describe('colour: what they are called, largest area first, e.g. ["fur", "belly", "socks"]. Call once without to see them'),
		offset: vec3.optional().describe('shape: move the whole model, px'),
	},
	async run(input, ctx): Promise<ToolOutput> {
		const memory = await recall(ctx);
		if (input.what === 'shape') return shape(ctx, memory, input);
		if (input.what === 'colour') return colour(ctx, memory, input);
		throw new ToolError('BAD_INPUT', 'Movements are not brought over yet.');
	},
});

async function shape(ctx: ToolContext, memory: Memory, { label, cubes }: { label?: string; cubes?: number }): Promise<ToolOutput> {
	const { opened } = memory;
	for (let attempt = 0; attempt < 5; attempt++) {
		const snapshot = await ctx.snapshot({ pixels: true }), detail = detailOf(snapshot.meta.brief), kind = kindOf(snapshot);
		const casts = castAll(opened.volume, opened.parts, { detail, kind, turning: turningOf(snapshot), middle: opened.stage.middle, symmetric: opened.symmetric, cubes });
		if (!casts.some((one) => one.cubes.length)) throw new ToolError('BAD_INPUT', 'No part gave a cube.', 'Open the file larger, or join the parts.');
		const old = (snapshot.meta.ext?.meshMade as string[] | undefined) ?? [], names = new Set(opened.parts.map(({ name }) => name));
		const again = snapshot.bones.some(({ name }) => names.has(name) || old.includes(name));
		const { input, sheets } = toBuild(casts, snapshot, label ?? `From ${basename(opened.path)}`, again);
		const plan = planBuild(snapshot, input), { change } = plan;
		// Parts of the last try that are no parts any more.
		const gone = snapshot.bones.filter(({ name }) => old.includes(name) && !input.bones.some((bone) => bone.name === name)), inside = new Set(gone.map(({ ref }) => ref));
		change.remove.push(...gone.filter(({ parent }) => !parent || !inside.has(parent)).map(({ uuid }) => uuid).filter((uuid) => !change.remove.includes(uuid)));
		let stale: boolean, texture: Sketched | undefined;
		const flat = change.create.filter((one): one is Extract<Creation, { kind: 'cube' }> => one.kind === 'cube' && sheets.includes(one.fields.name));
		if (flat.length) {
			const { value } = await ctx.call<Sketched>('flat.apply', sketchSheets(opened, snapshot, change, flat));
			({ stale } = value);
			texture = value;
		} else ({ stale } = (await ctx.call<Applied>('modeling.apply', change)).value);
		if (stale) continue;
		await keep(ctx, memory, { ext: { ...snapshot.meta.ext, mesh: memory.kept, meshMade: input.bones.map(({ name }) => name) } });
		const told = casts.filter(({ why, form, gap }) => why || form !== 'boxes' || gap).map(({ part, form, why, gap }) => `${part.name}: ${form === 'bent' ? 'a bent row' : form === 'sheet' ? 'a flat plane' : 'boxes'}${why ? `, ${why}` : ''}${gap ? `; does not touch ${part.parent}` : ''}`);
		const result = await compared(ctx, opened, undefined, 'clay'), count = casts.reduce((sum, one) => sum + one.cubes.length, 0);
		return {
			...result,
			text: [`${count} cubes in ${casts.length} bones, level ${detail} (usual ${LEVELS[detail].usual[kind].join(' to ')}).`, ...(told.length ? [`Not plain boxes: ${told.join('; ')}.`] : []), ...plan.lines, result.text].join('\n'),
			snapped: plan.snaps.list,
			next: `Judge the lower row as an art director: does it read at once, does every cube earn its place, does something stick out oddly? Too few or too many: detail in bb_brief, or cubes per part with bb_mesh parts, set. ${texture ? '' : `${snapshot.project.format === 'java_block' ? 'Then bb_uv trim, ' : 'Then '}bb_cast colour.`}`,
		};
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}

/** Planes need their holes at once, or they would stand there as plates. So they come with their picture. */
function sketchSheets(opened: Opened, snapshot: Snapshot, change: ReturnType<typeof planBuild>['change'], flat: Extract<Creation, { kind: 'cube' }>[]): Sketch {
	const cubes = flat.map(({ uuid, parent, fields }): DraftCube => ({ kind: 'cube', uuid, parent, ...structuredClone(fields), faces: Object.fromEntries((['north', 'east', 'south', 'west', 'up', 'down'] as FaceName[]).map((face) => [face, { uv: [0, 0, 0, 0], rotation: 0, cullface: '', tint: -1, ...fields.faces[face] }])) as DraftCube['faces'] }));
	const like = asSnapshotCubes(snapshot, change.create, cubes);
	const { pictures } = reduce(sample(opened, cloudOf(opened), like.snapshot, like.cubes), { ramps: 4 });
	const known = pickTexture(snapshot), uuid = known?.uuid ?? randomUUID();
	const layout = paintOn(snapshot, known, uuid, cubes.map((cube) => ({ cube, faces: pictures.get(cube.uuid) ?? {} })), new Set());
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
function pickTexture(snapshot: Snapshot) {
	const plain = snapshot.textures.filter((t) => !/_(glowmask|eyes|emissive)(\.png)?$/i.test(t.name));
	if (!snapshot.project.singleTexture && plain.length > 1) throw new ToolError('AMBIGUOUS', 'This model has several textures.', 'Colours from a file go onto one. Remove the others or paint by hand.');
	return plain[0];
}
function paintOn(snapshot: Snapshot, known: Snapshot['textures'][number] | undefined, uuid: string, skins: Skin[], freed: Set<string>): Pick<Sketch, 'texture' | 'patches' | 'size'> {
	for (const { cube, faces } of skins) for (const face of Object.keys(cube.faces) as FaceName[]) {
		if (cube.boxUv) cube.faces[face] = { ...cube.faces[face], texture: uuid };
		else cube.faces[face] = { ...cube.faces[face], texture: faces[face] ? uuid : null, rotation: 0, ...(faces[face] ? {} : { uv: [0, 0, 0, 0] }) };
	}
	// Large ones first: small ones find a gap.
	const order = skins.slice().sort((a, b) => area(b.faces) - area(a.faces));
	const layout = layOut(snapshot, known, order, freed, snapshot.project.format === 'java_block');
	const grown = layout.size[0] !== snapshot.project.uvWidth || layout.size[1] !== snapshot.project.uvHeight;
	const name = snapshot.project.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'texture';
	return { texture: { uuid, ...(known ? {} : { create: { name, width: layout.size[0], height: layout.size[1] } }) }, patches: layout.patches, ...(grown ? { size: layout.size } : {}) };
}
const area = (faces: Skin['faces']) => Object.values(faces).reduce((sum, picture) => sum + (picture as Picture).w * (picture as Picture).h, 0);

async function colour(ctx: ToolContext, memory: Memory, { label, parts, ramps, ramp_names }: { label?: string; parts?: string[]; ramps: number; ramp_names?: string[] }): Promise<ToolOutput> {
	const { opened } = memory, cloud = cloudOf(opened);
	for (let attempt = 0; attempt < 5; attempt++) {
		const snapshot = await ctx.snapshot({ pixels: true }), draft = new Draft(snapshot);
		const wanted = parts && new Set(parts.flatMap((ref) => {
			const node = draft.bones.filter((bone) => bone.name === ref).length === 1 ? draft.bone(ref) : draft.part(ref);
			return draft.subtree(node).map(({ uuid }) => uuid);
		}));
		const cubes = snapshot.cubes.filter((cube) => !wanted || wanted.has(cube.uuid));
		if (!cubes.length) throw new ToolError('BAD_INPUT', 'There are no cubes to colour.', 'Make them first with bb_cast shape.');
		const { pictures, palette, share } = reduce(sample(opened, cloud, snapshot, cubes), { ramps, names: ramp_names, materials: opened.stage.mesh.materials.map(({ name }) => name) });
		const known = pickTexture(snapshot), uuid = known?.uuid ?? randomUUID();
		const skins = cubes.flatMap((cube): Skin[] => {
			const faces = pictures.get(cube.uuid);
			return faces ? [{ cube: draft.nodes.get(cube.uuid) as DraftCube, faces }] : [];
		});
		const layout = paintOn(snapshot, known, uuid, skins, new Set(cubes.map((cube) => cube.uuid)));
		const change = draft.change(label ?? `Colours from ${basename(opened.path)}`);
		const { value } = await ctx.call<Sketched>('flat.apply', { label: change.label, basis: change.basis, create: [], update: change.update, remove: [], ...layout } satisfies Sketch);
		if (value.stale) continue;
		const merged: Palette = parts ? { locked: false, ramps: [...(snapshot.meta.palette?.ramps ?? []).filter(({ name }) => !palette.ramps.some((ramp) => ramp.name === name)), ...palette.ramps] } : palette;
		await keep(ctx, memory, { palette: merged });
		const result = await compared(ctx, opened, undefined, 'colour');
		return {
			...result,
			text: [`${skins.length} cubes coloured on ${value.texture}. Materials: ${share.map(({ name, pixels }) => `${name} ${pixels} px (${palette.ramps.find((ramp) => ramp.name === name)!.colors.join(' ')})`).join('; ')}.`, 'They are the palette now, dark to light.', result.text].join('\n'),
			next: `This is the ground. Now by hand: look at it (bb_look), then bb_paint with light "soft" or "hard" on *.all, material steps with from: "${share[0].name}" where a surface should look like fur, wood or metal, and the face or other focal point drawn sharp. Judge it at real size.`,
		};
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}

export default defineFeature({ id: 'mesh', tools: [mesh, cast] });
export type { Cast, Vec3 };
export { DETAIL };
