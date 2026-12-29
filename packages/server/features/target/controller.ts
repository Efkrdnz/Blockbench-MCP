import type { Animation, Snapshot } from '@bbmcp/contract';
import { clipKind } from '@bbmcp/quality';
import type { MinecraftVersion } from './mod.ts';

type Edge = { clip?: string } | null | undefined;
/** Clips that bb_animate made to lead from one clip into another. */
function transitions(snapshot: Snapshot): { clip: Animation; from: Animation; to: Animation }[] {
	const recipes = (snapshot.meta.ext?.animation as { recipes?: Record<string, { input?: { start?: Edge; end?: Edge } }[]> } | undefined)?.recipes ?? {};
	const named = (edge: Edge) => snapshot.animations.find(({ ref, name }) => edge?.clip === ref || edge?.clip === name || (!!edge?.clip && edge.clip.split('~')[1] === ref.split('~')[1]));
	return snapshot.animations.flatMap((clip) => {
		const input = recipes[clip.uuid]?.[0]?.input, from = named(input?.start), to = named(input?.end);
		return clip.loop !== 'loop' && from?.loop === 'loop' && to?.loop === 'loop' && from !== to ? [{ clip, from, to }] : [];
	});
}
/** Names for the constants: short where that is clear, always a word that Java accepts, never the same twice. */
function constants(clips: Animation[]): Map<Animation, string> {
	const word = (name: string) => name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
	const short = clips.map(({ name }) => word(name).replace(/^(MISC|MOVE|ATTACK)_(?=[A-Z])/, ''));
	const used = new Set<string>(['BLEND']);
	return new Map(clips.map((clip, i) => {
		let name = short.filter((other) => other === short[i]).length > 1 ? word(clip.name) : short[i];
		if (!/^[A-Z]/.test(name)) name = `CLIP_${name}`;
		for (let n = 2, base = name; used.has(name); n++) name = `${base}_${n}`;
		used.add(name);
		return [clip, name];
	}));
}

/**
 * The part of the entity class that decides how smooth the clips look in the game. GeckoLib blends in a straight line, which starts and stops with a jolt,
 * and waits for the whole blend before the next clip moves. Both can be set from outside. Checked with GeckoLib's own engine: see README.md.
 */
export function controllerCode(snapshot: Snapshot, minecraft: MinecraftVersion, blend: number): string[] {
	const clips = snapshot.animations.filter(({ tracks }) => tracks.length), loops = clips.filter(({ loop }) => loop === 'loop');
	const idle = loops.find(({ name }) => clipKind(name) === 'idle'), walk = loops.find(({ name }) => clipKind(name) === 'walk');
	if (!idle || clips.length < 2) return [];
	const joins = transitions(snapshot), start = walk && joins.find(({ from, to }) => from === idle && to === walk)?.clip, stop = walk && joins.find(({ from, to }) => from === walk && to === idle)?.clip;
	const once = clips.filter((clip) => clip.loop !== 'loop' && !joins.some((join) => join.clip === clip));
	const shown = [idle, walk, start, stop, ...once].filter((clip) => !!clip), names = constants(shown), id = (clip: Animation) => names.get(clip)!, text = (clip: Animation) => JSON.stringify(clip.name);
	const raw = (clip: Animation, chain: string) => `private static final RawAnimation ${id(clip)} = RawAnimation.begin()${chain};`;
	const either = (...list: (Animation | undefined)[]) => list.filter((clip) => !!clip).map((clip) => `last == ${id(clip)}`).join(' || ');
	const between = [start, stop].filter((clip) => !!clip);
	const choose = !walk ? [`		return state.setAndContinue(${id(idle)});`] : !between.length ? [`		return state.setAndContinue(state.isMoving() ? ${id(walk)} : ${id(idle)});`] : [
		'		var controller = state.getController();',
		'		controller.transitionLength(BLEND);',
		...(once.length ? ['		if (controller.isPlayingTriggeredAnimation()) return PlayState.CONTINUE;'] : []),
		'		RawAnimation last = controller.getCurrentRawAnimation();',
		`		boolean walked = ${either(walk, start)}, stood = ${either(idle, stop)};`,
		`		// ${between.map(id).join(' and ')} belong${between.length > 1 ? '' : 's'} between standing and walking, not behind an attack and not where the entity appears.`,
		`		RawAnimation next = state.isMoving() ? (walked ? last : ${start ? `stood ? ${id(start)} : ${id(walk)}` : id(walk)}) : (stood ? last : ${stop ? `walked ? ${id(stop)} : ${id(idle)}` : id(idle)});`,
		'		var playing = controller.getCurrentAnimation();',
		`		if (next == last && playing != null && (${between.map((clip) => `next == ${id(clip)}`).join(' || ')})) {`,
		'			// They end in the first pose of the loop: a blend there would be a pause.',
		`			boolean loops = ${[start && walk, stop && idle].filter((clip) => !!clip).map((clip) => `playing.animation().name().equals(${text(clip)})`).join(' || ')};`,
		'			if (loops == (controller.getAnimationState() == AnimationController.State.TRANSITIONING)) controller.transitionLength(0);',
		'		}',
		'		return state.setAndContinue(next);',
	];
	const code = [
		`private static final int BLEND = ${blend};`,
		raw(idle, `.thenLoop(${text(idle)})`),
		...(walk ? [raw(walk, `.thenLoop(${text(walk)})`)] : []),
		...(start ? [raw(start, `.thenPlay(${text(start)}).thenLoop(${text(walk!)})`)] : []),
		...(stop ? [raw(stop, `.thenPlay(${text(stop)}).thenLoop(${text(idle)})`)] : []),
		...once.map((clip) => raw(clip, `.${clip.loop === 'hold' ? 'thenPlayAndHold' : 'thenPlay'}(${text(clip)})`)),
		'',
		'@Override',
		'public void registerControllers(AnimatableManager.ControllerRegistrar controllers) {',
		`	AnimationController<${entityClass(snapshot)}> body = new AnimationController<>(this, "body", BLEND, state -> {`,
		...choose,
		'	});',
		...once.map((clip) => `	body.triggerableAnim("${id(clip).toLowerCase()}", ${id(clip)});`),
		...(between.length && once.length ? ['	// Lets the code above set the blend into an attack too.', '	body.receiveTriggeredAnimations();'] : []),
		'	// Eases the blend between two clips and nothing else.',
		'	body.setOverrideEasingTypeFunction(entity -> body.getAnimationState() == AnimationController.State.TRANSITIONING ? EasingType.EASE_IN_OUT_SINE : null);',
		'	controllers.add(body);',
		'}',
		'',
		'@Override',
		'public double getBoneResetTime() { return BLEND; }',
	].join('\n');
	const from = minecraft === '1.20.1' ? 'software.bernie.geckolib.core.animation' : 'software.bernie.geckolib.animation';
	return [
		`Smooth in the game, in the entity class (import ${from}.*${minecraft === '1.20.1' && code.includes('PlayState') ? ' and software.bernie.geckolib.core.object.PlayState' : ''}):\n\`\`\`java\n${code}\n\`\`\``,
		`One controller for the whole body: a second one replaces the bones of the first and lets go of them without a blend.${once.length ? ` Start ${once.map(({ name }) => name).join(', ')} on the server with triggerAnim("body", "${id(once[0]).toLowerCase()}").` : ''} Do not tie setAnimationSpeed to how fast the entity moves right now: GeckoLib multiplies the whole time played so far, and the clip jumps.`,
	];
}
const entityClass = ({ project }: Snapshot) => `${project.name.replace(/\.\w+$/, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join('') || 'My'}Entity`;
