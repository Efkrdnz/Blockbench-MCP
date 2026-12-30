import { ToolError } from '@bbmcp/contract';
import type { Staged } from '../../../plugin/features/effects/wire.ts';
import { defineFeature, defineTool, type ToolContext, type ToolOutput } from '../../core/api.ts';
import { encodePng } from '../target/png.ts';
import { framesOf } from '../flat/drawing.ts';
import { current } from '../vision/studio.ts';
import { planEffects, type EffectPlan } from './plan.ts';
import { howItPlays } from './play.ts';
import { input, type Input } from './schema.ts';
import { contactSheet, movingPicture } from './show.ts';

async function run(asked: Input, ctx: ToolContext): Promise<ToolOutput> {
	const paths = asked.sprites && spritePaths(asked);
	for (const path of [...(paths ?? []), ...(asked.gif && !asked.gif.overwrite ? [asked.gif.path] : [])]) {
		if (!(asked.sprites?.overwrite && paths?.includes(path)) && (await ctx.files.exists(path))) throw new ToolError('BAD_INPUT', `${path} already exists.`, 'Pick another place, or pass overwrite: true.');
	}
	for (let attempt = 0; attempt < 5; attempt++) {
		const plan = planEffects(await ctx.snapshot({ pixels: true }), asked);
		const { value } = await ctx.call<Staged>('effects.apply', plan.scene);
		if (value.stale) continue;
		const { snapshot, meshes } = await current(ctx);
		const text = [...plan.lines, ...howItPlays(snapshot, plan.notes)], out: ToolOutput = { snapped: plan.snaps.list };
		if (asked.sprites) text.push(await saveSprites(asked, plan, ctx));
		if (asked.gif) {
			const { path, view, size, night, overwrite } = asked.gif, { data, count } = movingPicture(snapshot, meshes, view, size, night);
			text.push(`Saved a GIF of ${count} pictures at the speed of the game: ${await ctx.files.write(path, data, { overwrite })}. Tell the user where it is.`);
		}
		if (asked.show) {
			const { frames, frametime } = plan.notes[asked.effects[0].name];
			out.images = [contactSheet(snapshot, meshes, plan.yaw, frames, frametime)];
			out.next = 'Judge all three columns: does it hug the body, is something left in the last one, and does it leave the shape of the model readable? Too much: strength calm or less reach. Another drawing: seed.';
		}
		return { ...out, text: text.join('\n') };
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}

const join = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/');
function spritePaths({ sprites, effects }: Input): string[] {
	return effects.map(({ name }) => join(sprites!.folder, 'particles', `${name}.json`));
}
/** The game's own form for a particle: numbered pictures and a list of them. */
async function saveSprites({ sprites }: Input, { sprites: drawings }: EffectPlan, ctx: ToolContext): Promise<string> {
	const { folder, mod, overwrite } = sprites!, said: string[] = [];
	for (const { name, picture } of drawings) {
		const side = Math.max(picture.w, picture.h), frames = framesOf(picture);
		// Particles are square.
		const [dx, dy] = [Math.floor((side - picture.w) / 2), Math.floor((side - picture.h) / 2)];
		for (const [i, { w, h, data }] of frames.entries()) {
			const out = new Uint8Array(side * side * 4);
			for (let y = 0; y < h; y++) out.set(data.subarray(y * w * 4, (y + 1) * w * 4), ((y + dy) * side + dx) * 4);
			await ctx.files.write(join(folder, 'textures/particle', `${name}_${i}.png`), encodePng(out, side, side), { overwrite: true });
		}
		await ctx.files.write(join(folder, 'particles', `${name}.json`), `${JSON.stringify({ textures: frames.map((_f, i) => `${mod}:${name}_${i}`) }, null, '\t')}\n`, { overwrite });
		said.push(`Particle ${mod}:${name}: ${frames.length} sprites of ${side}x${side} px and particles/${name}.json. In code: register a SimpleParticleType "${name}", a provider that gets the SpriteSet, and call setSpriteFromAge(sprites) in tick(). getLightColor returning 15728880 makes it glow, PARTICLE_SHEET_OPAQUE keeps the pixels hard.`);
	}
	return said.join('\n');
}

const effect = defineTool({
	name: 'bb_effect',
	title: 'Add drawn, moving effects',
	description: [
		'Lightning, auras, flames, sparks, smoke and slashes as glowing pixel drawings that move, on a few flat planes around the model. Never build such things from cubes and do not paint them onto the body.',
		'Say what plays (kind), on which parts (around: the blade, not the grip), in which colours (dark edge to bright core) and how strong. The tool measures the parts, puts planes through the middle, close over the flat sides and across them, draws every frame new, leaves out what would lie inside the body, and sets up texture, frames and glow for the target. No other tool is needed.',
		'- electric: bolts crawl over the body, arcs jump off its outline. courses gives them a way, also freely from one point to another.',
		'- flame: fire off the edges of the parts, or with at and size a fire of its own. aura: the same as energy, cooler and also downwards. flow says where they go. courses let a line burn, a ring becomes a corona. sparks, smoke: few and small.',
		'- slash: plays once. A texture in a model repeats for ever, so use sprites and play it as a particle.',
		`Do it last, when the model is painted. One effect per model carries more than three. bb_guide "effects" has the craft and what each target can show.`,
		'Example: {"label":"purple lightning","effects":[{"name":"lightning","kind":"electric","around":["blade*"],"colors":["#4a1a8c","#a64dff","#f4e2ff"]}]}',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input,
	run,
});
export default defineFeature({ id: 'effects', tools: [effect] });
