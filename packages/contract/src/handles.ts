import { ToolError } from './errors.ts';

/**
 * Handle for a project, bone, cube, texture or animation: `name~uuid6`, e.g. `left_arm~3f9a2c`.
 * Identity is the part after the last `~`; the name is there for people and may be stale after a rename.
 */
export type Ref = string;

const SUFFIX = /~([0-9a-f]{6})$/i;

export function makeRef(name: string, uuid: string): Ref {
	const clean = (name || 'unnamed').replace(/[\s~]+/g, '_').slice(0, 60);
	return `${clean}~${uuid.replace(/-/g, '').slice(0, 6).toLowerCase()}`;
}

export function parseRef(ref: string): { name: string; id: string | null } {
	const match = SUFFIX.exec(ref);
	if (!match) return { name: ref, id: null };
	return { name: ref.slice(0, match.index), id: match[1].toLowerCase() };
}

export interface Named {
	name: string;
	uuid: string;
}

/**
 * Finds one item by handle, full uuid or unique bare name.
 * Throws NOT_FOUND or AMBIGUOUS with the candidates listed, so the caller can fix the call without another lookup.
 */
export function resolveRef<T extends Named>(items: readonly T[], ref: string, kind = 'item'): T {
	const byUuid = items.find((item) => item.uuid === ref);
	if (byUuid) return byUuid;

	const { name, id } = parseRef(ref);
	if (id) {
		let hits = items.filter((item) => item.uuid.replace(/-/g, '').slice(0, 6).toLowerCase() === id);
		if (hits.length > 1) hits = hits.filter((item) => parseRef(makeRef(item.name, item.uuid)).name === name);
		if (hits.length === 1) return hits[0];
		if (hits.length > 1) throw ambiguous(hits, ref, kind);
	}
	const lower = ref.toLowerCase();
	const exact = items.filter((item) => item.name === ref);
	const hits = exact.length ? exact : items.filter((item) => item.name.toLowerCase() === lower);
	if (hits.length === 1) return hits[0];
	if (hits.length > 1) throw ambiguous(hits, ref, kind);

	const near = items
		.filter((item) => item.name && (item.name.toLowerCase().includes(lower) || lower.includes(item.name.toLowerCase())))
		.slice(0, 5)
		.map((item) => makeRef(item.name, item.uuid));
	throw new ToolError(
		'NOT_FOUND',
		`No ${kind} matches "${ref}".`,
		near.length ? `Close matches: ${near.join(', ')}.` : 'Call bb_context for the current handles.',
	);
}

function ambiguous(hits: readonly Named[], ref: string, kind: string): ToolError {
	const list = hits.slice(0, 8).map((item) => makeRef(item.name, item.uuid));
	return new ToolError('AMBIGUOUS', `${hits.length} ${kind}s match "${ref}".`, `Use one of: ${list.join(', ')}.`);
}
