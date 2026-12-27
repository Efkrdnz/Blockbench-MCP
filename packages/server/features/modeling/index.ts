import { vec2, vec3 } from '@bbmcp/contract/schemas';
import { defineFeature, defineTool, z } from '../../core/api.ts';

/** Thin first version, just enough for the end-to-end test. Session 3 replaces this folder. */
const build = defineTool({
	name: 'bb_build',
	title: 'Build bones and cubes',
	description: 'Creates several bones and cubes in one undo step. Parents may be handles or names from the same call. Coordinates are absolute pixels.',
	scope: 'project',
	effect: 'write',
	input: {
		label: z.string().min(1).max(60).describe('What this builds, for the undo history, e.g. "left arm"'),
		bones: z
			.array(z.object({ name: z.string().min(1), parent: z.string().optional(), pivot: vec3, rotation: vec3.optional() }))
			.default([])
			.describe('Bones, parents before children'),
		cubes: z
			.array(z.object({ name: z.string().min(1), bone: z.string().optional(), from: vec3, size: vec3, pivot: vec3.optional(), rotation: vec3.optional(), inflate: z.number().optional(), uv: vec2.optional() }))
			.default([])
			.describe('Cubes: `from` is the lowest corner'),
	},
	async run(input, ctx) {
		const { value } = await ctx.call<{ refs: string[] }>('modeling.build', input);
		return { text: `Built ${value.refs.join(', ')}` };
	},
});

export default defineFeature({ id: 'modeling', tools: [build] });
