import { ToolError } from '@bbmcp/contract';
import { defineFeature, defineTool, z } from '../../core/api.ts';
import { detailLines } from './details.ts';
import { idsOf, netLines, stepLines, type History } from './history.ts';
import { capped, clipLines, fullTree, headLines, marksOf, pictureLines, treeLines } from './outline.ts';
import { BUDGET, page } from './text.ts';
import type { View } from './view.ts';

const skip = z.number().int().min(0).default(0).describe('Continue a long answer: the number it told you');

const context = defineTool({
	name: 'bb_context',
	title: 'Read the model',
	description: [
		'The model as it is right now: size, tree of bones and cubes with handles, textures, animations, plus what the user is doing (selection, mode, locks). When the user says "this one" or "here", look at their selection in the answer.',
		'A cube reads `skull~c00001 8x5x6 at -4,7,-9`: size, then lowest corner. Coordinates ignore bone rotations. [user edit, rev 12] marks what the user last changed by hand: keep it.',
		'Big models are shown from the top down and closed bones say what is inside. Pass `parts` for everything about single parts: a bone lists all it contains, a cube its faces and UV, a texture which face uses which pixels, an animation its keyframes.',
		'You do not need it to notice edits by the user: every answer of every tool reports those.',
	].join('\n'),
	scope: 'project',
	effect: 'read',
	input: {
		parts: z.array(z.string().min(1)).min(1).max(12).optional().describe('Handles of bones, cubes, textures or animations to show in full. Default: the whole model in short.'),
		skip,
	},
	async run({ parts, skip }, ctx) {
		const snapshot = await ctx.snapshot();
		const { value: view } = await ctx.call<View>('context.view');
		const marks = marksOf(snapshot, view);
		if (parts || skip) {
			const lines = parts ? detailLines(snapshot, parts, marks) : fullTree(snapshot, marks);
			if (skip >= lines.length) throw new ToolError('BAD_INPUT', `skip is ${skip}, but there are only ${lines.length} lines.`, 'Leave skip out to start again.');
			const { lines: shown, rest } = page(lines, skip, BUDGET);
			return { text: [...shown, ...(rest === null ? [] : [`… ${lines.length - rest} more lines: call again with skip: ${rest}`])].join('\n') };
		}
		const head = headLines(snapshot, view, ctx.project().active);
		const tail = [...capped(pictureLines(snapshot, marks), 12, 'textures'), ...capped(clipLines(snapshot, marks), 16, 'animations')];
		const used = [...head, ...tail].reduce((sum, line) => sum + line.length + 1, 0);
		return { text: [...head, ...treeLines(snapshot, marks, view, BUDGET - used), ...tail].join('\n') };
	},
});

const changes = defineTool({
	name: 'bb_changes',
	title: 'What changed, and who did it',
	description: [
		'The change history of the model with authors: the user, you, another AI session, or unknown (a file reloaded from disk, another plugin). Every tool answer already reports news once; use this to read what was left out there, to look back, or to see how a part got the way it is.',
		'Without `since`: single steps, newest first. With `since`: the sum of all changes after that revision per author, old and new values.',
	].join('\n'),
	scope: 'project',
	effect: 'read',
	input: {
		since: z.number().int().min(0).optional().describe('Revision to compare with, e.g. the one of your last answer'),
		by: z.enum(['all', 'user', 'me', 'other']).default('all').describe('Whose changes. other: another AI session or unknown author'),
		part: z.string().optional().describe('Only changes of this bone, cube, texture or animation. Works for deleted parts, too.'),
		skip,
	},
	async run({ since, by, part, skip }, ctx) {
		const { value: history } = await ctx.call<History>('context.entries', { after: since ?? 0 });
		if (since !== undefined && since > history.rev) throw new ToolError('BAD_INPUT', `The model is at revision ${history.rev}; ${since} does not exist yet.`, 'Use a revision from an earlier answer. They start again when Blockbench restarts.');
		const ids = part === undefined ? undefined : idsOf(history, part);
		const question = { since, by, ids, skip };
		const lines = since === undefined ? stepLines(history, question) : netLines(history, question);
		const start = (since ?? 0) + 1;
		// Nothing before the oldest entry is known, except when the journal is complete.
		if (history.oldest > start && history.oldest > 1) lines.push(`The history starts at rev ${history.oldest}; what happened before is not recorded any more.`);
		if (!lines.length) lines.push(`No ${by === 'all' && !part ? '' : 'such '}changes${part ? ` of ${part}` : ''}${since === undefined ? ' recorded yet' : ` since rev ${since}`}.`);
		return { text: lines.join('\n') };
	},
});

export default defineFeature({ id: 'context', tools: [context, changes] });
