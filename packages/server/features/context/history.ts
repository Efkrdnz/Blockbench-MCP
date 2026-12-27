import { diffUuids, isEmptyDiff, mergeDiffs, parseRef, type Diff, type JournalEntry } from '@bbmcp/contract';
import { renderDiff } from '../../core/render.ts';
import { BUDGET, page } from './text.ts';

/** Answer of the plugin method `context.entries`. */
export interface History {
	now: number;
	rev: number;
	oldest: number;
	entries: (JournalEntry & { mine: boolean })[];
}
export type Author = 'user' | 'me' | 'other';

export const authorOf = (entry: { actor: string; mine: boolean }): Author => (entry.actor === 'user' ? 'user' : entry.mine ? 'me' : 'other');
const NAMES: Record<Author, string> = { user: 'the user', me: 'you', other: 'unknown author' };
const nameOf = (entry: History['entries'][number]) => (entry.actor === 'ai' && !entry.mine ? 'another AI session' : NAMES[authorOf(entry)]);

export function ago(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds} s ago`;
	if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
	return `${Math.round(seconds / 360) / 10} h ago`;
}

/** Only what concerns one part. Its handle may be old or the part deleted, so the history is searched, not the model. */
export function only(diff: Diff, id: string): Diff {
	const same = (item: { uuid: string }) => item.uuid.replace(/-/g, '').toLowerCase().startsWith(id);
	return { added: diff.added.filter(same), removed: diff.removed.filter(same), changed: diff.changed.filter(same) };
}
/** The six hex digits of a handle, of a uuid, or of the one part in the history with this name. Several: all of them. */
export function idsOf(history: History, wanted: string): string[] {
	const { id } = parseRef(wanted);
	if (id) return [id];
	const compact = wanted.replace(/-/g, '').toLowerCase();
	if (/^[0-9a-f]{32}$/.test(compact)) return [compact];
	const out = new Set<string>();
	for (const { diff } of history.entries) {
		for (const item of [...diff.added, ...diff.removed, ...diff.changed]) {
			const ref = parseRef(item.ref);
			if (ref.id && ref.name.toLowerCase() === wanted.toLowerCase()) out.add(ref.id);
		}
	}
	return [...out];
}

export interface Question {
	since?: number;
	by?: 'user' | 'me' | 'other' | 'all';
	ids?: string[];
	skip: number;
}

function matching(history: History, { by = 'all', ids }: Question): History['entries'] {
	return history.entries
		.filter((entry) => by === 'all' || authorOf(entry) === by)
		.map((entry) => (ids ? { ...entry, diff: mergeDiffs(ids.map((id) => only(entry.diff, id))) } : entry))
		.filter((entry) => !isEmptyDiff(entry.diff));
}
const more = (rest: number | null) => (rest === null ? [] : [`… more: call again with skip: ${rest}`]);

/** Steps one by one, newest first. */
export function stepLines(history: History, question: Question): string[] {
	const lines = matching(history, question)
		.reverse()
		.flatMap((entry) => [`rev ${entry.rev} · ${nameOf(entry)} · ${ago(history.now - entry.at)} · ${entry.label}`, ...renderDiff(entry.diff).map((line) => `  ${line}`)]);
	const { lines: shown, rest } = page(lines, question.skip, BUDGET);
	return [...shown, ...more(rest)];
}

/** What all changes since a revision add up to, per author. Things done and undone in between are gone. */
export function netLines(history: History, question: Question): string[] {
	const lines: string[] = [];
	const groups = new Map<string, History['entries']>();
	for (const entry of matching(history, question)) groups.set(nameOf(entry), [...(groups.get(nameOf(entry)) ?? []), entry]);
	const touched = new Map<string, Set<string>>();
	for (const [name, entries] of groups) {
		const diff = mergeDiffs(entries.map((entry) => entry.diff));
		if (isEmptyDiff(diff)) continue;
		for (const uuid of diffUuids(diff)) touched.set(uuid, (touched.get(uuid) ?? new Set()).add(name));
		lines.push(`By ${name}, ${entries.length} step${entries.length === 1 ? '' : 's'}:`, ...renderDiff(diff).map((line) => `  ${line}`));
	}
	const shared = [...touched.values()].filter((names) => names.size > 1).length;
	if (shared) lines.push(`${shared} part${shared === 1 ? ' was' : 's were'} changed by more than one of them; bb_context shows how they are now.`);
	const { lines: shown, rest } = page(lines, question.skip, BUDGET);
	return [...shown, ...more(rest)];
}
