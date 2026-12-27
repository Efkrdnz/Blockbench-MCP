import { ToolError, type Channel, type Key } from '@bbmcp/contract';
import { keepRecipe, recipeNow, type Plan } from './recipes.ts';
import { BBAnimation, defineFeature, defineMethod, toSeconds, toTicks } from '../../core/api.ts';

interface ClipChange {
	/** An existing clip. Without it a new one is made. */
	ref?: string;
	name?: string;
	/** Ticks. */
	length?: number;
	loop?: 'once' | 'loop' | 'hold';
	/** Take away all bone tracks that `tracks` does not mention. Sounds, particles and markers stay. */
	clear?: boolean;
	/** The complete keys of each track. An empty list removes the track. */
	tracks?: { bone: string; channel: Channel; keys: Key[] }[];
	/** What the keys were made from. Goes into the project notes. */
	recipe?: Plan;
	/** Tracks that were left as somebody else had made them, although the recipe says otherwise. */
	kept?: { bone: string; channel: Channel }[];
}

const CHANNELS: Channel[] = ['rotation', 'position', 'scale'];
const point = (v: Key['v']) => ({ x: v[0], y: v[1], z: v[2] });

/**
 * Keys are exported on the clip's own time grid, which Blockbench sets to 24 per second by default. Ticks are 20 per
 * second: without a grid that holds both, a key on tick 1 leaves the editor on tick 0.83.
 */
function holdTicks(clip: BB.Animation): void {
	if (clip.snapping % 20 === 0) return;
	let [a, b] = [clip.snapping, 20];
	while (b) [a, b] = [b, a % b];
	const both = (clip.snapping * 20) / a;
	// Blockbench ignores grids finer than 120.
	clip.snapping = both <= 120 ? both : 20;
}

/** Makes a track equal to `keys` and keeps the keyframes that stay, so that nobody loses a selection for nothing. */
function writeTrack(animator: BB.Animator, channel: Channel, keys: Key[]): void {
	const old = [...(animator[channel] as BB.Keyframe[])];
	for (const key of keys) {
		const at = old.findIndex((kf) => Math.abs(toTicks(kf.time) - key.t) < 0.01);
		const points = [point(key.v), ...(key.post ? [point(key.post)] : [])];
		const [known] = at < 0 ? [] : old.splice(at, 1);
		const kf = known ?? animator.addKeyframe({ channel, time: toSeconds(key.t), data_points: points, uniform: false });
		if (known) kf.extend({ data_points: points, uniform: false });
		kf.time = toSeconds(key.t);
		kf.interpolation = key.interp;
		kf.easing = key.easing;
		kf.easingArgs = key.easingArgs ? [...key.easingArgs] : undefined;
		if (key.handles) {
			kf.bezier_left_time = key.handles.left.t.map(toSeconds);
			kf.bezier_left_value = [...key.handles.left.v];
			kf.bezier_right_time = key.handles.right.t.map(toSeconds);
			kf.bezier_right_value = [...key.handles.right.v];
		}
	}
	for (const kf of old) kf.remove();
}

export default defineFeature({
	id: 'animation',
	methods: {
		/** Creates, changes and removes clips. All of it is one undo step. */
		'animation.write': defineMethod<{ label: string; clips?: ClipChange[]; remove?: string[] }, unknown>({
			mode: 'write',
			project: true,
			run({ label, clips = [], remove = [] }, ctx) {
				if (!Format.animation_mode) throw new ToolError('TARGET_LIMIT', `The format ${Format.id} has no animations.`);
				const gone = remove.map((ref) => ctx.animation(ref));
				const work = clips.map((change) => ({
					change,
					clip: change.ref ? ctx.animation(change.ref) : undefined,
					tracks: (change.tracks ?? []).map((track) => ({ ...track, bone: ctx.bone(track.bone) })),
				}));
				for (const { change, clip } of work) {
					const taken = change.name && BBAnimation.all.find((other) => other !== clip && !gone.includes(other) && other.name === change.name);
					if (taken) throw new ToolError('BAD_INPUT', `There is already a clip called ${change.name}.`, 'Pick another name, or change that clip.');
					for (const { bone, channel, keys } of change.tracks ?? []) {
						const bad = keys.find((key) => !(key.t >= 0) || [...key.v, ...(key.post ?? [])].some((v) => (typeof v === 'number' ? !Number.isFinite(v) : typeof v !== 'string')));
						if (bad) throw new ToolError('BAD_INPUT', `${bone} ${channel} has a key without a valid time or value.`);
					}
				}
				const { value } = ctx.transact({ label, animations: [...gone, ...work.flatMap(({ clip }) => clip ?? [])] }, () => {
					for (const clip of gone) clip.remove(false);
					return work.map(({ change, clip: known, tracks }) => {
						const clip = known ?? new BBAnimation({ name: change.name, loop: change.loop ?? 'once', snapping: 20 }).add(false);
						if (change.name) clip.name = change.name;
						if (change.loop) clip.loop = change.loop;
						const named = new Set(tracks.map(({ bone, channel }) => `${bone.uuid} ${channel}`));
						if (change.clear) {
							for (const [id, animator] of Object.entries(clip.animators)) {
								if (id === 'effects') continue;
								for (const channel of CHANNELS) if (animator[channel]?.length && !named.has(`${id} ${channel}`)) writeTrack(animator, channel, []);
							}
						}
						if (tracks.length) holdTicks(clip);
						for (const { bone, channel, keys } of tracks) {
							const animator = clip.getBoneAnimator(bone);
							if (!animator) throw new ToolError('INTERNAL', `${bone.name} cannot be animated.`);
							writeTrack(animator, channel, keys);
						}
						// Blockbench never makes a clip shorter than its last key.
						(clip as any).setLength(toSeconds(change.length ?? toTicks(clip.length)));
						return ctx.ref(clip);
					});
				});
				const recipes = work.flatMap(({ change: { recipe, kept } }, i) => (recipe ? [{ ref: value[i], recipe, kept }] : []));
				if (recipes.length) keepRecipe(ctx, recipes, label);
				return { refs: value };
			},
		}),

		/** What clips were made from, and which of their tracks were changed by hand since. */
		'animation.recipes': defineMethod<object, unknown>({
			mode: 'read',
			project: true,
			run(_params, ctx) {
				const snapshot = ctx.snapshot();
				return { recipes: Object.fromEntries(snapshot.animations.flatMap((clip) => {
					const recipe = recipeNow(snapshot, clip);
					return recipe ? [[clip.ref, recipe]] : [];
				})) };
			},
		}),
	},
});
