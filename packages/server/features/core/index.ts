import { basename } from 'node:path';
import { makeRef, resolveRef, TARGETS, ToolError, type TargetId } from '@bbmcp/contract';
import { target } from '@bbmcp/contract/schemas';
import { defineFeature, defineTool, z } from '../../core/api.ts';
import { openProjects } from '../../core/link.ts';

const status = defineTool({
	name: 'bb_status',
	title: 'Connection and open projects',
	description: 'Shows whether Blockbench is connected, which projects are open (with handles), and which one the user is looking at. Call it first, and again when a call reports NO_BLOCKBENCH or AMBIGUOUS.',
	scope: 'global',
	effect: 'read',
	input: {},
	async run(_input, ctx) {
		await ctx.call('core.ping', {}, { project: null }).catch((error) => {
			// Older plugins have no ping; any answer proves the line works.
			if (!(error instanceof ToolError) || error.code === 'NO_BLOCKBENCH') throw error;
		});
		const lines: string[] = [];
		for (const peer of ctx.peers) {
			lines.push(`Blockbench ${peer.blockbench}, plugin ${peer.plugin}${ctx.peers.length > 1 ? `, window ${peer.instance.slice(0, 6)}` : ''}`);
			if (!peer.projects.length) lines.push('  no project open');
			for (const project of peer.projects) {
				lines.push(`  ${project.ref} · ${project.target ?? project.format}${project.active ? ' · the user is on this tab' : ''}${project.savePath ? ` · ${project.savePath}` : ' · never saved'}`);
			}
		}
		lines.push(`Files: ${ctx.files.roots.join(', ')}`);
		const empty = ctx.peers.every((peer) => peer.projects.length === 0);
		return { text: lines.join('\n'), next: empty ? 'Create a project with bb_project.' : 'Read a project with bb_context.' };
	},
});

const project = defineTool({
	name: 'bb_project',
	title: 'Create, open, switch or save a project',
	description: [
		'new: creates a project for a target. The target sets format, UV mode and limits, so always pass it when the model is for Minecraft.',
		'open: opens a .bbmodel file. select: brings an open project to the front, which changes what the user sees. save: writes the .bbmodel.',
		'Exports for the game (json, geo.json, java) are made by bb_export, not here.',
	].join('\n'),
	scope: 'global',
	effect: 'write',
	input: {
		action: z.enum(['new', 'open', 'select', 'save']),
		name: z.string().min(1).max(80).optional().describe('new: project name, e.g. bog_frog'),
		target: target.optional().describe('new: what the model is for'),
		format: z.string().optional().describe('new: Blockbench format id, only when no target fits (e.g. free, bedrock)'),
		texture_size: z.tuple([z.number().int().min(1).max(4096), z.number().int().min(1).max(4096)]).optional().describe('new: UV space, e.g. [64, 64]'),
		project: z.string().optional().describe('select, save: project handle. Needed when several are open.'),
		path: z.string().optional().describe('open, save: .bbmodel path. save: may be left out when the project already has a file.'),
		overwrite: z.boolean().optional().describe('save: replace another existing file'),
	},
	async run(input, ctx) {
		const pick = () => {
			const projects = openProjects(ctx.peers);
			if (input.project) return resolveRef(projects, input.project, 'project');
			if (projects.length === 1) return projects[0];
			throw new ToolError(projects.length ? 'AMBIGUOUS' : 'NO_PROJECT', `${projects.length} projects are open.`, projects.length ? `Pass project: ${projects.map((p) => p.ref).join(', ')}.` : 'Create one first.');
		};
		switch (input.action) {
			case 'new': {
				if (!input.name) throw new ToolError('BAD_INPUT', 'A new project needs a name.');
				const { value } = await ctx.call<{ uuid: string }>('core.new', { name: input.name, target: input.target, format: input.format, textureSize: input.texture_size }, { project: null });
				const handle = makeRef(input.name, value.uuid);
				// From here on the user's edits count as news.
				await ctx.call('core.snapshot', {}, { project: value.uuid });
				const profile = input.target && TARGETS[input.target as TargetId];
				return { text: `Created ${handle}${profile ? ` for ${profile.label}. ${profile.boxUv ? 'Box UV' : 'Per-face UV'}, ${profile.bones ? 'with bones' : 'no bones'}${profile.limits.singleAxis ? ', cubes turn around one axis in 22.5 degree steps up to 45, corners stay within -16..32' : ''}` : ''}.` };
			}
			case 'open': {
				if (!input.path) throw new ToolError('BAD_INPUT', 'open needs a path.');
				if (!/\.bbmodel$/i.test(input.path)) throw new ToolError('BAD_INPUT', 'Only .bbmodel files can be opened here.');
				const path = await ctx.files.resolve(input.path);
				const content = (await ctx.files.read(path)).toString('utf8');
				const { value } = await ctx.call<{ uuid: string; already: boolean }>('core.load', { path, name: basename(path), content }, { project: null, timeout: 60_000 });
				await ctx.call('core.snapshot', {}, { project: value.uuid });
				return { text: `${value.already ? 'Was already open, brought to the front' : 'Opened'}: ${makeRef(basename(path).replace(/\.bbmodel$/i, ''), value.uuid)}`, next: 'Read it with bb_context.' };
			}
			case 'select': {
				const chosen = pick();
				await ctx.call('core.select', { uuid: chosen.uuid }, { project: null, instance: chosen.instance });
				return { text: `The user now sees ${chosen.ref}.` };
			}
			case 'save': {
				const chosen = pick();
				const wanted = input.path ?? chosen.savePath;
				if (!wanted) throw new ToolError('BAD_INPUT', 'This project has never been saved.', 'Pass a path ending in .bbmodel.');
				if (!/\.bbmodel$/i.test(wanted)) throw new ToolError('BAD_INPUT', 'The path must end in .bbmodel.');
				const path = await ctx.files.resolve(wanted);
				const { value } = await ctx.call<{ content: string }>('core.compile', {}, { project: chosen.uuid, timeout: 60_000 });
				await ctx.files.write(path, value.content, { overwrite: input.overwrite || path === chosen.savePath });
				const name = basename(path).replace(/\.bbmodel$/i, '');
				await ctx.call('core.saved', { path, name }, { project: chosen.uuid });
				// Blockbench names a project after its file, and exports are named after the project.
				return { text: `Saved ${path}${name === chosen.name ? '' : `\nThe project was "${chosen.name}" and is now called "${name}", like the file. bb_export names its files after it too.`}` };
			}
		}
	},
});

const undo = defineTool({
	name: 'bb_undo',
	title: 'Undo or redo',
	description: 'Takes back your latest calls (one call is one step), or everything after a revision. The user\'s own steps are left alone unless include_user is set. Prefer this over repairing a failed attempt by hand.',
	scope: 'project',
	effect: 'write',
	input: {
		direction: z.enum(['undo', 'redo']).default('undo'),
		steps: z.number().int().min(1).max(50).default(1).describe('How many of your calls'),
		to_rev: z.number().int().min(0).optional().describe('Undo everything after this revision instead of counting steps'),
		include_user: z.boolean().default(false).describe('Also take back steps the user made. Only when the user asked for it.'),
	},
	async run({ direction, steps, to_rev, include_user }, ctx) {
		const { value } = await ctx.call<{ done: string[] }>('core.undo', { direction, steps, toRev: to_rev, includeUser: include_user });
		if (!value.done.length) return { text: `Nothing to ${direction}.` };
		return { text: `${direction === 'undo' ? 'Undone' : 'Redone'}: ${value.done.join(' | ')}` };
	},
});

const script = defineTool({
	name: 'bb_script',
	title: 'Run JavaScript in Blockbench',
	description: 'Last resort for something no other tool can do. Runs synchronous code inside one undo step with Blockbench\'s globals and `ctx` (ctx.cube(ref), ctx.bone(ref), ctx.texture(ref), ctx.animation(ref)) and `kit` (createTexture, writePixels, BBAnimation). Return a JSON value. The user must have allowed scripts in Blockbench.',
	scope: 'project',
	effect: 'destructive',
	enabled: (config) => config.script,
	input: {
		label: z.string().min(1).max(60).describe('What it does, for the undo history'),
		code: z.string().min(1).describe('Function body'),
	},
	async run({ label, code }, ctx) {
		const { value } = await ctx.call<{ value: unknown }>('core.script', { label, code });
		return { text: `Returned: ${JSON.stringify(value.value)}` };
	},
});

export default defineFeature({ id: 'core', tools: [status, project, undo, script] });
