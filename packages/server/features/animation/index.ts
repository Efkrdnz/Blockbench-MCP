import { resolveRef, ToolError, type Animation, type Snapshot } from '@bbmcp/contract';
import { vec3 } from '@bbmcp/contract/schemas';
import { defineFeature, defineTool, z, type ToolContext } from '../../core/api.ts';
import { analyse, describe, table, type Plan } from './analyse.ts';
import { compose, cycleOf, ROLES, type Composed } from './compose.ts';
import { edit, OPS, type Op } from './edit.ts';
import { playbackOf, round } from './keys.ts';
import { seams } from './seams.ts';
import { Rig } from './space.ts';
import { complete, joinedOf, keepEdits, merge, recipesOf, withHandles, type Recipe } from './recipe.ts';

const tracksOf = (count: number) => `${count} ${count === 1 ? 'track' : 'tracks'}`;
const ticks = z.number().int().min(0).max(1200);
const clipNamed = (snapshot: Snapshot, ref: string) => resolveRef(snapshot.animations, ref, 'clip');

/** Vanilla exports use the clip's name as the name of a Java constant. */
function checkName(name: string, vanilla: boolean): void {
	if (vanilla && !/^[A-Za-z_]\w*$/.test(name)) throw new ToolError('TARGET_LIMIT', `"${name}" cannot be the name of a Java constant.`, 'Use letters, digits and underscores, e.g. WALK or attack_bite.');
}

/** Reads the finished clip back out of Blockbench and says what a viewer would notice first, then how the bones that matter move. */
async function measured(ctx: ToolContext, ref: string, plan: Plan | undefined, options: Parameters<typeof describe>[1], warnings: string[] = [], notes: string[] = []): Promise<string[]> {
	const snapshot = await ctx.snapshot({ motion: [ref] });
	const clip = clipNamed(snapshot, ref);
	const motion = snapshot.motion?.find((m) => m.animation === clip.ref);
	if (!motion) return [...warnings, ...notes];
	const report = analyse(snapshot, clip, motion, playbackOf(snapshot), plan);
	const remarks = [...warnings, ...report.remarks];
	return [
		...(remarks.length ? ['Look at these:', ...remarks.map((remark) => `- ${remark}`)] : ['Nothing stands out.']),
		...notes, `Measured in Blockbench, ${clip.length} ticks, ${clip.loop}:`, ...describe(report, options),
	];
}

const SIGNS = '+x: nose up, jaw shut (-x opens it), hanging leg or arm forward, tail tip down. +y: turns to its own left. +z: its own left side goes down, head to its left shoulder, hanging right arm away from the body';
const pose = z.object({
	t: ticks.describe('Tick on which the pose is reached'),
	role: z.enum(ROLES).optional().describe('What the pose is for. Sets how it is reached: windup soft, strike faster and faster, follow braking, recover soft with a small overshoot. Strike poses in a row are one movement'),
	bones: z
		.record(z.string(), z.object({
			rot: vec3.optional().describe(`Degrees added to the rest pose, for a creature that looks north. ${SIGNS}`),
			pos: vec3.optional().describe('Pixels: +x to its own right, +y up, -z forward'),
			scale: vec3.optional(),
			arc: vec3.optional().describe('Degrees the bone bows out by half way to this pose, so the path is a curve'),
			ease: z.string().optional(),
			overshoot: z.number().min(0).max(0.6).optional().describe('For this bone alone, e.g. 0 for a jaw'),
		}).nullable())
		.optional()
		.describe('Bone name or handle to its pose. A bone left out has no key here: it is on its way from its last pose to its next one, except in a hold after a strike. update: null takes it out'),
	feet: z.record(z.string(), vec3.nullable()).optional().describe('Leg bone to where its foot stands, in pixels from its rest place, -z forward. The leg is solved, and a foot bone under it stays level: its rot in bones tilts it over toes or heel. A foot that travels is lifted'),
	rest: z.boolean().optional().describe('Every bone used so far returns to rest here, except those named in bones'),
	shock: z.number().min(0).max(3).optional().describe('With hit: how hard the blow throws the arm back, default 1, 0 for a cut that passes through: the bone is there on this tick at full speed and goes on'),
	hit: z.union([z.boolean(), z.string()]).optional().describe('The blow lands on this tick: the bone that carries it arrives exactly here and the body before it. Name that bone, e.g. hammer; true guesses it'),
	hold: ticks.optional().describe('Ticks to stay. Holds of 3 or more keep creeping a little. Right after strike poses, bones and feet those moved and this pose leaves out stay for the hold too'),
	overshoot: z.number().min(0).max(0.6).optional().describe('Share of the way it goes past the pose before it calms down. Default: up to 0.08 and 4 degrees for a strike, 0.06 for recover, 0 when a strike or follow pose comes next'),
	settle: z.number().int().min(1).max(20).optional().describe('Ticks to come back from the overshoot'),
	drift: z.number().min(-0.3).max(0.3).optional(),
	ease: z.string().optional().describe('How the pose is reached, easings.net name such as easeInCubic, or hold for a jump'),
	remove: z.boolean().optional().describe('update: take this pose out'),
	move_to: ticks.optional().describe('update: put this pose on another tick'),
});

const animate = defineTool({
	name: 'bb_animate',
	title: 'Make an animation clip',
	description: [
		'Makes one clip out of layers. They see each other in this order: poses, start and end, waves, idle, walk, planted feet, steady, drag. 20 ticks are one second.',
		'Work pose to pose: 3-5 poses that tell the move (wound up away from the target, hit, carried past it, back to rest), few ticks for the strike, many before and after.',
		'overlap starts outer bones later than the body, plant and feet keep soles on the floor while the body moves, drag moves tails, ears and cloth by physics: do not key those by hand.',
		'walk makes a whole cycle with weight, trunk and neck included: give it the legs, then add drag, steady and poses on top (one pose at tick 0 of a loop is a constant lean).',
		'idle makes a body stand and live: breath, weight, a head that never quite rests. Add drag, a wave along the tail and one rare act of this creature as poses.',
		'Movement flows by itself: a bone slows down only where it turns back or is held, changes of pace are spread over a moment, a blow stops hard and rings out. So leave ease out unless a move needs its own.',
		'start and end join a one-shot clip to others: with both and no poses it is the transition (idle to walk, walk to idle), with poses a move that comes out of the idle and returns to it by itself (no rest pose at the end). Bones that no pose names go on with what those clips do.',
		'To change a clip made here pass update: true and only what is different: poses are merged by tick, bone by bone. What bb_keys or the user changed since is kept, or you are asked.',
		'Returns what looks wrong first, then how the main bones move. Look at the frames before you call it done.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		name: z.string().min(1).max(80).describe('GeckoLib: misc.idle, move.walk, attack.bite. Vanilla: a Java name such as WALK'),
		length: ticks.min(1).optional().describe('Ticks, needed for a new clip unless walk.speed decides it: idle 60-120, walk 20-40, attack 14-30. A loop returns to its pose at 0 by itself, so the last pose comes before the end'),
		loop: z.enum(['once', 'loop', 'hold']).optional().describe('Default once'),
		update: z.boolean().default(false).describe('Change the clip that has this name: everything left out stays as you wrote it last time. poses, lag and walk are merged, every other layer is replaced as a whole. bb_motion with recipe shows what is stored'),
		replace: z.boolean().default(false).describe('Rewrite the bone tracks of the clip that has this name from nothing but this call'),
		edits: z.enum(['keep', 'drop']).optional().describe('update, replace: what happens to tracks that were changed by hand and would now be written anew. drop takes all of them from the recipe. Left out: you are told which'),
		poses: z.array(pose).max(24).optional(),
		overlap: z.number().min(0).max(4).optional().describe('Ticks each bone moves after its parent, default 1. 0 for machines'),
		lag: z.record(z.string(), z.number().int().min(-20).max(20)).optional().describe('Bone to its own delay instead of the one from overlap, in ticks counted from the t of each pose: 0 arrives exactly on it, -2 two ticks before'),
		waves: z
			.array(z.object({
				bone: z.string().optional(),
				bones: z.array(z.string()).min(2).max(16).optional().describe('Instead of bone: a chain from its root to its tip, and the wave runs along it. For tails, spines, tentacles, wings'),
				step: z.number().min(0).max(100).optional().describe('bones: ticks each one comes after the one before, default a ninth of the period'),
				grow: z.number().min(0.3).max(3).optional().describe('bones: size of each wave against the one before, default 1.25'),
				channel: z.enum(['rot', 'pos', 'scale']).default('rot'),
				axis: z.enum(['x', 'y', 'z']),
				amount: z.number().describe('Degrees, pixels or scale'),
				shape: z.enum(['sine', 'breath', 'flick']).default('sine').describe('sine: highest a quarter of the period after delay. breath: in, short stop, slower out, rest. flick: one quick twitch per period, out 2 ticks after delay, back at 6'),
				period: z.number().min(2).max(1200).optional().describe('Ticks, default the whole clip'),
				delay: z.number().min(-1200).max(1200).default(0).describe('Ticks later. Let it grow from the chest outwards'),
				molang: z.boolean().default(false).describe('sine only: write a formula instead of keys'),
			}).refine(({ bone, bones }) => !bone !== !bones, 'Give either bone or bones'))
			.max(24)
			.optional(),
		idle: z
			.object({
				amount: z.number().min(0).max(3).default(1).describe('0.5 calm or huge, 1.5 nervous or out of breath'),
				weight: z.boolean().default(true).describe('Shifts its weight from leg to leg. Off for what squats, floats or lies'),
			})
			.nullable()
			.optional()
			.describe('For a loop that stands. Poses come on top of it: a stance at tick 0, an act later. Finds chest, neck, head and arms by name and plants the feet. update: null takes it out'),
		start: z.object({ clip: z.string(), t: z.number().min(0).max(1200).default(0) }).nullable().optional().describe('GeckoLib, once or hold: the clip this one comes from, and its tick. Both go on moving while they blend, until the first pose'),
		end: z.object({ clip: z.string(), t: z.number().min(0).max(1200).default(0) }).nullable().optional().describe('The clip this one leads into, met at its tick t. Blended after the last pose'),
		smooth: z.number().min(0).max(4).optional().describe('Ticks over which a change of pace is spread, default 1.5. 0 for machines, 2.5 for what drifts or swims'),
		walk: z
			.object({
				gait: z.enum(['biped', 'trot', 'walk', 'pace', 'bound']).optional().describe('Default biped for 2 legs, trot for more. walk: four separate footfalls'),
				legs: z.array(z.object({ bone: z.string(), phase: z.number().min(0).max(1).optional().describe('When it lands, share of the cycle') })).optional().describe('Default: bones called leg, paw or foot. A foot, paw or talon bone under a leg is its ankle: it stays flat while it stands and rolls off by itself'),
				knee: z.enum(['forward', 'back']).optional().describe('One way for all legs that have a shin bone. Default: the way the leg is bent at rest, else forward, and on four legs elbows in front and hocks behind point back'),
				body: z.string().optional().describe('Bone that sinks and sways. Default: the common parent of the legs'),
				speed: z.number().min(0.005).max(2).optional().describe('Blocks per tick the entity really moves. Stride and length follow from it, with length given only the stride. A mob whose movement speed attribute is 0.25 walks at about 0.14 (2.2 x its square), a player at 0.22'),
				stride: z.number().min(0.5).max(64).optional().describe('Pixels a standing foot travels. Not together with speed and length'),
				lift: z.number().min(0).max(16).optional(),
				bob: z.number().min(0).max(4).optional().describe('Pixels up and down, twice per cycle'),
				sway: z.number().min(0).max(4).optional().describe('Pixels towards the standing leg'),
				roll: z.number().min(0).max(20).optional(),
				yaw: z.number().min(0).max(25).optional(),
				arms: z.array(z.object({ bone: z.string(), amount: z.number().min(0).max(80) })).optional().describe('Arms that swing against the legs, degrees'),
				spine: z.array(z.string()).max(6).optional().describe('Bones between hips and neck that turn with the steps. Default: chest, spine, hips and the like by name. [] for none'),
				uneven: z.number().min(0).max(0.5).optional().describe('0.05-0.15 makes the right side a little weaker, 0.3 is a limp'),
				backwards: z.boolean().optional(),
				crouch: z.number().min(0).max(16).optional().describe('Pixels the body rides lower than the stride needs, default a little so that knees never lock. 0 walks tall, 3 sneaks'),
			})
			.nullable()
			.optional()
			.describe('update: null takes it out'),
		knees: z.record(z.string(), z.enum(['forward', 'back'])).optional().describe('Leg bone to the way its own knee points, in walk, plant and feet'),
		plant: z.array(z.string()).max(12).optional().describe('Leg bones whose feet stay where they stand, whatever the body does'),
		steady: z
			.array(z.object({ bone: z.string(), amount: z.number().min(0).max(1).default(0.7), late: z.number().int().min(0).max(8).default(1) }))
			.optional()
			.describe('Bones that keep their direction while their parents turn, usually the head'),
		drag: z
			.array(z.object({
				bones: z.array(z.string()).min(1).max(16).describe('One chain from its root to its tip'),
				lag: z.number().min(0.5).max(12).default(2.5).describe('Ticks it trails behind: ear 1.5, tail 2.5, heavy cloth 4'),
				bounce: z.number().min(0).max(1).default(0.4).describe('How long it swings on'),
				amount: z.number().min(0).max(3).default(1),
				max: z.number().min(1).max(120).default(35).describe('Degrees per bone'),
				avoid: z.array(z.string()).max(24).optional().describe('Bones it gives way to instead of passing through. Default: legs, body and the floor, not arms or what they hold. [] for none, best where cloth sits close to a leg and gets kicked'),
			}))
			.max(12)
			.optional(),
	},
	async run(input, ctx) {
		const snapshot = await ctx.snapshot();
		const playback = playbackOf(snapshot);
		checkName(input.name, playback.id === 'vanilla');
		const { name, update, replace, edits, length, loop, ...given } = input;
		const old = snapshot.animations.find((clip) => clip.name === name) ?? (update ? clipNamed(snapshot, name) : undefined);
		if (old && !replace && !update) throw new ToolError('BAD_INPUT', `There is already a clip called ${name} (${old.length} ticks).`, 'Pass update: true to change poses or layers of it, replace: true to rewrite it, use bb_keys for single keys, or pick another name.');
		const stored = old && (await recipesOf(ctx))[old.ref];
		if (update && !stored) throw new ToolError('BAD_INPUT', `${old!.ref} was not made with bb_animate, so there is no recipe to update.`, 'Use bb_keys to change its keys, or replace: true to make it anew.');
		const size = { length: length ?? (update ? old!.length : undefined), loop: loop ?? (update ? old!.loop : 'once') };
		const refOf = (bone: string) => resolveRef(snapshot.bones, bone, 'bone').ref;
		const { recipe, said } = update ? merge(stored!.input, given as Recipe, refOf) : { recipe: given as Recipe, said: [] };
		if (given.walk?.speed && given.walk.stride && length) throw new ToolError('BAD_INPUT', 'speed, stride and length decide each other.', 'Pass speed and at most one of the other two.');
		if (!length && recipe.walk?.speed && (!old || replace || (given.walk?.speed && !stored?.edited.length))) {
			const cycle = cycleOf({ ...recipe, walk: recipe.walk }, snapshot)!;
			if (!size.length || !recipe.poses?.some(({ t }) => t > cycle)) size.length = cycle;
		}
		if (size.length === undefined) throw new ToolError('BAD_INPUT', 'A clip needs a length.', 'Pass length in ticks, 20 are one second. For a walk also walk.speed decides it.');
		// What hangs on a body goes on hanging on it on the way from one clip to the next.
		if ((given.start || given.end) && !recipe.drag) {
			const near = await recipesOf(ctx), chains = [given.end, given.start].flatMap((edge) => (edge ? (near[resolveRef(snapshot.animations, edge.clip, 'clip').ref]?.input.drag ?? []) : []));
			recipe.drag = chains.filter((chain, i) => chains.findIndex(({ bones }) => bones.join() === chain.bones.join()) === i).map((chain) => ({ ...chain, amount: chain.amount * 0.5 }));
			if (recipe.drag.length) said.push(`drag taken over from its neighbours for ${recipe.drag.map(({ bones }) => bones[0]).join(', ')}`);
		}
		if ((given.start || given.end) && !recipe.knees) {
			const near = await recipesOf(ctx), knees = [given.end, given.start].map((edge) => edge && near[resolveRef(snapshot.animations, edge.clip, 'clip').ref]?.input.knees).find(Boolean);
			if (knees) recipe.knees = knees, said.push('knees taken over from its neighbours');
		}
		const clip = { name, length: size.length, loop: size.loop };
		const made = compose(complete(recipe, clip), snapshot, playback);
		const text: string[] = [], notes = [...made.notes];
		let { tracks } = made, kept: { bone: string; channel: Composed['tracks'][number]['channel'] }[] = [];
		if (stored?.edited.length) {
			const result = keepEdits(snapshot, old!.ref, tracks, again(() => compose(complete(stored.input, { name, length: old!.length, loop: old!.loop }), snapshot, playback).tracks), stored.edited, edits);
			({ tracks, kept } = result);
			const list = (items: typeof kept) => items.map(({ bone, channel }) => `${bone} ${channel}`).join(', ');
			if (kept.length) notes.push(`Changed by hand before and left as it was: ${list(kept)}. Feet and loose parts were worked out without these changes.`);
			if (result.lost.length) notes.push(`Changes made by hand were dropped: ${list(result.lost)}. bb_undo brings them back.`);
		} else if (old && !stored && old.tracks.length) notes.push(`${tracksOf(old.tracks.length)} that bb_animate had not made ${old.tracks.length === 1 ? 'is' : 'are'} gone. bb_undo brings them back.`);
		const feet = [...new Set((recipe.poses ?? []).flatMap((p) => Object.keys(p.feet ?? {})).map(refOf))];
		const { value } = await ctx.call<{ refs: string[] }>('animation.write', {
			label: `${old ? 'Rework' : 'Animate'} ${old?.name ?? name}`.slice(0, 60),
			clips: [{ ref: old?.ref, name: old?.name ?? name, length: clip.length, loop: clip.loop, clear: true, tracks, recipe: { input: withHandles(recipe, refOf), hit: made.hit, ...((made.hits?.length ?? 0) > 1 && { hits: made.hits }), feet }, kept }],
		});
		text.push(`${value.refs[0]}: ${tracks.reduce((sum, track) => sum + track.keys.length, 0)} keys on ${new Set(tracks.map((track) => track.bone)).size} bones.${said.length ? ` Recipe: ${said.join(', ')}.` : ''}`);
		if (made.hit) text.push(`The blow lands on tick ${made.hit.t} (${round(made.hit.t / 20, 2)} s) with ${made.hit.bone}${recipe.poses?.some(({ hit }) => typeof hit === 'string') ? '' : ' (guessed, hit takes a bone name)'}.${/death|die|dead|fall|land|hurt/i.test(name) ? '' : ' Deal the damage on that tick.'}${(made.hits?.length ?? 0) > 1 ? ` The next ones: ${made.hits!.slice(1).map(({ t, bone }) => `tick ${t} with ${bone}`).join(', ')}.` : ''}`);
		if (made.walk) {
			const { gait, stride, natural, blocks, lands } = made.walk;
			const usual = stride > natural * 1.25 ? ` (legs like these take about ${natural})` : '';
			text.push(recipe.walk?.speed
				? `${gait} for ${recipe.walk.speed} blocks per tick: ${clip.length} ticks per cycle, stride ${stride} px${usual}, ${blocks} blocks per cycle.`
				: `${gait}, stride ${stride} px${usual}, ${blocks} blocks per cycle: right for an entity that moves ${round(blocks / clip.length, 3)} blocks per tick. For another one pass walk.speed, or the feet slide.`);
			notes.push(`Feet land: ${lands.map(({ bone, tick, lifts }) => `${bone} t${tick}, lifts t${lifts}`).join('; ')}`);
		}
		text.push(...(await measured(ctx, value.refs[0], { hit: made.hit, hits: made.hits, feet, walk: !!made.walk, joined: joinedOf(recipe) }, { limit: 6 }, made.warnings, notes)));
		return { text: text.join('\n'), snapped: made.snapped, next: 'Look at the frames of the clip from the side and the front.' };
	},
});
/** The old recipe may not fit the model any more. Then there is nothing to compare with. */
function again<T>(run: () => T): T | null {
	try {
		return run();
	} catch {
		return null;
	}
}

const keyValue = z.union([z.number(), z.string().min(1).max(300)]);
const keys = defineTool({
	name: 'bb_keys',
	title: 'Change parts of a clip',
	description: [
		'Edits an existing clip in place and leaves everything else in it alone, the user\'s keys included. Several ops run in order as one undo step.',
		'set: one key {bones, channels:[one], t, v, ease}. delete: keys in from..to. shift: move keys {by}; in a loop without from/to the whole track wraps around, which is how overlap is made.',
		'retime: the stretch from..to takes {ticks} instead and later keys follow; without bones the clip changes length. scale: {factor} makes a move bigger or smaller. ease: how keys are reached.',
		'mirror: copies left bones to right bones, {by} ticks later; without bones the clip is flipped. bake: rewrites step, bezier and off-tick keys so that the game plays what Blockbench shows.',
		'smooth: takes the jolts out of any clip, also the user\'s or one from a file: spreads each change of pace over {ticks}, default 2, and writes smooth keys. Leave blows out with from and to.',
		'bones and channels left out mean all. Also renames, duplicates, removes clips and sets length and loop. bb_animate with update keeps what you change here.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		clip: z.string().describe('Clip name or handle'),
		ops: z
			.array(z.object({
				op: z.enum(OPS),
				bones: z.array(z.string()).min(1).optional(),
				channels: z.array(z.enum(['rot', 'pos', 'scale'])).min(1).optional().describe('set: default rot'),
				from: z.number().min(0).optional().describe('First tick'),
				to: z.number().min(0).optional().describe('Last tick'),
				t: ticks.optional().describe('set: tick'),
				v: z.array(keyValue).length(3).optional().describe(`set: x, y, z, added to the rest pose. pos: +x its own right, -z forward. rot, ${SIGNS}. Text is Molang, GeckoLib only`),
				ease: z.string().optional().describe('easings.net name, linear, or for set also hold (jump on this tick)'),
				by: z.number().int().min(-1200).max(1200).optional().describe('shift, mirror: ticks'),
				factor: z.number().min(-10).max(10).optional().describe('scale'),
				ticks: ticks.optional().describe('retime: new duration. smooth: 1-6'),
			}))
			.max(60)
			.default([]),
		rename: z.string().min(1).max(80).optional(),
		length: ticks.min(1).optional(),
		loop: z.enum(['once', 'loop', 'hold']).optional(),
		duplicate_as: z.string().min(1).max(80).optional().describe('Leave the clip alone and put the result into a new clip with this name'),
		remove: z.boolean().default(false).describe('Delete the clip'),
	},
	async run(input, ctx) {
		const snapshot = await ctx.snapshot();
		const playback = playbackOf(snapshot);
		const clip = clipNamed(snapshot, input.clip);
		if (input.remove) {
			if (input.ops.length || input.rename || input.duplicate_as) throw new ToolError('BAD_INPUT', 'remove cannot be combined with other changes.');
			await ctx.call('animation.write', { label: `Delete ${clip.name}`.slice(0, 60), remove: [clip.ref] });
			return { text: `Deleted ${clip.ref}.` };
		}
		for (const name of [input.rename, input.duplicate_as]) if (name) checkName(name, playback.id === 'vanilla');
		const loop = input.loop ?? clip.loop;
		const result = edit(snapshot, clip, input.ops as Op[], { length: input.length ?? clip.length, loop, playback });
		const last = Math.max(0, ...clip.tracks.filter((track) => !result.tracks.some((t) => t.bone === track.bone && t.channel === track.channel)).flatMap((track) => track.keys.map((key) => key.t)));
		if (last > result.length + 1e-6) throw new ToolError('BAD_INPUT', `There are keys up to tick ${last}, so the clip cannot end at ${result.length}.`, `Delete them in the same call: {op: "delete", from: ${result.length + 1}}, or squeeze them with op "retime".`);
		const copy = input.duplicate_as;
		const tracks = copy ? [...clip.tracks.filter((track) => !result.tracks.some((t) => t.bone === track.bone && t.channel === track.channel)), ...result.tracks] : result.tracks;
		const { value, sync } = await ctx.call<{ refs: string[] }>('animation.write', {
			label: `${copy ? 'Copy' : 'Change'} ${clip.name}`.slice(0, 60),
			clips: [{ ref: copy ? undefined : clip.ref, name: copy ?? input.rename, length: result.length, loop, tracks }],
		});
		if (copy && clip.effects?.length) result.notes.push('Sounds and particles were not copied.');
		if (!sync?.mine) return { text: [`${clip.ref} already was like that. Nothing changed.`, ...result.notes].join('\n') };
		const changed = [...new Set(result.tracks.map((track) => track.bone))];
		return { text: [`${value.refs[0]}: ${changed.length ? `${tracksOf(result.tracks.length)} rewritten` : 'changed'}.`, ...(await measured(ctx, value.refs[0], (await recipesOf(ctx))[copy ? clip.ref : value.refs[0]], { limit: 6, keys: true, only: changed.length ? changed : undefined }, [], result.notes))].join('\n') };
	},
});

const motion = defineTool({
	name: 'bb_motion',
	title: 'Measure how a clip moves',
	description: 'Reads poses that Blockbench computed for every tick. First what looks mechanical or breaks in game: everything on the same ticks, no wind-up, no fast part, a strike that turns back half way, dead stops, jumps at the loop point, sliding or sinking feet, keys the target cannot play. Then per bone how far it turns and when it is fastest and farthest, the main ones first. Use it on the user\'s clips too. With bones it lists their keys and their values tick by tick.',
	scope: 'project',
	effect: 'read',
	input: {
		clip: z.string().optional().describe('Clip name or handle. Left out: a line for every clip, and how well they lead into each other'),
		bones: z.array(z.string()).max(8).optional().describe('List these bones tick by tick'),
		from: ticks.default(0),
		to: ticks.optional().describe('Default: 40 ticks after from'),
		step: z.number().int().min(1).max(20).default(1).describe('List every tick, or every second, ...'),
		detail: z.boolean().default(false).describe('Every bone, with the ticks of its keys'),
		recipe: z.boolean().default(false).describe('Also the poses and layers bb_animate made the clip from, for an update'),
	},
	async run(input, ctx) {
		const plain = await ctx.snapshot();
		if (!plain.animations.length) return { text: 'This project has no clips.', next: 'Make one with bb_animate.' };
		const playback = playbackOf(plain), recipes = await recipesOf(ctx);
		if (!input.clip) {
			const snapshot = await ctx.snapshot({ motion: true });
			const line = (clip: Animation, i: number) => {
				const { bones, remarks } = analyse(snapshot, clip, snapshot.motion![i], playback, recipes[clip.ref]);
				return `${clip.ref}: ${clip.length} ticks, ${clip.loop}, ${bones.length} bones move, ${clip.tracks.reduce((sum, track) => sum + track.keys.length, 0)} keys${remarks.length ? `. ${remarks.length} remarks, first: ${remarks[0]}` : ''}`;
			};
			const between = seams(new Rig(plain), playback, recipes);
			return { text: [...snapshot.animations.map(line), ...(between.length ? ['From one clip to the next:', ...between] : [])].join('\n') };
		}
		const { ref } = clipNamed(plain, input.clip);
		const stored = recipes[ref];
		const refs = input.bones?.map((name) => resolveRef(plain.bones, name, 'bone').ref);
		const text = await measured(ctx, ref, stored, { limit: input.detail || refs ? 60 : 8, keys: input.detail || !!refs, only: refs });
		if (refs) {
			const snapshot = await ctx.snapshot({ motion: [ref] });
			const shown = snapshot.motion!.find((m) => m.animation === ref)!, { length } = clipNamed(snapshot, ref), to = Math.min(length, input.to ?? input.from + 40 * input.step);
			text.push(`Added to the rest pose, ticks ${input.from} to ${to}${to < length ? ` of ${length}, the rest with from and to` : ''}:`, ...table(snapshot, { ...shown, frames: shown.frames.filter(({ t }) => (t - input.from) % input.step === 0) }, refs, input.from, to));
		}
		if (input.recipe) {
			text.push(stored ? `Recipe: ${JSON.stringify(stored.input)}` : 'There is no recipe: the clip was not made with bb_animate.');
			if (stored?.edited.length) text.push(`Changed by hand since: ${stored.edited.map(({ bone, channel }) => `${bone} ${channel}`).join(', ')}.`);
		}
		return { text: text.join('\n') };
	},
});

export default defineFeature({ id: 'animation', tools: [animate, keys, motion] });
