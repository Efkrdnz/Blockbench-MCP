import type { Diff, Envelope, Finding, ItemChange, ItemHead, Json, PixelChange } from '@bbmcp/contract';

export interface RenderLimits {
	/** Lines per diff block. */
	lines: number;
	/** Characters for the tool's own text. */
	text: number;
}
export const DEFAULT_LIMITS: RenderLimits = { lines: 24, text: 7000 };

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
	if (envelope.text) out.push(cut(envelope.text, limits.text));
	block(out, 'Changed by this call:', envelope.changed, limits.lines);
	block(out, 'THE USER EDITED since your last call. Keep these changes and build on them:', envelope.userEdits, limits.lines);
	block(out, 'Changed by another AI session:', envelope.peerEdits, limits.lines);
	block(out, 'Changed outside the undo history (project settings, a reloaded file or another plugin):', envelope.externalEdits, limits.lines);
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

function block(out: string[], title: string, diff: Diff | undefined, limit: number): void {
	if (!diff) return;
	const lines = renderDiff(diff);
	if (!lines.length) return;
	out.push(title, ...lines.slice(0, limit).map((line) => `  ${line}`));
	more(out, lines.length, limit);
}
function more(out: string[], total: number, limit: number): void {
	if (total > limit) out.push(`  … ${total - limit} more lines left out, see bb_changes`);
}

export function renderDiff(diff: Diff): string[] {
	return [
		...diff.added.map((head) => `+ ${renderHead(head)}`),
		...diff.changed.map((change) => `~ ${change.kind === 'project' ? 'project' : `${change.kind} ${change.ref}`}: ${renderFields(change)}`),
		...diff.removed.map((head) => `- ${head.kind} ${head.ref}`),
	];
}
function renderHead(head: ItemHead): string {
	return `${head.kind} ${head.ref}${head.parent ? ` in ${head.parent}` : ''}${head.note ? ` (${head.note})` : ''}`;
}
function renderFields(change: ItemChange): string {
	const entries = Object.entries(change.fields);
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
	return shown.join('; ');
}

function show(value: unknown): string {
	const text = typeof value === 'string' ? value : JSON.stringify(value as Json, (_key, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
	return cut((text ?? 'nothing').replace(/\s+/g, ' '), 90);
}
function cut(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max)}… (${text.length - max} characters left out)`;
}
