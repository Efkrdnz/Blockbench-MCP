import { stageIndex, STAGES, type Brief, type Snapshot, type StageId } from '@bbmcp/contract';
import { stage as stageSchema } from '@bbmcp/contract/schemas';
import { DETAIL, detailOf, gatherFacts, LEVELS, review } from '@bbmcp/quality';
import { defineTool, z } from '../../core/api.ts';
import { isPainting, requireOutline } from './gates.ts';

const line = (max: number, what: string) => z.string().trim().min(3).max(max).optional().describe(what);

/** What each stage is for, and what ends it. Shown when the AI enters it. */
const STAGE_GOAL: Record<StageId, string> = {
	brief: 'Decide what it is before building anything.',
	blockout: 'Big shapes only, usually 3 to 8 cubes. Done when the silhouette alone says what it is.',
	form: 'Medium shapes, joints and names. Done when every cube earns its place and every pivot sits on its joint.',
	uv: 'One texture pixel per model pixel. Only equal parts share their skin.',
	colour_block: 'One flat shade per area. Done when the areas read apart from 16 blocks away.',
	texture: 'Clusters with a meaning, light from the top left, calm areas around one focal point.',
	anim_block: 'Key poses only. Done when each pose reads on its own.',
	anim_polish: 'Offsets, holds, overshoot and weight.',
	final: 'Take away what nobody would miss, look at it in real size, and run a last bb_review.',
};
const has = (value: Brief[keyof Brief]) => (typeof value === 'string' || Array.isArray(value) ? value.length > 0 : value !== undefined);
const WANTED: [keyof Brief, string][] = [
	['idea', 'idea: one sentence on what it is and what makes it this one and no other'],
	['forms', 'forms: which parts are flat (blade) and which are bodies, round or square (club, hammer head, shaft), and what grows around them'],
	['scale', 'scale: how big next to a player'],
	['shapes', 'shapes: the one or two forms that carry the silhouette'],
	['focalPoint', 'focal_point: where the eye goes first'],
	['ramps', 'ramps: the two or three materials with their shades'],
	['asymmetry', 'asymmetry: what use or story left on one side, or "none" when the thing is made symmetrical'],
];

export const brief = defineTool({
	name: 'bb_brief',
	title: 'Design brief and work stage',
	description: [
		'Writes down what is being made before the first cube, and says which stage the work is in. Fill it in from what the user asked for; ask them only about what changes the design. Fields you leave out stay as they are. Without arguments it shows the brief.',
		`stage moves the work on (or back, always allowed): ${STAGES.join(', ')}. Checks depend on it: nobody complains about a missing texture during blockout. Moving to colour_block or later needs a look at the silhouette of the current shape first.`,
		'detail follows the user\'s words and moves the whole work with it: how much form to build, when checks speak up, what the texture needs. Nothing said means standard.',
		'limits records exceptions you agreed on, so that checks respect them.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		idea: line(300, 'One sentence: what it is, and what makes it this one. "A toad that wears a broken lantern as a hat"'),
		scale: line(120, 'Size next to a player or block, e.g. "waist high, 1.5 blocks long"'),
		detail: z.enum(DETAIL).optional().describe('How much form the user wants, from their words in any language. plain: "simple", "vanilla style", many of them at once. standard: nothing said. detailed: "detailed", "more detail", or they list parts such as armour, fingers, teeth. showpiece: a boss, a hero item, "as detailed as possible". Do not raise it by yourself'),
		shapes: z.array(z.string().min(2).max(80)).min(1).max(4).optional().describe('The one or two forms that carry the silhouette'),
		forms: z.array(z.strictObject({
			part: z.string().trim().min(2).max(40).describe('Name that its bone or cubes will have: body, head, thorn, blade, grip'),
			section: z.enum(['flat', 'square', 'round', 'around']).describe('flat: a sheet of metal, thin from the edge (blade, axe head, guard, wing). round, square: a body, as deep as it is wide (club, mace, hammer head, staff, torch, handle, orb, log). around: grows from a body on all its sides (thorns, spikes, flanges, flames of a torch)'),
		})).min(1).max(12).optional().describe('For weapons, tools and whatever is made from a picture: what each main part is when you look along its length. A picture does not show depth, so decide it from what the thing IS before you build: wood grain, a hollow burning top, rings or straps that run around it, thorns that point at the viewer mean a body; a ground edge and a point mean a blade. One weapon can have both. If the picture leaves it open, ask the user, or build your best guess and tell them'),
		focal_point: line(120, 'Where the eye goes first, e.g. "the lantern flame"'),
		asymmetry: line(160, 'What use or story left on one side, or "none". No moss, cracks or odd boards by reflex'),
		ramps: z.array(z.string().min(2).max(120)).min(1).max(6).optional().describe('Materials with their shades dark to light, e.g. "moss: #1f3a3d #2f5a41 #4c7a3e #7a9a44"'),
		pixels: z.union([z.literal(1), z.literal(2)]).optional().describe('Texture pixels per model pixel. 1 blends in with vanilla and is the default. 2 for a rich picture or a boss weapon that the user wants to look at from near; then for the whole mod'),
		movement: line(200, 'Character of the movement, e.g. "slow and heavy, but the tongue is instant"'),
		notes: line(600, 'Anything else that was agreed with the user'),
		limits: z
			.object({
				cubes: z.number().int().min(1).max(400).optional().describe('Agreed number of cubes, for a boss for example'),
				colors: z.number().int().min(2).max(256).optional().describe('Agreed number of colours'),
				floating: z.boolean().optional().describe('Some parts hover on purpose'),
				translucent: z.boolean().optional().describe('Glass, slime or ghosts: half transparent pixels are wanted'),
			})
			.optional(),
		stage: stageSchema.optional().describe('Move the work to this stage'),
	},
	async run({ stage, focal_point, ...rest }, ctx) {
		const snapshot = await ctx.snapshot(), { meta, cubes } = snapshot;
		const given = Object.fromEntries(Object.entries({ ...rest, focalPoint: focal_point }).filter(([, value]) => value !== undefined)) as Partial<Brief>;
		if (!Object.keys(given).length && !stage) return { text: show(snapshot, meta.brief, meta.stage), next: meta.brief ? undefined : 'Write the brief before you build.' };

		const next: Brief = { ...meta.brief, ...given, idea: given.idea ?? meta.brief?.idea ?? '' };
		if (given.limits) next.limits = { ...meta.brief?.limits, ...given.limits };
		if (stage && isPainting(stage) && !isPainting(meta.stage)) {
			try {
				await requireOutline(ctx, 'to paint');
			} catch (error) {
				// What was decided is not lost because the stage has to wait.
				if (Object.keys(given).length) await ctx.call('core.meta', { label: 'Brief', patch: { brief: next } });
				throw error;
			}
		}
		// Look back while the old stage still counts.
		const open = stage && stageIndex(stage) > stageIndex(meta.stage) && meta.stage ? review(await ctx.snapshot({ pixels: true }), { brief: next }).findings.filter((f) => f.severity !== 'note') : [];

		const patch: Record<string, unknown> = {};
		if (Object.keys(given).length) patch.brief = next;
		if (stage) patch.stage = stage;
		// A brief written for a model that is already there says nothing about how far it is.
		else if (!meta.stage && next.idea && !cubes.length) patch.stage = 'brief';
		await ctx.call('core.meta', { label: stage ? `Stage: ${stage}` : 'Brief', patch });

		const text = [show(snapshot, next, (patch.stage as StageId | undefined) ?? meta.stage)];
		if (open.length) text.push(`Still open from ${meta.stage}: ${[...new Set(open.map((f) => f.rule))].join(', ')}. See bb_review.`);
		// Colours can wait until the shape stands.
		const early = stageIndex((patch.stage as StageId | undefined) ?? meta.stage) < stageIndex('uv');
		// Only a held thing is easily taken for flat. A creature has bodies anyway.
		const held = /item/.test(meta.target ?? '') || !!meta.ext?.reference;
		const missing = WANTED.filter(([key]) => !has(next[key]) && !(early && key === 'ramps') && (key !== 'forms' || held)).map(([, what]) => what);
		return { text: text.join('\n'), next: missing.length ? `Worth deciding now: ${missing.slice(0, 3).join('; ')}.` : undefined };
	},
});

/** What the level of detail means for the work at hand. */
function detailLine(snapshot: Snapshot, brief: Brief, stage: StageId | undefined): string {
	const level = detailOf(brief, snapshot.meta), { form, pass, texture, usual, most } = LEVELS[level], { kind } = gatherFacts(snapshot, { stage: 'brief', brief });
	const words = stage && stageIndex(stage) >= stageIndex('uv') ? [texture] : [form, ...(stage === 'form' && pass ? [pass] : []), `${kind === 'block' ? 'A block' : kind === 'item' ? 'An item' : 'A creature'} like this usually has ${usual[kind].join(' to ')} cubes, checks speak up above ${typeof brief.limits?.cubes === 'number' ? brief.limits.cubes : most[kind]}. That is no target.`];
	return `Detail ${level}: ${words.join(' ')}`;
}
function show(snapshot: Snapshot, brief: Brief | undefined, stage: StageId | undefined): string {
	const lines: string[] = [];
	if (stage) lines.push(`Stage ${stage}: ${STAGE_GOAL[stage]}`);
	if (!brief) return [...lines, 'There is no brief yet.'].join('\n');
	const add = (label: string, value: string | undefined) => value && lines.push(`${label}: ${value}`);
	add('Idea', brief.idea);
	add('Scale', brief.scale);
	lines.push(detailLine(snapshot, brief, stage));
	add('Seen along their length', brief.forms?.map(({ part, section }) => `${part} ${section}`).join(', '));
	add('Shapes', brief.shapes?.join(' / '));
	add('Focal point', brief.focalPoint);
	add('Asymmetry', brief.asymmetry);
	add('Ramps', brief.ramps?.join(' / '));
	add('Texture', brief.pixels === 2 ? '2 pixels per model pixel, see bb_guide fine' : undefined);
	add('Movement', brief.movement);
	add('Agreed limits', brief.limits && Object.entries(brief.limits).map(([key, value]) => `${key} ${value}`).join(', '));
	add('Notes', brief.notes);
	return lines.join('\n');
}
