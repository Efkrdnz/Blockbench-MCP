import { parseRef, type Animation, type Channel, type Key, type ProjectMeta, type Ref, type Snapshot } from '@bbmcp/contract';
import type { MethodContext } from '../../core/api.ts';

/** What a clip was made from: the input of bb_animate, and what came out of it that the keys do not say. */
export interface Plan {
	input: Record<string, unknown>;
	hit?: { t: number; bone: Ref };
	/** All of them, when there are several. */
	hits?: { t: number; bone: Ref }[];
	feet?: Ref[];
}
/** `prints`: fingerprint of every track as it was written. A track that looks different now was changed by hand. */
interface Recipe extends Plan {
	prints: Record<string, string>;
}
/** Undo takes back keys but not our notes. With the versions before, a clip that was undone finds its own recipe again. */
const VERSIONS = 3;
const KEPT = 'kept';

type Notes = Record<string, Recipe[]>;
const notesOf = (meta: ProjectMeta) => ((meta.ext?.animation as { recipes?: Notes } | undefined)?.recipes ?? {});
/** Newest first. */
const recipesOf = (meta: ProjectMeta, uuid: string): Recipe[] => notesOf(meta)[uuid] ?? [];

function print(keys: readonly Key[]): string {
	let hash = 0x811c9dc5;
	for (const char of JSON.stringify(keys.map((key) => [key.t, key.v, key.post, key.interp, key.easing, key.easingArgs, key.handles]))) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
	return (hash >>> 0).toString(36);
}
const idOf = (bone: Ref, channel: Channel) => `${parseRef(bone).id ?? bone} ${channel}`;
const printsOf = (clip: Animation) => Object.fromEntries(clip.tracks.filter(({ keys }) => keys.length).map(({ bone, channel, keys }) => [idOf(bone, channel), print(keys)]));

/** The recipe that comes closest to what the clip looks like now, and the tracks that were changed, added or taken away by hand since. */
export function recipeNow({ meta, bones }: Pick<Snapshot, 'meta' | 'bones'>, clip: Animation): (Plan & { edited: { bone: Ref; channel: Channel }[] }) | null {
	const found = recipesOf(meta, clip.uuid);
	if (!found.length) return null;
	const now = printsOf(clip);
	const [best] = found.map((recipe) => ({ recipe, ids: [...new Set([...Object.keys(now), ...Object.keys(recipe.prints)])].filter((id) => now[id] !== recipe.prints[id]) })).sort((a, b) => a.ids.length - b.ids.length);
	// Names in old handles may be stale, and bones may be gone.
	const current = new Map(bones.map(({ ref }) => [parseRef(ref).id, ref]));
	const alive = (ref: Ref) => current.get(parseRef(ref).id ?? '');
	const { input, hit, hits, feet } = best.recipe;
	const bone = hit && alive(hit.bone);
	return {
		input, hit: bone ? { t: hit.t, bone } : undefined, hits: hits?.flatMap(({ t, bone }) => (alive(bone) ? [{ t, bone: alive(bone)! }] : [])), feet: feet?.flatMap((ref) => alive(ref) ?? []),
		edited: best.ids.flatMap((id) => {
			const cut = id.lastIndexOf(' '), ref = current.get(id.slice(0, cut));
			return ref ? [{ bone: ref, channel: id.slice(cut + 1) as Channel }] : [];
		}),
	};
}

export function keepRecipe(ctx: MethodContext, made: { ref: Ref; recipe: Plan; kept?: { bone: string; channel: Channel }[] }[], label: string): void {
	const { animations, meta } = ctx.snapshot();
	const recipes: Notes = Object.fromEntries(Object.entries(notesOf(meta)).filter(([uuid]) => animations.some((clip) => clip.uuid === uuid)));
	for (const { ref, recipe, kept = [] } of made) {
		const clip = animations.find((other) => other.ref === ref);
		if (!clip) continue;
		const prints: Recipe['prints'] = printsOf(clip);
		for (const { bone, channel } of kept) prints[idOf(ctx.ref(ctx.bone(bone)), channel)] = KEPT;
		recipes[clip.uuid] = [{ ...recipe, prints }, ...(recipes[clip.uuid] ?? [])].slice(0, VERSIONS);
	}
	ctx.setMeta({ ext: { ...meta.ext, animation: { recipes } } }, label);
}
