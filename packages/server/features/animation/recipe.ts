import { ToolError, type Channel, type Ref, type Snapshot } from '@bbmcp/contract';
import type { ToolContext } from '../../core/api.ts';
import type { Plan } from './analyse.ts';
import type { ClipInput, Composed, PoseInput } from './compose.ts';

/** What the AI wrote, without the parts it left out. */
export type Recipe = Partial<Omit<ClipInput, 'poses' | 'walk' | 'idle' | 'start' | 'end'>> & { poses?: PoseChange[] } & { [layer in 'walk' | 'idle' | 'start' | 'end']?: ClipInput[layer] | null };
/** A pose of an update: merged into the pose on the same tick. */
export type PoseChange = Omit<PoseInput, 'bones' | 'feet'> & {
	bones?: Record<string, NonNullable<PoseInput['bones']>[string] | null>;
	feet?: Record<string, NonNullable<PoseInput['feet']>[string] | null>;
	remove?: boolean;
	move_to?: number;
};
export interface Stored extends Plan {
	input: Recipe;
	/** Tracks changed by hand since the recipe wrote them. */
	edited: { bone: Ref; channel: Channel }[];
}
type Track = Composed['tracks'][number];

/** Kept by the plugin in the project notes, for every clip that bb_animate made. Plugins before that do not have them. */
export async function recipesOf(ctx: ToolContext): Promise<Record<Ref, Stored>> {
	const { instance } = ctx.project();
	if (!ctx.peers.some((peer) => peer.instance === instance && peer.methods.includes('animation.recipes'))) return {};
	const { recipes } = (await ctx.call<{ recipes: Record<Ref, Stored> }>('animation.recipes')).value;
	return Object.fromEntries(Object.entries(recipes).map(([ref, stored]) => [ref, { ...stored, walk: !!stored.input.walk, joined: joinedOf(stored.input) }]));
}

export const joinedOf = ({ start, end }: Pick<Recipe, 'start' | 'end'>) => (start || end ? { start: !!start, end: !!end } : undefined);
export function complete({ poses = [], walk, idle, start, end, ...rest }: Recipe, clip: Pick<ClipInput, 'name' | 'length' | 'loop'>): ClipInput {
	return { overlap: 1, lag: {}, waves: [], plant: [], steady: [], drag: [], ...rest, ...clip, poses: poses as PoseInput[], walk: walk ?? undefined, idle: idle ?? undefined, start: start ?? undefined, end: end ?? undefined };
}

/** Poses are merged by tick and bone, lag and walk by name. Every other layer that is given takes the place of the old one. */
export function merge(old: Recipe, change: Recipe, refOf: (bone: string) => Ref): { recipe: Recipe; said: string[] } {
	const said: string[] = [];
	const poses = [...(old.poses ?? [])];
	const known = poses.map(({ t }) => `t${t}`).join(' ');
	/** `null` takes a bone out. One that was called by its name may come back as a handle. */
	const joined = <T extends object>(was: Record<string, T | null> = {}, more: Record<string, T | null> = {}, join: (a: T | null | undefined, b: T) => T) => {
		const out = { ...was };
		for (const [name, value] of Object.entries(more)) {
			const key = Object.keys(out).find((other) => refOf(other) === refOf(name)) ?? name;
			if (value) out[key] = join(out[key], value);
			else delete out[key];
		}
		return out;
	};
	const moved: PoseChange[] = [];
	for (const { remove, move_to, ...pose } of change.poses ?? []) {
		const at = poses.findIndex(({ t }) => t === pose.t), was = poses[at];
		if (!was && (remove || move_to !== undefined)) throw new ToolError('BAD_INPUT', `There is no pose at tick ${pose.t}.`, `The recipe has poses at ${known || 'no tick'}.`);
		if (at >= 0) poses.splice(at, 1);
		if (remove) {
			said.push(`pose t${pose.t} removed`);
			continue;
		}
		moved.push({ ...was, ...pose, t: move_to ?? pose.t, bones: joined(was?.bones, pose.bones, (a, b) => ({ ...a, ...b })), feet: joined(was?.feet, pose.feet, (_a, b) => b) });
		said.push(!was ? `pose t${pose.t} is new (the others: ${known})` : move_to === undefined ? `pose t${pose.t} changed` : `pose t${pose.t} moved to t${move_to}`);
	}
	const recipe: Recipe = { ...old, poses: [...poses, ...moved].sort((a, b) => a.t - b.t) };
	for (const layer of ['waves', 'plant', 'steady', 'drag', 'overlap', 'smooth', 'idle', 'start', 'end'] as const) {
		if (change[layer] === undefined) continue;
		Object.assign(recipe, { [layer]: change[layer] });
		said.push(`${layer} replaced`);
	}
	if (change.lag) recipe.lag = { ...old.lag, ...change.lag }, said.push('lag changed');
	if (change.knees) recipe.knees = { ...old.knees, ...change.knees }, said.push('knees changed');
	if (change.walk !== undefined) {
		const was = { ...old.walk };
		// Either of them decides the other.
		if (change.walk?.speed) delete was.stride;
		else if (change.walk?.stride) delete was.speed;
		recipe.walk = change.walk && { ...was, ...change.walk };
		said.push(change.walk ? 'walk changed' : 'walk removed');
	}
	return { recipe, said };
}

/** Names become handles, so that the recipe survives a renamed bone. */
export function withHandles({ poses, lag, knees, waves, walk, plant, steady, drag, ...rest }: Recipe, refOf: (bone: string) => Ref): Recipe {
	const keys = <T>(list: Record<string, T>) => Object.fromEntries(Object.entries(list).map(([name, value]) => [refOf(name), value]));
	const on = <T extends { bone?: string; bones?: string[] }>(list: T[]): T[] => list.map((item) => ({ ...item, ...(item.bone && { bone: refOf(item.bone) }), ...(item.bones && { bones: item.bones.map(refOf) }) }));
	return {
		...rest,
		...(poses && { poses: poses.map(({ bones, feet, ...pose }) => ({ ...pose, ...(typeof pose.hit === 'string' && { hit: refOf(pose.hit) }), ...(bones && Object.keys(bones).length && { bones: keys(bones) }), ...(feet && Object.keys(feet).length && { feet: keys(feet) }) })) }),
		...(lag && { lag: keys(lag) }), ...(knees && { knees: keys(knees) }), ...(waves && { waves: on(waves) }), ...(plant && { plant: plant.map(refOf) }), ...(steady && { steady: on(steady) }),
		...(drag && { drag: drag.map((chain) => ({ ...chain, bones: chain.bones.map(refOf), ...(chain.avoid && { avoid: chain.avoid.map(refOf) }) })) }),
		...(walk && { walk: { ...walk, ...(walk.legs && { legs: on(walk.legs) }), ...(walk.body && { body: refOf(walk.body) }), ...(walk.arms && { arms: on(walk.arms) }), ...(walk.spine && { spine: walk.spine.map(refOf) }) } }),
	};
}

const same = (a: Track | undefined, b: Track | undefined) => JSON.stringify(a?.keys ?? []) === JSON.stringify(b?.keys ?? []);
const find = <T extends { bone: Ref; channel: Channel }>(tracks: readonly T[], { bone, channel }: { bone: Ref; channel: Channel }) => tracks.find((track) => track.bone === bone && track.channel === channel);

/**
 * Puts tracks that were changed by hand back into a freshly composed clip. Where the new recipe says the same as the old one the hand wins without
 * a word. Where both changed something, somebody has to choose.
 */
export function keepEdits(snapshot: Snapshot, clip: Ref, made: Track[], before: Track[] | null, edited: Stored['edited'], choice?: 'keep' | 'drop'): { tracks: Track[]; kept: Stored['edited']; lost: Stored['edited'] } {
	const now = snapshot.animations.find(({ ref }) => ref === clip)!.tracks;
	const clash = edited.filter((track) => !before || !same(find(before, track), find(made, track)));
	const name = ({ bone, channel }: { bone: Ref; channel: Channel }) => `${bone} ${channel}`;
	if (clash.length && !choice) {
		throw new ToolError(
			'CONFLICT', `Changed with bb_keys or by the user since bb_animate wrote ${clip}, and this call would write it anew: ${clash.slice(0, 8).map(name).join(', ')}${clash.length > 8 ? ` and ${clash.length - 8} more` : ''}. Nothing was changed.`,
			'Call again with edits: "keep" to leave these tracks exactly as they are, or edits: "drop" to write them from the recipe.',
		);
	}
	const lost = choice === 'drop' ? edited : [];
	const kept = edited.filter((track) => !lost.includes(track));
	const own = kept.flatMap((track) => find(now, track) ?? []);
	return { tracks: [...made.filter((track) => !find(kept, track)), ...own], kept, lost };
}
