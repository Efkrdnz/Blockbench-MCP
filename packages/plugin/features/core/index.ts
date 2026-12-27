import { TARGETS, ToolError, type Seen, type TargetId } from '@bbmcp/contract';
import { BBAnimation, createTexture, defineFeature, defineMethod, expectReload, settleTextures, texturesOf, writePixels } from '../../core/api.ts';
import { scriptsAllowed } from '../../core/config.ts';

interface NewParams {
	name: string;
	target?: TargetId;
	format?: string;
	textureSize?: [number, number];
}

export default defineFeature({
	id: 'core',
	methods: {
		'core.ping': defineMethod<object, unknown>({ mode: 'read', project: false, run: () => ({}) }),

		'core.snapshot': defineMethod<{ have?: Seen }, unknown>({
			mode: 'read',
			project: true,
			run({ have }, ctx) {
				const snapshot = ctx.snapshot();
				if (have && have.epoch === snapshot.epoch && have.rev === snapshot.rev) return { same: true };
				const { pixels: _pixels, ...rest } = snapshot;
				rest.project = { ...rest.project, saved: ctx.project.saved };
				return { snapshot: rest };
			},
		}),

		'core.pixels': defineMethod<{ textures: string[] }, unknown>({
			mode: 'read',
			project: true,
			run({ textures }, ctx) {
				const { pixels } = ctx.snapshot();
				for (const wanted of textures) {
					const texture = ctx.texture(wanted);
					ctx.attach({ mime: 'application/x-rgba', data: pixels![ctx.ref(texture)], width: texture.canvas.width, height: texture.canvas.height, label: ctx.ref(texture) });
				}
				return {};
			},
		}),

		'core.motion': defineMethod<{ animations: string[]; step?: number }, unknown>({
			mode: 'read',
			project: true,
			run: ({ animations, step }, ctx) => ({ motion: ctx.motion(animations.map((ref) => ctx.animation(ref)), step) }),
		}),

		/** Undo or redo. Refuses to take back the user's own work unless told to. */
		'core.undo': defineMethod<{ direction: 'undo' | 'redo'; steps?: number; toRev?: number; includeUser?: boolean }, unknown>({
			mode: 'write',
			project: true,
			async run({ direction, steps = 1, toRev, includeUser }, ctx) {
				const { state } = ctx;
				const done: string[] = [];
				const entryOf = (step: BB.UndoEntry | undefined) => state.entries.find((entry) => entry.step && entry.step === step);
				const wanted = toRev === undefined ? steps : Infinity;
				while (done.length < wanted) {
					const step = Undo.history[direction === 'undo' ? Undo.index - 1 : Undo.index];
					if (!step) break;
					const entry = entryOf(step);
					if (toRev !== undefined && (!entry || entry.rev <= toRev)) break;
					if (step.type !== 'selection' && !step.action?.startsWith('AI: ') && !includeUser) {
						if (!done.length) throw new ToolError('CONFLICT', `The latest step is the user's own: "${step.action}". It was not undone.`, 'Change the model with a normal edit instead, or pass include_user: true if the user asked for exactly this.');
						break;
					}
					Undo[direction]();
					expectReload(texturesOf(step));
					if (step.type !== 'selection') done.push(step.action);
				}
				await settleTextures();
				ctx.record(`${direction === 'undo' ? 'Undo' : 'Redo'}: ${done.join(', ')}`);
				return { done };
			},
		}),

		'core.new': defineMethod<NewParams, unknown>({
			mode: 'write',
			project: false,
			run({ name, target, format, textureSize }) {
				const profile = target && TARGETS[target];
				const id = profile?.format ?? format ?? 'free';
				if (!Formats[id]) {
					throw new ToolError('NOT_FOUND', `Blockbench has no format "${id}".`, profile?.needsPlugin ? 'Ask the user to install the GeckoLib plugin from File > Plugins.' : `Known: ${Object.keys(Formats).join(', ')}.`);
				}
				// Formats[id].new() would open a settings dialog.
				if (!newProject(Formats[id])) throw new ToolError('INTERNAL', 'Blockbench did not create the project.');
				const project = Project as BB.Project;
				project.name = name;
				for (const [key, value] of Object.entries(profile?.projectSettings ?? {})) project[key] = value;
				if (textureSize) [project.texture_width, project.texture_height] = textureSize;
				if (profile) {
					project.box_uv = profile.boxUv;
					project.bbmcp = { v: 1, target };
				}
				Canvas.updateAll();
				return { uuid: project.uuid };
			},
		}),

		'core.load': defineMethod<{ path: string; name: string; content: string }, unknown>({
			mode: 'write',
			project: false,
			async run({ path, name, content }) {
				const before = new Set(ModelProject.all);
				loadModelFile({ path, name, content });
				if (Project && !before.has(Project)) expectReload(Texture.all.map((texture) => texture.uuid));
				await settleTextures();
				const project = Project as BB.Project;
				if (!project || (before.has(project) && project.save_path !== path)) throw new ToolError('BAD_INPUT', `Blockbench could not open ${name}.`);
				return { uuid: project.uuid, already: before.has(project) };
			},
		}),

		'core.select': defineMethod<{ uuid: string }, unknown>({
			mode: 'write',
			project: false,
			run({ uuid }) {
				const project = ModelProject.all.find((p) => p.uuid === uuid);
				if (!project?.select()) throw new ToolError('NO_PROJECT', 'That project is not open any more.');
				return {};
			},
		}),

		/** Our notes in the project: brief, stage, waivers, palette, target, ext. `null` removes a field. */
		'core.meta': defineMethod<{ patch: Record<string, unknown>; label: string }, unknown>({
			mode: 'write',
			project: true,
			run({ patch, label }, ctx) {
				const allowed = ['target', 'stage', 'brief', 'waivers', 'palette', 'ext'];
				const unknown = Object.keys(patch).filter((key) => key !== 'locks' && !allowed.includes(key));
				if (unknown.length) throw new ToolError('BAD_INPUT', `Unknown project notes: ${unknown.join(', ')}.`);
				ctx.setMeta(Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, value ?? undefined])), label);
				return { meta: ctx.snapshot().meta };
			},
		}),

		/** The .bbmodel text. The server writes it to disk and then reports back with core.saved. */
		'core.compile': defineMethod<object, unknown>({
			mode: 'read',
			project: true,
			run: () => ({ content: String(Codecs.project.compile()) }),
		}),
		'core.saved': defineMethod<{ path: string; name: string }, unknown>({
			mode: 'write',
			project: true,
			run({ path, name }, ctx) {
				ctx.project.save_path = path;
				ctx.project.name = name;
				ctx.project.saved = true;
				ctx.record('Save project');
				return {};
			},
		}),

		'core.script': defineMethod<{ code: string; label: string }, unknown>({
			mode: 'write',
			project: true,
			run({ code, label }, ctx) {
				if (!scriptsAllowed()) {
					throw new ToolError('GATE', 'Scripts are switched off in Blockbench.', 'Use the other tools. If nothing else works, ask the user to allow scripts under Settings > General > Blockbench MCP.');
				}
				const run = new Function('ctx', 'kit', `"use strict";\n${code}`);
				const { value } = ctx.transact({ label: `Script: ${label}`, textures: 'all', animations: 'all' }, () => run(ctx, { createTexture, writePixels, BBAnimation }));
				return { value: value === undefined ? null : JSON.parse(JSON.stringify(value)) };
			},
		}),
	},
});
