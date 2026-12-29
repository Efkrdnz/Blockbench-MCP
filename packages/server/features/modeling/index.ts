import { ToolError } from '@bbmcp/contract';
import type { Applied } from '../../../plugin/features/modeling/wire.ts';
import { defineFeature, defineTool, z, type Snapshot, type ToolContext, type ToolOutput } from '../../core/api.ts';
import { review } from '@bbmcp/quality';
import { planBuild, type Plan } from './build.ts';
import { Draft, type DraftBone } from './draft.ts';
import { planEdit } from './edit.ts';
import { contact, joints, proportions, symmetry } from './measure.ts';
import { RULER } from './ruler.ts';
import { buildInput, editInput } from './schema.ts';
import { exportSpec } from './spec.ts';

/** Works out the whole change first, then sends it. If the model moved on in between, it is worked out again. */
async function carryOut(ctx: ToolContext, plan: (snapshot: Snapshot) => Plan): Promise<ToolOutput> {
	for (let attempt = 0; attempt < 5; attempt++) {
		const { change, snaps, lines, once } = plan(await ctx.snapshot());
		const nothing = !change.create.length && !change.update.length && !change.shift.length && !change.remove.length && !change.order.length;
		if (nothing) return { text: ['The model already is like that, nothing was changed.', ...lines].join('\n'), snapped: snaps.list };
		const { value } = await ctx.call<Applied>('modeling.apply', change);
		if (value.stale) continue;
		const news = unsaid(ctx, [...once, ...(await atRest(ctx, new Set([...change.create, ...change.update].map(({ uuid }) => uuid))))]);
		return { text: [...lines, ...news].join('\n'), snapped: snaps.list };
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}

/** Two bones that share a plane may be meant (one hides while the other shows), so the check only keeps a note. Whoever just built them should know. */
async function atRest(ctx: ToolContext, touched: Set<string>): Promise<string[]> {
	const { textures } = await ctx.snapshot();
	const snapshot = await ctx.snapshot(textures.length ? { pixels: true } : undefined);
	const mine = new Set(snapshot.cubes.filter(({ uuid }) => touched.has(uuid)).map(({ ref }) => ref));
	const note = review(snapshot, { stage: 'final', rules: ['geo.zfight'] }).findings.find(({ severity, refs }) => severity === 'note' && refs.some((ref) => mine.has(ref)));
	return note ? [`${note.message} ${note.fix}`] : [];
}
/** Leaves out what this session has been told about this project before. */
function unsaid(ctx: ToolContext, lines: string[]): string[] {
	const said = (ctx.session.data.get('modeling') as Set<string> | undefined) ?? new Set<string>();
	ctx.session.data.set('modeling', said);
	const key = (line: string) => `${ctx.project().uuid} ${line}`;
	const out = lines.filter((line) => !said.has(key(line)));
	for (const line of out) said.add(key(line));
	return out;
}

const build = defineTool({
	name: 'bb_build',
	title: 'Build bones and cubes',
	description: [
		'Builds a part or a whole model in one undo step: bones, cubes, chains, joints and the other side.',
		'- Think in big, medium and small shapes. How much form to build is the level of detail in the brief (bb_brief): standard takes as few cubes as the silhouette needs, higher levels add real form. What stands out by less than 1 px is paint at every level.',
		'- Coordinates are absolute pixels, y up, front is -z, the creature\'s own left is -x. Block models live in 0..16.',
		'- Leave `pivot` out. The joint is found where a part meets its parent. For a jaw, lid or wing name the hinge edge with `joint`.',
		'- `on` puts a cube flush on another one, without gaps or arithmetic.',
		'- `chain` makes anything that bends and tapers, never place rotated cubes yourself. `segments` is one row of cubes: tail, horn, branch. `blade` is for fang, claw, sickle, tusk: both outlines run on without steps, in 6 to 10 cubes. `sword` is for every long blade, straight or curved: thick back, thin edge and a real point, {"name":"blade","at":[8,-1,8],"direction":"top","toward":"right","sword":{"length":33,"width":5,"upper":4,"curve":5.5}}.',
		'- `repeat` on a cube or chain makes a row in one line: teeth, ribs, fingers, spines. `trim` gives a plate, door or lid a raised border.',
		'- Build left_ parts and set mirror: true for the right ones.',
		'- Sizes snap to whole pixels (chain segments to half pixels where angles are free), positions to half pixels, angles to what the target can show. Every adjustment is reported.',
		'- replace: true reshapes parts that already exist and keeps their animations and textures.',
		'Example: {"label":"leg and tusk","bones":[{"name":"left_leg","parent":"body","mirror":true}],"cubes":[{"name":"left_leg","bone":"left_leg","from":[-4,0,-2],"size":[4,6,4]}],"chain":[{"name":"left_tusk","bone":"jaw","at":[-3,8,-12],"direction":"front","toward":"top","taper":1,"segments":[{"length":4,"width":3},{"length":3,"bend":35},{"length":3,"bend":35}],"mirror":true}]}',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: buildInput,
	run: (input, ctx) => carryOut(ctx, (snapshot) => planBuild(snapshot, input)),
});

const edit = defineTool({
	name: 'bb_edit',
	title: 'Change, copy, mirror or remove parts',
	description: [
		'Changes existing bones and cubes in one undo step. Order: change, remove, copy, mirror. So one call can reshape a left leg and bring the right one in line.',
		'- change: set only the fields that should differ. `move` takes a bone with everything inside. `size` keeps the lowest corner (centred parts stay centred) unless `hold` names what stays, e.g. hold: "top" shortens a leg from below.',
		'- mirror: an existing twin is reshaped but keeps its UV and whatever only it has. List deliberate differences in `keep`.',
		'- For one deliberate asymmetry, mirror first and then change a single part on one side.',
		'- remove takes bones with everything inside, and their animation tracks.',
		'Parts go by handle, or by name where only one part has it. A bone and a cube of the same name: size, from, inflate and hold mean the cube, pivot and joint the bone.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: editInput,
	run: (input, ctx) => carryOut(ctx, (snapshot) => planEdit(snapshot, input)),
});

const measure = defineTool({
	name: 'bb_measure',
	title: 'Measure the model',
	description: [
		'Numbers a picture does not show. Changes nothing.',
		'- proportions: overall size in blocks, size and share of every part, next to the vanilla models closest in size.',
		'- joints: which pivots are not where a part meets the next one, where they should be, and which parts hang in the wrong bone.',
		'- contact: what touches, overlaps or floats. Without refs it finds loose pieces, with one ref its neighbours, with several the distances between them.',
		'- symmetry: which pairs match, which differ and what stands on one side only.',
		'- spec: the model, or one bone, as input for bb_build. Use it to rebuild, vary or carry over a part.',
	].join('\n'),
	scope: 'project',
	effect: 'read',
	input: {
		what: z.enum(['proportions', 'joints', 'contact', 'symmetry', 'spec']).default('proportions').describe('What to measure'),
		refs: z.array(z.string()).max(8).default([]).describe('contact: parts to compare. joints: only these bones. spec: one bone or cube'),
		compare: z.string().optional().describe(`proportions: a vanilla model to stand next to: ${RULER.map((v) => v.name).join(', ')}`),
		part: z.number().int().min(1).default(1).describe('spec: long models come in several parts'),
	},
	async run({ what, refs, compare, part }, ctx) {
		const snapshot = await ctx.snapshot();
		switch (what) {
			case 'proportions':
				return { text: proportions(snapshot, compare) };
			case 'joints': {
				const draft = new Draft(snapshot);
				return { text: joints(snapshot, refs.length ? refs.map((ref): DraftBone => draft.bone(ref)) : null, draft) };
			}
			case 'contact':
				return { text: contact(snapshot, refs) };
			case 'symmetry':
				return { text: symmetry(snapshot) };
			case 'spec': {
				if (refs.length > 1) throw new ToolError('BAD_INPUT', 'spec takes one bone or cube, or nothing for the whole model.');
				const { spec, part: shown, parts, skipped } = exportSpec(snapshot, { of: refs[0], part });
				return {
					text: [
						parts > 1 ? `Part ${shown} of ${parts}. Build them in this order.` : 'Input for bb_build:',
						JSON.stringify(spec),
						...(skipped.length ? [`Not included, because bb_build makes bones and cubes only: ${skipped.join(', ')}.`] : []),
					].join('\n'),
					...(shown < parts ? { next: `bb_measure with what: "spec"${refs[0] ? `, refs: ["${refs[0]}"]` : ''}, part: ${shown + 1}` } : {}),
				};
			}
		}
	},
});

export default defineFeature({ id: 'modeling', tools: [build, edit, measure] });
