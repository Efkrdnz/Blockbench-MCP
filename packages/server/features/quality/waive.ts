import { ToolError, type Waiver } from '@bbmcp/contract';
import { covers, review } from '@bbmcp/quality';
import { defineTool, z } from '../../core/api.ts';
import { matching } from './review.ts';
import { nameOfRef, partsNamed } from './gates.ts';

export const waive = defineTool({
	name: 'bb_waive',
	title: 'Keep something a check complains about',
	description: 'Records that a finding stays on purpose, with the reason. It counts for exactly the parts that are affected now, is stored in the project, and is listed with its reason in every bb_review, so the user can read it. Say what the design gains; "looks fine" is no reason. Errors break the model in the game: only the user can decide to keep one. remove takes a waiver back.',
	scope: 'project',
	effect: 'write',
	input: {
		rule: z.string().describe('Rule id from the finding, e.g. geo.floating'),
		parts: z.array(z.string()).min(1).optional().describe('Handles from the finding. Default: everything this rule complains about now'),
		reason: z.string().trim().max(300).optional().describe('Why it is better this way. Needed unless you remove a waiver'),
		user_approved: z.boolean().default(false).describe('Set only when the user has said in this conversation that this error may stay'),
		remove: z.boolean().default(false).describe('Take the waiver for this rule back'),
	},
	async run(input, ctx) {
		const [rule, ...others] = matching([input.rule]);
		if (others.length) throw new ToolError('BAD_INPUT', `"${input.rule}" is a group of rules.`, 'Waive one rule at a time.');
		const snapshot = await ctx.snapshot({ pixels: true, motion: rule.startsWith('anim.') || undefined });
		const parts = input.parts?.flatMap((part) => partsNamed(snapshot, part));
		const old = snapshot.meta.waivers ?? [];
		const save = (waivers: Waiver[], label: string) => ctx.call('core.meta', { label, patch: { waivers: waivers.length ? waivers : null } });

		if (input.remove) {
			const kept = old.filter((waiver) => waiver.rule !== rule || (parts && !parts.some((ref) => waiver.refs?.includes(ref))));
			if (kept.length === old.length) throw new ToolError('NOT_FOUND', `Nothing is waived for ${rule}.`);
			await save(kept, `Waiver removed: ${rule}`);
			return { text: `${rule} is checked again.` };
		}
		if (!input.reason || input.reason.length < 12) throw new ToolError('BAD_INPUT', 'A waiver needs a reason the user can follow.', 'Say what the design gains from it.');

		const hits = review(snapshot, { stage: 'final', rules: [rule], waivers: old }).findings.filter((finding) => !parts || finding.refs.some((ref) => parts.includes(ref)));
		if (!hits.length) throw new ToolError('NOT_FOUND', `${rule} has nothing to complain about${parts ? ` on ${parts.map(nameOfRef).join(', ')}` : ''}.`, 'Waivers are for findings that exist. Nothing needs to be done.');
		if (hits.some((finding) => finding.severity === 'error') && !input.user_approved) {
			throw new ToolError('GATE', `${rule} is an error: ${hits.find((finding) => finding.severity === 'error')!.message}`, 'Fix it. If you believe it must stay, ask the user, and pass user_approved only after they agreed.');
		}
		const refs = [...new Set(hits.flatMap((finding) => finding.refs))];
		const waiver: Waiver = { rule, ...(refs.length ? { refs } : {}), reason: input.user_approved ? `${input.reason} (approved by the user)` : input.reason, rev: snapshot.rev };
		// The new reason replaces an older one for the same parts.
		await save([...old.filter((w) => w.rule !== rule || !hits.every((finding) => covers(w, finding))), waiver], `Waived: ${rule}`);
		return { text: `${rule} stays${refs.length ? ` for ${refs.slice(0, 6).join(', ')}${refs.length > 6 ? ` and ${refs.length - 6} more` : ''}` : ''}: "${waiver.reason}". It comes back when other parts are affected.` };
	},
});
