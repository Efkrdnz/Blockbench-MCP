import { allItems, parseRef, resolveRef, stageIndex, ToolError, type Finding, type Ref, type Snapshot, type StageId } from '@bbmcp/contract';
import { review, sameShape, shapeOf, type Shape } from '@bbmcp/quality';
import type { Look, ToolContext } from '../../core/api.ts';
import { renderFinding } from '../../core/render.ts';

/** What this AI session knows about one project. */
export interface Memory {
	epoch: string;
	/** Outline-relevant shape by revision, oldest first. An entry holds until the next one. */
	shapes: { rev: number; shape: Shape }[];
	/** Open findings by area, as of the last check. Missing: never checked. */
	known: Map<string, Map<string, Finding>>;
	hinted: boolean;
	/** Has been let through once. After that only a new outline asks for another look, not a cloth that hangs differently. */
	opened: boolean;
}
const KEY = 'quality';

export function memoryOf(ctx: ToolContext, uuid: string, epoch: string): Memory {
	const all = (ctx.session.data.get(KEY) as Map<string, Memory> | undefined) ?? new Map<string, Memory>();
	ctx.session.data.set(KEY, all);
	let memory = all.get(uuid);
	// Revisions start over with a new epoch, so nothing remembered about them is worth keeping.
	if (!memory || memory.epoch !== epoch) all.set(uuid, (memory = { epoch, shapes: [], known: new Map(), hinted: memory?.hinted ?? false, opened: memory?.opened ?? false }));
	return memory;
}
/** Called before every tool, so that the shape behind each revision the AI may have looked at is known. */
export function noteShape(memory: Memory, rev: number, shape: Shape): void {
	const last = memory.shapes[memory.shapes.length - 1];
	if (last && sameShape(last.shape, shape)) return;
	memory.shapes.push({ rev, shape });
	if (memory.shapes.length > 200) memory.shapes.shift();
}
const shapeAt = (memory: Memory, rev: number) => memory.shapes.filter((entry) => entry.rev <= rev).pop()?.shape;

/** Has this AI seen the black outline of the model as it is now, from two sides, whole and at rest? */
export function sawOutline(looks: readonly Look[], uuid: string, memory: Memory, shape: Shape): boolean {
	const sides = new Set(looks
		.filter((look) => look.project === uuid && look.epoch === memory.epoch && look.kind === 'silhouette' && sameShape(shapeAt(memory, look.rev) ?? [], shape, memory.opened ? 0.3 : 0.12))
		.flatMap((look) => look.views.filter((view) => !/partial/.test(view))));
	return sides.size >= 2;
}

export async function requireOutline(ctx: ToolContext, before: string): Promise<void> {
	const snapshot = await ctx.snapshot();
	const { uuid } = ctx.project();
	const memory = memoryOf(ctx, uuid, snapshot.epoch), shape = shapeOf(snapshot);
	noteShape(memory, snapshot.rev, shape);
	if (sawOutline(ctx.session.looks, uuid, memory, shape)) return void (memory.opened = true);
	throw new ToolError('GATE', `You have not seen the silhouette of the current shape, so it is too early ${before}.`, 'Call bb_look with show "silhouette" from the front and the side. If a stranger could not name the thing, fix the big shapes first.');
}

/** What the target can load is the export's own business: it knows which target was asked for, and says it better. */
const FIT = new Set(['geo.bounds', 'geo.odd_angle', 'rig.names']);
/** Errors that stand in the way of an export. Judged as finished, whatever the stage says. */
export async function standingErrors(ctx: ToolContext): Promise<Finding[]> {
	const snapshot = await ctx.snapshot({ pixels: true });
	return review(snapshot, { stage: 'final' }).findings.filter((finding) => finding.severity === 'error' && !FIT.has(finding.rule));
}
export async function requireNoErrors(ctx: ToolContext): Promise<void> {
	const errors = await standingErrors(ctx);
	if (!errors.length) return;
	const shown = errors.slice(0, 5).map((finding) => `\n  ${renderFinding(finding)}`).join('');
	throw new ToolError('GATE', `${errors.length === 1 ? 'One error stands' : `${errors.length} errors stand`} between this model and an export:${shown}${errors.length > 5 ? `\n  and ${errors.length - 5} more, see bb_review` : ''}`, 'Fix them and export again. Only the user can let an error through (bb_waive with user_approved).');
}

export const PAINTING: StageId = 'colour_block';
export const isPainting = (stage: StageId | undefined) => stageIndex(stage) >= stageIndex(PAINTING);
export const nameOfRef = (ref: string) => parseRef(ref).name;
/** A bone and its only cube often have the same name. A bare name means both of them here. */
export function partsNamed(snapshot: Snapshot, part: string): Ref[] {
	const items = allItems(snapshot);
	const same = items.filter((item) => item.name === part);
	return same.length > 1 ? same.map((item) => item.ref) : [resolveRef(items, part, 'part').ref];
}
