import type { Diff, Envelope, Finding, ItemChange, ItemHead, Json, PixelChange } from '@bbmcp/contract';

export interface RenderLimits {
	/** Lines per diff block. */
	lines: number;
	/** Characters per diff block. */
	block: number;
	/** Characters for the tool's own text. */
	text: number;
}
export const DEFAULT_LIMITS: RenderLimits = { lines: 24, block: 4000, text: 7000 };

/** Turns an envelope into the text the AI reads. Everything that is cut says so. */
export function renderEnvelope(envelope: Envelope, limits: RenderLimits = DEFAULT_LIMITS): string {
	const out: string[] = [];
	const where = envelope.project ? `${envelope.project}${envelope.rev === undefined ? '' : ` · rev ${envelope.rev}`}` : '';
	if (envelope.error) {
		out.push(`${envelope.error.code}: ${envelope.error.message}`);
		if (envelope.error.next) out.push(`Do next: ${envelope.error.next}`);
		if (where) out.push(where);
	} else {
		out.push(where ? `ok · ${where}` : 'ok');
	}
	if (envelope.reset) out.push('Your picture of this model is out of date (Blockbench restarted or too much happened). Call bb_context before editing.');
	if (envelope.text) out.push(envelope.whole ? envelope.text : cut(envelope.text, limits.text));
	block(out, 'Changed by this call:', envelope.changed, limits);
	block(out, 'THE USER EDITED since your last call. Keep these changes and build on them:', envelope.userEdits, limits);
	block(out, 'Changed by another AI session:', envelope.peerEdits, limits);
	block(out, 'Changed outside the undo history (project settings, a reloaded file or another plugin):', envelope.externalEdits, limits);
	if (envelope.snapped?.length) {
		out.push('Adjusted to fit the target:');
		for (const snap of envelope.snapped.slice(0, limits.lines)) out.push(`  ${snap.ref} ${snap.field}: asked ${show(snap.asked)}, got ${show(snap.got)}`);
		more(out, envelope.snapped.length, limits.lines);
	}
	if (envelope.findings?.length) {
		out.push('New findings:');
		for (const finding of envelope.findings) out.push(`  ${renderFinding(finding)}`);
		if (envelope.moreFindings) out.push(`  … ${envelope.moreFindings} more, see bb_review`);
	}
	if (envelope.resolved?.length) out.push(`Fixed: ${envelope.resolved.join(', ')}`);
	if (envelope.next) out.push(`Next: ${envelope.next}`);
	return out.join('\n');
}

export function renderFinding(finding: Finding): string {
	const refs = finding.refs.length > 4 ? `${finding.refs.slice(0, 4).join(', ')} +${finding.refs.length - 4}` : finding.refs.join(', ');
	const numbers = finding.measured ? ` (${finding.measured}${finding.limit ? `, limit ${finding.limit}` : ''})` : '';
	return `[${finding.severity}] ${finding.rule}${refs ? ` ${refs}` : ''}: ${finding.message}${numbers}${finding.fix ? ` Fix: ${finding.fix}` : ''}`;
}

function block(out: string[], title: string, diff: Diff | undefined, limits: RenderLimits): void {
	if (!diff) return;
	const lines = renderDiff(diff);
	if (!lines.length) return;
	let shown = 0;
	for (let left = limits.block; shown < Math.min(lines.length, limits.lines); shown++) {
		left -= lines[shown].length;
		if (left < 0 && shown) break;
	}
	out.push(title, ...lines.slice(0, shown).map((line) => `  ${line}`));
	more(out, lines.length, shown);
}
function more(out: string[], total: number, limit: number): void {
	if (total > limit) out.push(`  … ${total - limit} more lines left out, see bb_changes`);
}

/** Where a face looks on the texture. Dozens of these say one thing: the layout changed. */
const SKIN = /^(uvOffset|mirrorUv|(north|east|south|west|up|down)\.(uv|rotation|texture|enabled))$/;
/** Room of our own features in the project notes. The tool that wrote there says what it means. */
const isNote = (key: string) => key.startsWith('ext.');

export function renderDiff(diff: Diff): string[] {
	const changed = diff.changed.map((change) => ({ ...change, fields: Object.fromEntries(Object.entries(change.fields).filter(([key]) => !isNote(key))) })).filter((change) => Object.keys(change.fields).length);
	const skins = changed.filter((change) => change.kind === 'cube' && Object.keys(change.fields).every((key) => SKIN.test(key)));
	const grouped = new Set(skins.length > 3 ? skins : []);
	return [
		...diff.added.map((head) => `+ ${renderHead(head)}`),
		...changed.filter((change) => !grouped.has(change)).map((change) => `~ ${change.kind === 'project' ? 'project' : `${change.kind} ${change.ref}`}: ${renderFields(change)}`),
		...(grouped.size ? [`~ ${grouped.size} cubes, only UV or texture: ${skins.slice(0, 6).map((change) => change.ref).join(', ')}${grouped.size > 6 ? ` and ${grouped.size - 6} more` : ''}`] : []),
		...diff.removed.map((head) => `- ${head.kind} ${head.ref}`),
	];
}
function renderHead(head: ItemHead): string {
	return `${head.kind} ${head.ref}${head.parent ? ` in ${head.parent}` : ''}${head.note ? ` (${head.note})` : ''}`;
}
function renderFields(change: ItemChange): string {
	const keys: string[] = [];
	let entries = Object.entries(change.fields);
	if (change.kind === 'animation') [keys[0], entries] = splitKeys(entries);
	const faces = entries.filter(([key]) => /^\w+\.(uv|texture)$/.test(key));
	if (faces.length > 2) {
		entries = entries.filter((entry) => !faces.includes(entry));
		keys.push(`${[...new Set(faces.map(([key]) => key.split('.')[1]))].join(' and ')} of ${new Set(faces.map(([key]) => key.split('.')[0])).size} faces`);
	}
	const shown = entries.slice(0, 8).map(([key, [from, to]]) => {
		if (key === 'pixels') {
			const { rect, count } = to as unknown as PixelChange;
			return `${count} px painted inside x${rect[0]} y${rect[1]} ${rect[2]}x${rect[3]}`;
		}
		if (from === null) return `${key} set to ${show(to)}`;
		if (to === null) return `${key} ${show(from)} removed`;
		return `${key} ${show(from)} → ${show(to)}`;
	});
	if (entries.length > 8) shown.push(`${entries.length - 8} more fields`);
	return [...shown, ...keys].filter(Boolean).join('; ');
}
/** Keyframes by the dozen say less than "head rotation: 4 keys changed". Few of them stay as they are. */
function splitKeys(entries: [string, [Json, Json]][]): [string, [string, [Json, Json]][]] {
	const tracks = new Map<string, { added: number; changed: number; removed: number }>();
	const rest: typeof entries = [];
	const isKey = ([path]: (typeof entries)[number]) => /\.(rotation|position|scale)@/.test(path);
	if (entries.filter(isKey).length <= 4) return ['', entries];
	for (const entry of entries) {
		const [path, [from, to]] = entry;
		const track = isKey(entry) && /^(.*)\.(rotation|position|scale)@/.exec(path);
		if (!track) {
			rest.push(entry);
			continue;
		}
		const name = `${track[1]} ${track[2]}`;
		const count = tracks.get(name) ?? { added: 0, changed: 0, removed: 0 };
		count[from === null ? 'added' : to === null ? 'removed' : 'changed']++;
		tracks.set(name, count);
	}
	const lines = [...tracks].map(([name, count]) => `${name}: ${Object.entries(count).filter(([, n]) => n).map(([what, n]) => `${n} ${n === 1 ? 'key' : 'keys'} ${what}`).join(', ')}`);
	return [`${lines.slice(0, 16).join('; ')}${lines.length > 16 ? `; ${lines.length - 16} more tracks` : ''}`, rest];
}

function show(value: unknown): string {
	const text = typeof value === 'string' ? value : JSON.stringify(value as Json, (_key, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
	return cut((text ?? 'nothing').replace(/\s+/g, ' '), 90);
}
function cut(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max)}… (${text.length - max} characters left out)`;
}
