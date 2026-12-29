import type { Snapshot } from '@bbmcp/contract';
import type { EffectNote } from './plan.ts';

/** What the game makes of it, for the target of this model. Short: details are in the guide and in the answer of bb_export. */
export function howItPlays(snapshot: Snapshot, notes: Record<string, EffectNote>): string[] {
	const once = Object.entries(notes).filter(([, { kind }]) => kind === 'slash').map(([name]) => name);
	return [...onTheModel(snapshot, notes), ...(once.length ? [`${once.join(', ')}: on a model it repeats for ever. Write it out with sprites and play it once as a particle.`] : [])];
}
function onTheModel(snapshot: Snapshot, notes: Record<string, EffectNote>): string[] {
	const { format } = snapshot.project, all = Object.values(notes), glows = all.some(({ glow }) => glow);
	const [{ frames, frametime }] = all;
	const pace = `${frames} frames of ${frametime} ticks`;
	if (format === 'java_block') {
		return [`In the game: moves by itself (${pace}, .mcmeta), in the hand, in the inventory and in the world. ${glows ? 'Full light only in Forge and NeoForge, where bb_export writes it into the model. Fabric and plain resource packs show it as bright as its surroundings.' : ''}`.trim()];
	}
	if (format === 'geckolib_model') {
		return [`In the game: GeckoLib plays the frames of the whole texture (${pace}, .mcmeta)${glows ? ' and lights the glow mask once the renderer has an AutoGlowingGeoLayer; bb_export prints the line' : ''}. All copies of the model flicker in step.`, 'Frames painted later: whatever changes on the model\'s texture has to change in every frame.'];
	}
	return [`In the game: entity textures cannot move there, so the frames lie in pictures of their own (…_fx_1 and so on) and bb_export writes a layer class that plays them${glows ? ' at full light, added to what is behind, so dark edge colours are faint' : ''}. Without the layer nothing shows.`];
}
