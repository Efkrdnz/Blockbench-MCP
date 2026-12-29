import { sameJson, type ProjectMeta } from '@bbmcp/contract';
import { readMeta, writeMeta } from './meta.ts';

/**
 * Our notes are not part of Blockbench's undo history. Many tools write down what they built right after building it: which part of the picture is
 * which bone, new ramps, the recipe of a clip. Such notes belong to the undo step of that call. They go and come back with it, also when the user
 * presses Ctrl+Z. Otherwise the next call would build on parts that are not there any more.
 */
interface Kept {
	owner: string;
	/** Per field, and per feature inside `ext`: what it was before the step, and what the step made of it. */
	fields: Map<string, { was: unknown; now: unknown }>;
}
const kept = new WeakMap<object, Kept>();

const lastStep = (): object | undefined => Undo.history[Undo.index - 1];
const flat = (meta: ProjectMeta): Record<string, unknown> => {
	const { ext, ...rest } = meta;
	return { ...rest, ...Object.fromEntries(Object.entries(ext ?? {}).map(([key, value]) => [`ext.${key}`, value])) };
};
const same = (a: unknown, b: unknown) => sameJson((a ?? null) as never, (b ?? null) as never);

/** `owner`: AI session and tool. Only notes of the same owner join the step. */
export function ownStep(step: object, owner: string): void {
	kept.set(step, { owner, fields: new Map() });
}
export function noteChange(owner: string, before: ProjectMeta, after: ProjectMeta): void {
	const step = lastStep(), own = step && kept.get(step);
	if (!own || own.owner !== owner) return;
	const [old, now] = [flat(before), flat(after)];
	for (const key of new Set([...Object.keys(old), ...Object.keys(now)])) {
		if (key === 'v' || key === 'locks' || same(old[key], now[key])) continue;
		own.fields.set(key, { was: own.fields.has(key) ? own.fields.get(key)!.was : old[key], now: now[key] });
	}
}
/** Called after Blockbench has undone or redone a step. What somebody has written since then stays. */
export function moveNotes(project: BB.Project, step: object | undefined, direction: 'undo' | 'redo'): void {
	const own = step && kept.get(step);
	if (!own?.fields.size) return;
	const meta = readMeta(project), now = flat(meta), out = { ...meta, ext: { ...meta.ext } } as unknown as Record<string, unknown> & { ext: Record<string, unknown> };
	let moved = false;
	for (const [key, change] of own.fields) {
		const [from, to] = direction === 'undo' ? [change.now, change.was] : [change.was, change.now];
		if (!same(now[key], from)) continue;
		const [place, name] = key.startsWith('ext.') ? [out.ext, key.slice(4)] : [out, key];
		if (to === undefined) delete place[name];
		else place[name] = structuredClone(to);
		moved = true;
	}
	if (!moved) return;
	if (!Object.keys(out.ext).length) delete (out as Record<string, unknown>).ext;
	writeMeta(project, out as unknown as ProjectMeta);
}
