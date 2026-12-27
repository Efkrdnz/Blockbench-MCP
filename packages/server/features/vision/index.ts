import { defineFeature, defineTool, z } from '../../core/api.ts';

/** Thin first version, just enough for the end-to-end test. Session 2 replaces this folder. */
const look = defineTool({
	name: 'bb_look',
	title: 'Look at the model',
	description: 'Returns a picture of the model without moving the user\'s camera.',
	scope: 'project',
	effect: 'read',
	input: {
		yaw: z.number().default(35).describe('0 looks at the front, 90 at the model\'s left side'),
		pitch: z.number().min(-90).max(90).default(25),
		size: z.number().int().min(64).max(1024).default(512),
	},
	async run(input, ctx) {
		const { files, sync } = await ctx.call('vision.look', input);
		const { uuid } = ctx.project();
		ctx.session.looks.push({ project: uuid, epoch: sync!.epoch, rev: sync!.rev, kind: 'sheet', views: [`yaw ${input.yaw} pitch ${input.pitch}`], at: Date.now() });
		return { images: files };
	},
});

export default defineFeature({ id: 'vision', tools: [look] });
