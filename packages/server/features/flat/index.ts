import { ToolError } from '@bbmcp/contract';
import type { Sketched } from '../../../plugin/features/flat/wire.ts';
import { defineFeature, defineTool, type ToolContext, type ToolOutput } from '../../core/api.ts';
import { planDraw } from './plan.ts';
import { drawInput, type DrawInput } from './schema.ts';
import { asPicture, drawingSheet, inPlace } from './show.ts';

async function run(input: DrawInput, ctx: ToolContext): Promise<ToolOutput> {
	for (let attempt = 0; attempt < 5; attempt++) {
		const { sketch, snaps, lines, drawings, uuids, yaw } = planDraw(await ctx.snapshot({ pixels: true }), input);
		const { value } = await ctx.call<Sketched>('flat.apply', sketch);
		if (value.stale) continue;
		const text = [`${uuids.length} part${uuids.length === 1 ? '' : 's'} drawn on ${value.texture}. Change pixels with bb_paint (e.g. ${input.planes[0]?.name ?? input.shells[0].name}.${input.planes[0]?.facing ?? 'north'}), the outline by drawing again with replace.`, ...lines];
		if (!input.show) return { text: text.join('\n'), snapped: snaps.list };
		const { image } = await inPlace(ctx, uuids, yaw);
		return {
			text: text.join('\n'), snapped: snaps.list, images: [asPicture(drawingSheet(drawings), 'as drawn, empty pixels checkered'), image],
			next: 'Judge both pictures. Is the outline clear and does it sit on the body? If the last view shows only a line where players will look, use form cross or fan, or a tilt.',
		};
	}
	throw new ToolError('USER_BUSY', 'The model kept changing while this was being prepared. Nothing was changed.', 'Wait a few seconds and call again.');
}

const drawTool = defineTool({
	name: 'bb_draw',
	title: 'Draw shapes on flat, see-through planes',
	description: [
		'For whatever is thin, ragged or fine: leaves, grass, hair, mane, feathers, wings, fins, cloth, chains, flames, glow, moss, trim. You draw the shape in pixels, empty pixels stay see-through, and the tool makes a flat cube that fits it, finds a place on the texture and paints it, right from both sides. One drawn pixel is one model pixel. No UV work, no bb_paint needed.',
		'- `rows` draws pixel by pixel, `strokes` draws tapering curves (hair, blades of grass, feathers); both together: strokes for the mass, rows to finish. Set up bb_palette first and read bb_guide "flat".',
		'- `at` or `on` says where the held edge sits, `hold` which edge that is, `facing` from where you see it, `tilt`, `turn`, `roll` how it leans.',
		'- A single plane vanishes when seen from its edge. `form` helps: cross, hash, fan, row. `thick` cuts the drawing out of a plate.',
		'- `joints` cuts one drawing into hinged pieces for wings and capes, with bones to animate.',
		'- `shells` lay a torn layer over a cube: cloth, hair, moss, trim.',
		'Example: {"label":"mane","planes":[{"name":"mane","bone":"neck","facing":"west","at":[0,20,-4],"form":"fan","count":2,"spread":25,"size":[12,7],"strokes":[{"points":[[2,6],[1,3],[0,0]],"width":[3,1],"ramp":"hair"},{"points":[[7,6],[6,2],[4,0]],"width":[3,1],"ramp":"hair"}]}]}',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: drawInput,
	run,
});

export default defineFeature({ id: 'flat', tools: [drawTool] });
