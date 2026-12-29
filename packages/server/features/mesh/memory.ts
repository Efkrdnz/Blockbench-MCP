import { ToolError, type Snapshot } from '@bbmcp/contract';
import { detailOf, type Detail } from '@bbmcp/quality';
import { basename, dirname, join } from 'node:path';
import type { Decode, Decoded } from '../../../plugin/features/mesh/index.ts';
import type { ToolContext, ToolOutput } from '../../core/api.ts';
import { limitsOf } from '../modeling/snap.ts';
import { current, remember } from '../vision/studio.ts';
import type { Kind } from './cast.ts';
import type { Turning } from './frame.ts';
import { loadFile } from './load/index.ts';
import { openMesh, type Opened } from './open.ts';
import { edit, findPairs, type Edits } from './parts.ts';
import { asPng, besides, uncovered } from './show.ts';
import type { Bitmap, Placement } from './stage.ts';
import type { SourceMesh } from './source.ts';

/** What is kept in the project, so that work goes on after a restart. */
export interface Kept {
	path: string;
	place: Placement;
	detail: Detail;
	edits: Edits[];
}
export interface Memory {
	opened: Opened;
	kept: Kept;
}
export const memoryOf = (ctx: ToolContext) => {
	const all = (ctx.session.data.get('mesh') as Map<string, Memory> | undefined) ?? new Map<string, Memory>();
	ctx.session.data.set('mesh', all);
	return all;
};
export const list = (items: readonly string[], max = 10) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));
export const num = (v: number) => String(Math.round(v * 10) / 10);

export function kindOf(snapshot: Snapshot): Kind {
	const { meta, project } = snapshot;
	if (/item|armor/.test(meta.target ?? '')) return 'item';
	if (project.format !== 'java_block' && meta.target !== 'geckolib4.block') return 'entity';
	return /sword|blade|axe|weapon|staff|wand|bow|dagger|tool|held|hammer|spear/i.test(`${meta.brief?.idea ?? ''} ${project.name}`) ? 'item' : 'block';
}
export const turningOf = (snapshot: Snapshot): Turning => {
	const { angles, singleAxis } = limitsOf(snapshot);
	return { angles, singleAxis };
};

export async function readMesh(ctx: ToolContext, path: string): Promise<{ mesh: SourceMesh; images: (Bitmap | null)[]; notes: string[] }> {
	const bytes = await ctx.files.read(path), folder = dirname(await ctx.files.resolve(path)), notes: string[] = [];
	const mesh = await loadFile(basename(path), new Uint8Array(bytes), async (name) => {
		try {
			return new Uint8Array(await ctx.files.read(join(folder, name)));
		} catch {
			return null;
		}
	});
	const wanted = [...new Set(mesh.materials.flatMap(({ image, glowImage }) => [image, glowImage]).filter((image): image is number => image !== null))];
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
export async function recall(ctx: ToolContext): Promise<Memory> {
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
export async function keep(ctx: ToolContext, { kept }: Memory, extra: object = {}): Promise<void> {
	const { meta } = await ctx.snapshot();
	await ctx.call('core.meta', { label: '3D file', patch: { ext: { ...meta.ext, mesh: kept }, ...extra } });
}

/** The file above, the model below, with numbers. */
export async function compared(ctx: ToolContext, opened: Opened, views?: string[], show?: string): Promise<ToolOutput> {
	const take = await current(ctx), painted = Object.values(take.snapshot.pixels ?? {}).some((data) => data.some((v, i) => i % 4 === 3 && v > 25));
	const names = views ?? ['front_left', 'front', 'left', 'back_right'], mode = show === 'silhouette' || show === 'clay' ? show : show === 'colour' || painted ? 'textured' : 'clay';
	const { image, close } = besides(opened, take.snapshot, take.meshes, names, mode, names.length > 3 ? 390 : names.length > 2 ? 500 : 640);
	if (mode === 'silhouette') remember(ctx, take, 'silhouette', names);
	const missing = uncovered(opened, take.snapshot).filter(({ share }) => share > 0.3);
	return {
		text: [
			`${take.snapshot.cubes.length} cubes. Outlines that match: ${close.map(({ view, outline }) => `${view} ${Math.round(outline * 100)}%`).join(', ')}. This tells whether size and place are right, nothing about how good it looks: below 60% something is missing or in the wrong place, and a model improved by hand may well have less than this one.`,
			...(missing.length ? [`Little of these is there: ${list(missing.map(({ name, share }) => `${name} (${Math.round(share * 100)}% uncovered)`), 6)}.`] : []),
		].join('\n'),
		images: [asPng(image, 'the file above, the model below')],
	};
}
