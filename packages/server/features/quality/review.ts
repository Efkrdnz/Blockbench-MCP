import { ToolError, type Finding, type Snapshot } from '@bbmcp/contract';
import { stage as stageSchema } from '@bbmcp/contract/schemas';
import { review as judge, RULES, type Report } from '@bbmcp/quality';
import { defineTool, z } from '../../core/api.ts';
import { renderFinding } from '../../core/render.ts';
import { nameOfRef, partsNamed } from './gates.ts';

const MOST = { error: 12, tell: 10, note: 6 };

export const review = defineTool({
	name: 'bb_review',
	title: 'Check for AI tells and defects',
	description: [
		'Measures the whole model against what hand-made Minecraft models look like: shape, UV, pixels and movement. error: broken in the game, blocks the export. tell: looks generated; fix it, or say why it stays with bb_waive. note: worth a thought, no more.',
		'Each finding names the parts, the numbers and a way out. Only checks that fit the current stage run; pass stage "final" to judge it as finished. Changing tools already report new findings by themselves, so call this between stages and at the end.',
		'It cannot judge taste, theme or likeness: a clean review of an ugly model is still an ugly model. Look at it with bb_look as well.',
	].join('\n'),
	scope: 'project',
	effect: 'read',
	input: {
		stage: stageSchema.optional().describe('Judge as if the work were at this stage. Default: the current one'),
		parts: z.array(z.string()).min(1).optional().describe('Only findings about these bones, cubes, textures or animations'),
		rules: z.array(z.string()).min(1).optional().describe('Only these rules, e.g. tex.noise, or a group such as tex or anim'),
		notes: z.boolean().default(true).describe('Include notes'),
	},
	async run(input, ctx) {
		const rules = input.rules && matching(input.rules);
		const wants = (area: string) => !rules || RULES.some((rule) => rule.area === area && rules.includes(rule.id));
		const { meta } = await ctx.snapshot();
		if (meta.ext?.weapon) return { text: 'This weapon was made with bb_weapon, which has rules of its own: free angles, fine texels, hundreds of cubes. These checks are not for it.', next: `bb_weapon with name ${(meta.ext.weapon as { name: string }).name} and run: "check".` };
		const snapshot = await ctx.snapshot({ pixels: wants('texture') || wants('uv') || undefined, motion: wants('animation') || undefined });
		const report = judge(snapshot, { stage: input.stage, rules });
		if (input.parts) {
			const wanted = new Set(input.parts.flatMap((part) => inside(snapshot, part)));
			report.findings = report.findings.filter((finding) => finding.refs.some((ref) => wanted.has(ref)));
		}
		return write(report, snapshot, input.notes, !!(input.parts || rules));
	},
});

/** `tex` and `tex.*` stand for every texture rule. */
export function matching(wanted: readonly string[]): string[] {
	const out = wanted.flatMap((name) => {
		const hits = RULES.filter(({ id }) => id === name || id.startsWith(`${name.replace(/\.?\*?$/, '')}.`)).map(({ id }) => id);
		if (!hits.length) throw new ToolError('BAD_INPUT', `There is no rule "${name}".`, `Rules: ${RULES.map(({ id }) => id).join(', ')}.`);
		return hits;
	});
	return [...new Set(out)];
}
/** A bone stands for everything inside it. */
function inside(snapshot: Snapshot, part: string): string[] {
	return partsNamed(snapshot, part).flatMap((ref) => {
		const children = [...snapshot.bones, ...snapshot.cubes].filter((node) => node.parent === ref);
		return [ref, ...children.flatMap((node) => (node.kind === 'bone' ? inside(snapshot, node.ref) : [node.ref]))];
	});
}

function write(report: Report, snapshot: Snapshot, notes: boolean, partly: boolean) {
	const by = (severity: Finding['severity']) => report.findings.filter((finding) => finding.severity === severity);
	const [errors, tells, hints] = [by('error'), by('tell'), by('note')];
	const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	const lines = [`Judged at stage ${report.stage}, ${count(report.checked.length, 'check')}: ${count(errors.length, 'error')}, ${count(tells.length, 'tell')}, ${count(hints.length, 'note')}${report.waived.length ? `, ${report.waived.length} waived` : ''}.`];
	for (const list of [errors, tells, notes ? hints : []]) {
		if (!list.length) continue;
		const groups = alike(list), most = MOST[list[0].severity], rest = groups.slice(most).flat();
		for (const [first, ...same] of groups.slice(0, most)) lines.push(`${renderFinding(first)}${same.length ? ` The same goes for ${same.slice(0, 6).map((finding) => finding.refs[0]).join(', ')}${same.length > 6 ? ` and ${same.length - 6} more` : ''}.` : ''}`);
		if (rest.length) lines.push(`… ${rest.length} more: ${tally(rest)}. Narrow it down with rules or parts.`);
	}
	if (report.waived.length) lines.push('Waived:', ...report.waived.map(({ finding, waiver }) => `  ${finding.rule} ${finding.refs.slice(0, 3).map(nameOfRef).join(', ')}: "${waiver.reason}"`));
	if (report.blind.length) lines.push(`Could not look at: ${report.blind.join(', ')}.`);
	let next: string | undefined;
	if (errors.length) next = 'Fix the errors first. They block the export.';
	else if (tells.length) next = 'Fix the tells that change the picture most, then look again. Keep one only for a reason you could tell the user (bb_waive).';
	else if (!partly) {
		const { brief } = snapshot.meta;
		next = `Nothing measurable is wrong. Now judge by eye with bb_look: does it read as ${brief?.idea ? `"${shorten(brief.idea)}"` : 'the thing'} from 16 blocks away${brief?.focalPoint ? `, and does the eye go to ${brief.focalPoint}` : ''}?`;
	}
	return { text: lines.join('\n'), next };
}
/** Left and right, or the first and the fifth spike, usually have the same problem. Say it once. */
function alike(list: readonly Finding[]): Finding[][] {
	const groups = new Map<string, Finding[]>();
	for (const finding of list) {
		const key = finding.refs.length ? `${finding.rule} ${finding.message.replace(/left|right|front|back|north|south|east|west|-?\d+(\.\d+)?/g, '')}` : `${finding.rule} ${groups.size}`;
		groups.set(key, [...(groups.get(key) ?? []), finding]);
	}
	return [...groups.values()];
}
function tally(list: readonly Finding[]): string {
	const counts = new Map<string, number>();
	for (const { rule } of list) counts.set(rule, (counts.get(rule) ?? 0) + 1);
	return [...counts].map(([rule, n]) => (n > 1 ? `${rule} x${n}` : rule)).join(', ');
}
const shorten = (text: string) => (text.length <= 120 ? text : `${text.slice(0, text.lastIndexOf(' ', 118))} ...`);
