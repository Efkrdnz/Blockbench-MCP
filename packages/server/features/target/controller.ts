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
const constant = (name: string) => name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^(misc|move|attack)_(?=.)/, '').toUpperCase();

/**
 * The part of the entity class that decides how smooth the clips look in the game. GeckoLib blends in a straight line, which starts and stops with a jolt,
 * and waits for the whole blend before the next clip moves. Both can be set from outside.
 */
export function controllerCode(snapshot: Snapshot, minecraft: MinecraftVersion, blend: number): string[] {
	const clips = snapshot.animations.filter(({ tracks }) => tracks.length), loops = clips.filter(({ loop }) => loop === 'loop');
	const idle = loops.find(({ name }) => clipKind(name) === 'idle'), walk = loops.find(({ name }) => clipKind(name) === 'walk');
	if (!idle || clips.length < 2) return [];
	const joins = transitions(snapshot), start = walk && joins.find(({ from, to }) => from === idle && to === walk), stop = walk && joins.find(({ from, to }) => from === walk && to === idle);
	const once = clips.filter((clip) => clip.loop !== 'loop' && !joins.some((join) => join.clip === clip));
	const raw = (clip: Animation, by: string, before = '') => `private static final RawAnimation ${constant(clip.name)} = RawAnimation.begin()${before}.${by}("${clip.name}");`;
	const play = (clip: Animation | undefined) => (clip ? `.thenPlay("${clip.name}")` : '');
	const names = [start, stop].flatMap((join) => (join ? [`"${join.clip.name}"`] : []));
	const code = [
		raw(idle, 'thenLoop', play(stop?.clip)),
		...(walk ? [raw(walk, 'thenLoop', play(start?.clip))] : []),
		...once.map((clip) => raw(clip, clip.loop === 'hold' ? 'thenPlayAndHold' : 'thenPlay')),
		'',
		'@Override',
		'public void registerControllers(AnimatableManager.ControllerRegistrar controllers) {',
		`	AnimationController<${'${ENTITY}'}> body = new AnimationController<>(this, "body", ${blend}, state -> {`,
		...(names.length ? [
			'		// The transition clips end in the first pose of the next clip: a blend after them would be a pause.',
			'		var playing = state.getController().getCurrentAnimation();',
			`		state.getController().transitionLength(playing != null && ${names.length > 1 ? `Set.of(${names.join(', ')}).contains(playing.animation().name())` : `playing.animation().name().equals(${names[0]})`} ? 0 : ${blend});`,
		] : []),
		`		return state.setAndContinue(${walk ? `state.isMoving() ? ${constant(walk.name)} : ${constant(idle.name)}` : constant(idle.name)});`,
		'	});',
		...once.map((clip) => `	body.triggerableAnim("${constant(clip.name).toLowerCase()}", ${constant(clip.name)});`),
		'	// Eases the blend between two clips and nothing else.',
		'	body.setOverrideEasingTypeFunction(entity -> body.getAnimationState() == AnimationController.State.TRANSITIONING ? EasingType.EASE_IN_OUT_SINE : null);',
		'	controllers.add(body);',
		'}',
		'',
		'@Override',
		`public double getBoneResetTime() { return ${blend}; }`,
	].join('\n').replaceAll('${ENTITY}', entityClass(snapshot));
	const from = minecraft === '1.20.1' ? 'software.bernie.geckolib.core.animation' : 'software.bernie.geckolib.animation';
	return [
		`Smooth in the game, in the entity class (EasingType, RawAnimation and AnimationController from ${from}):\n\`\`\`java\n${code}\n\`\`\``,
		`One controller for the whole body: a second one replaces the bones of the first and lets go of them without a blend.${once.length ? ` Start ${once.map(({ name }) => name).join(', ')} on the server with triggerAnim("body", "${constant(once[0].name).toLowerCase()}").` : ''} Do not tie setAnimationSpeed to how fast the entity moves right now: GeckoLib multiplies the whole time played so far, and the clip jumps.`,
	];
}
const entityClass = ({ project }: Snapshot) => `${project.name.replace(/\.\w+$/, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join('') || 'My'}Entity`;
