import { createHash } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import { TARGETS, ToolError, type Snapshot, type TargetId } from '@bbmcp/contract';
import { target as targetId, vec3 } from '@bbmcp/contract/schemas';
import { defineFeature, defineTool, z, type ToolContext } from '../../core/api.ts';
import { DISPLAY_SLOTS, type DisplayJson } from './blockModel.ts';
import { explain, fitDisplay, framing, GECKO_LIFT, holdOf, SIDES, type Side } from './displayFit.ts';
import { buildBundle, type Compiled, type OutputFile } from './exporter.ts';
import { describeProblem, limitProblems } from './limits.ts';
import { inspectMod, MAPPINGS, MINECRAFT, type Mappings, type MinecraftVersion, type ModProject } from './mod.ts';
import { isModId, isResourceName, resourceName } from './names.ts';
import { paths, type Destination, type Kind } from './placement.ts';
import { exportedCubes } from './quads.ts';

/** Kept in the .bbmodel, so that the next export needs no arguments. */
interface Settings {
	kind?: Kind;
	name?: string;
	folder?: string;
	modId?: string;
	minecraft?: MinecraftVersion;
	mappings?: Mappings;
	package?: string;
	particle?: string;
	facing?: boolean;
	/** Fingerprints of the files as we wrote them. A file that still has its fingerprint may be replaced without asking. */
	written?: Record<string, string>;
}
const settingsOf = (snapshot: Snapshot) => (snapshot.meta.ext?.target ?? {}) as Settings;
const fingerprint = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex').slice(0, 16);

const where = {
	kind: z.enum(['block', 'item']).optional().describe('java_block targets: whether the model is a block or an item. Default block'),
	name: z.string().max(80).optional().describe('Registry name used for the files, e.g. bog_frog. Default: the project name'),
	folder: z.string().optional().describe('Folder of the mod project (the one with build.gradle), or any folder for loose files. Inside the working folder. Default: the working folder if it is a mod'),
	mod_id: z.string().optional().describe('Read from the mod\'s build files when left out'),
	minecraft: z.enum(MINECRAFT).optional().describe('Read from the target or the build files when left out'),
	mappings: z.enum(MAPPINGS).optional().describe('Names used in Java classes. Read from the build files when left out'),
	package: z.string().regex(/^[a-z_][\w]*(\.[a-z_][\w]*)*$/i, 'must be a Java package').optional().describe('Vanilla entities: package of the model class. Default: <package of the mod>.client.model'),
};
type Where = { [K in keyof typeof where]?: z.infer<(typeof where)[K]> } & { particle?: string; facing?: boolean };

function merge(stored: Settings, input: Where): Settings {
	const out: Settings = { ...stored };
	if (input.kind) out.kind = input.kind;
	if (input.name !== undefined) {
		if (!isResourceName(input.name)) throw new ToolError('BAD_INPUT', `"${input.name}" cannot be a file name in a mod: only a-z, 0-9, _ - . and / are allowed.`, `Try "${resourceName(input.name) || 'my_model'}".`);
		out.name = input.name;
	}
	if (input.folder !== undefined) {
		if (input.folder !== stored.folder) for (const key of ['modId', 'minecraft', 'mappings', 'package', 'written'] as const) delete out[key];
		out.folder = input.folder;
	}
	if (input.mod_id !== undefined) {
		if (!isModId(input.mod_id)) throw new ToolError('BAD_INPUT', `"${input.mod_id}" is not a legal mod id.`);
		out.modId = input.mod_id;
	}
	if (input.minecraft) out.minecraft = input.minecraft;
	if (input.mappings) out.mappings = input.mappings;
	if (input.package) out.package = input.package;
	if (input.particle) out.particle = input.particle;
	if (input.facing !== undefined) out.facing = input.facing;
	return out;
}

const SAME_AS: Record<string, MinecraftVersion> = { '1.20': '1.20.1', '1.20.1': '1.20.1', '1.21': '1.21.1', '1.21.1': '1.21.1' };

async function destination(ctx: ToolContext, snapshot: Snapshot, target: TargetId, settings: Settings, loose = false): Promise<{ to: Destination; mod: ModProject | null }> {
	// A path from another computer or another working folder is no use here.
	const folder = settings.folder ?? '.';
	const full = await ctx.files.resolve(folder);
	const mod = await inspectMod(ctx.files, full);
	// A check writes nothing, so it needs no place for the files.
	if (!mod && !loose && settings.folder === undefined) {
		throw new ToolError('BAD_INPUT', `${full} is not a mod project: there is no build.gradle and no mods.toml or fabric.mod.json.`, 'Pass folder: the mod\'s folder below it, or any other folder to get the files side by side.');
	}
	const wanted = /1_2\d_1$/.exec(target)?.[0].replaceAll('_', '.') as MinecraftVersion | undefined;
	const found = mod?.minecraft;
	if (found && !settings.minecraft && !SAME_AS[found]) {
		throw new ToolError('TARGET_LIMIT', `This mod is for Minecraft ${found}. Exports are made and checked for ${MINECRAFT.join(' and ')}.`, 'If the user wants the files anyway, pass minecraft with the closer version and say that nothing was checked for theirs.');
	}
	const minecraft = settings.minecraft ?? (found ? SAME_AS[found] : undefined) ?? wanted ?? '1.20.1';
	if (wanted && wanted !== minecraft) {
		throw new ToolError('TARGET_LIMIT', `The target is ${target}, but the mod is for Minecraft ${minecraft}.`, `Switch with bb_target set: ${target.replace(/1_2\d_1$/, minecraft.replaceAll('.', '_'))}.`);
	}
	const modId = settings.modId ?? mod?.modId;
	if (!modId && mod) throw new ToolError('BAD_INPUT', 'The build files do not say what the mod is called.', 'Pass mod_id.');
	const name = settings.name ?? resourceName(snapshot.project.name);
	if (!name) throw new ToolError('BAD_INPUT', `The project name "${snapshot.project.name}" gives no file name.`, 'Pass name, e.g. bog_frog.');
	const own = settings.package ?? (mod?.package ? `${mod.package}.client.model` : undefined);
	if (mod && !own && target.startsWith('vanilla_entity')) throw new ToolError('BAD_INPUT', 'The mod\'s main class was not found, so the package for the model class is unknown.', 'Pass package, e.g. com.example.mymod.client.model.');
	return {
		mod,
		to: {
			folder: full,
			mod: !!mod,
			resources: mod?.resources ?? '',
			java: mod?.java ?? '',
			modId: modId ?? 'modid',
			name,
			package: own ?? 'com.example.client.model',
			minecraft,
			mappings: settings.mappings ?? mod?.mappings ?? 'mojmap',
			loader: mod?.loader,
		},
	};
}

function targetOf(snapshot: Snapshot): TargetId {
	const { target } = snapshot.meta;
	if (target) return target;
	const { weapon } = (snapshot.meta.ext ?? {}) as { weapon?: { name: string } };
	if (weapon) throw new ToolError('BAD_INPUT', 'This weapon was made with bb_weapon, which writes its own files for the game.', `bb_weapon with name ${weapon.name} and run: "game", or "game --mod FOLDER".`);
	const fitting = Object.values(TARGETS).filter((profile) => profile.format === snapshot.project.format).map((profile) => profile.id);
	throw new ToolError('BAD_INPUT', 'This project has no target yet.', fitting.length ? `Set one with bb_target: ${fitting.join(', ')}.` : 'Its format fits no Minecraft target. Create a project for one with bb_project.');
}

/** Paths as the AI writes them, relative to the working folder. */
function short(ctx: ToolContext, path: string): string {
	const way = relative(ctx.files.roots[0], path);
	return (way.startsWith('..') || isAbsolute(way) ? path : way).replaceAll('\\', '/');
}

const remember = (ctx: ToolContext, snapshot: Snapshot, settings: Settings, label: string, patch: object = {}) =>
	ctx.call('core.meta', { label, patch: { ...patch, ext: { ...snapshot.meta.ext, target: settings } } });

const target = defineTool({
	name: 'bb_target',
	title: 'What the model is for',
	description: [
		'Shows or sets the Minecraft target: what the game can hold (angles, bounds, UV mode, easing), what in the current model does not fit yet, and where the export will put its files.',
		'Reads the mod\'s build files by itself: loader, Minecraft version, mod id, main package. Call it once early, and before bb_export.',
		'set changes the target within the same Blockbench format, e.g. from 1.20.1 to 1.21.1. Another format needs a new project.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: { set: targetId.optional().describe('New target'), ...where },
	async run({ set, ...input }, ctx) {
		const snapshot = await ctx.snapshot();
		const id = set ?? targetOf(snapshot);
		const profile = TARGETS[id];
		if (profile.format !== snapshot.project.format) {
			throw new ToolError('TARGET_LIMIT', `${id} needs a ${profile.format} project, this one is ${snapshot.project.format}.`, `Create one with bb_project new, target ${id}.`);
		}
		const settings = merge(settingsOf(snapshot), input);
		const lines = [`${id}: ${profile.label}`];
		const { limits } = profile;
		lines.push([
			profile.boxUv ? 'box UV' : 'per-face UV',
			profile.singleTexture ? 'one texture and a glow mask for it' : 'several textures',
			profile.bones ? 'bones' : 'no bones',
			limits.bounds ? `corners within ${limits.bounds.min[0]}..${limits.bounds.max[0]}` : '',
			limits.cubeAngles ? `cube angles ${limits.cubeAngles.join(', ')}${limits.singleAxis ? ' around one axis' : ''}` : 'free angles',
			profile.animation ? `animation: ${profile.format === 'geckolib_model' ? 'linear, step, catmullrom and all GeckoLib easings' : 'linear and catmullrom'}, everything else is written as one key per tick` : 'no animation in the file',
		].filter(Boolean).join(' · '));

		const problems = exportedCubes(snapshot).length ? limitProblems(snapshot, profile) : [];
		if (!exportedCubes(snapshot).length) lines.push('The model is still empty.');
		else lines.push(problems.length ? 'Does not fit yet:' : 'Everything in the model fits.', ...problems.map((problem) => `  ${describeProblem(problem)}`));

		// Where files go is an extra: a project may have a target long before there is a mod.
		try {
			const { to, mod } = await destination(ctx, snapshot, id, settings);
			const at = paths(id, settings.kind ?? 'block', to);
			lines.push(mod ? `Mod: ${to.modId} · ${mod.loader ?? 'unknown loader'} · Minecraft ${mod.minecraft ?? `${to.minecraft} (assumed)`}${id.startsWith('vanilla_entity') ? ` · ${to.mappings} · ${to.package}` : ''}` : `Loose files in ${short(ctx, to.folder) || '.'}`);
			const main = profile.format === 'java_block' ? at.blockModel : profile.format === 'geckolib_model' ? at.geo : at.javaModel;
			lines.push(`Export goes to ${short(ctx, main)}${profile.format === 'java_block' && !settings.kind ? ' (as a block; pass kind: item for an item)' : ''}`);
		} catch (error) {
			const { message, next } = ToolError.from(error);
			lines.push(`Export: ${message}${next ? ` ${next}` : ''}`);
			// What the caller just asked for must not fail quietly. Kind and version hold without a mod at hand.
			if (input.folder || input.mod_id || input.package) throw error;
		}

		if (set || Object.keys(input).length) {
			await ctx.call('target.settings', { settings: profile.projectSettings });
			await remember(ctx, snapshot, settings, `Target ${id}`, { target: id });
		}
		return { text: lines.join('\n') };
	},
});

const exporter = defineTool({
	name: 'bb_export',
	title: 'Export for the game',
	description: [
		'Writes everything the game needs for the project\'s target into the mod: block or item model, GeckoLib model and animations, or Java model and animation classes, plus the texture and its glow mask. Says which lines of code the mod needs: for a block its properties, its facing and a VoxelShape that fits.',
		'Before anything is written, the files are read back the way Minecraft or GeckoLib reads them and compared with the model: every face, its piece of the texture, every bone, every animated channel at every tick. If something differs, nothing is written and you are told what.',
		'Faces on the border of a block get their cullface in the file; one set by hand stays.',
		'Use this and not GeckoLib\'s own export in Blockbench: that one leaves out the corrections that keep animations smooth in the game.',
		'Files that someone changed by hand since the last export are left alone unless overwrite is set. check_only does it all except writing.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		...where,
		particle: z.string().max(200).optional().describe('Blocks and items: texture of the breaking particles, e.g. minecraft:block/spruce_planks, or a texture of the model. Remembered. Default: the model\'s own'),
		facing: z.boolean().optional().describe('Blocks: the front (north) turns towards the player who places it. Writes the blockstate with four directions and gives the code for the property. false: it never turns. Remembered'),
		check_only: z.boolean().default(false).describe('Compare and list the files, write nothing'),
		companions: z.boolean().default(false).describe('Blocks: also write a simple blockstate and item model if the mod has none'),
		overwrite: z.boolean().default(false).describe('Replace files that were changed by hand or come from elsewhere. Only when the user agrees'),
		allow_differences: z.boolean().default(false).describe('Write although the read-back differs. Only when the user knows about it'),
	},
	async run({ check_only, companions, overwrite, allow_differences, ...input }, ctx) {
		let snapshot = await ctx.snapshot({ pixels: true });
		const id = targetOf(snapshot);
		const profile = TARGETS[id];
		const problems = limitProblems(snapshot, profile);
		const errors = problems.filter((problem) => problem.severity === 'error');
		if (errors.length) throw new ToolError('TARGET_LIMIT', `The model does not fit ${id}:\n${errors.map((problem) => `  ${describeProblem(problem)}`).join('\n')}`, 'Fix these, then export again. Nothing was written.');
		const settings = merge(settingsOf(snapshot), input);
		const { to, mod } = await destination(ctx, snapshot, id, settings, check_only);
		const assumed = !settings.minecraft && !mod?.minecraft && !/1_2\d_1$/.test(id);
		if (profile.animation && snapshot.animations.length) snapshot = { ...(await ctx.snapshot({ motion: true })), pixels: snapshot.pixels };

		const compiled: Compiled = { display: (await ctx.call<{ display: Record<string, DisplayJson> }>('target.display')).value.display };
		if (profile.format === 'java_block') compiled.block = (await ctx.call<NonNullable<Compiled['block']>>('target.compile', { what: 'java_block' })).value;
		if (profile.format === 'geckolib_model') {
			compiled.geo = (await ctx.call<{ model: NonNullable<Compiled['geo']> }>('target.compile', { what: 'geo' })).value.model;
			if (snapshot.animations.some((animation) => animation.effects)) compiled.effects = (await ctx.call<{ effects: NonNullable<Compiled['effects']> }>('target.compile', { what: 'effects' })).value.effects;
		}
		if (input.particle && !/^java_block|block$|item$/.test(id)) throw new ToolError('BAD_INPUT', `particle is for blocks and items, not for ${id}.`);
		if (input.particle && id === 'geckolib4.block' && !companions) throw new ToolError('BAD_INPUT', 'The particle texture stands in the block model, which is written only with companions: true.');
		const kind = settings.kind ?? 'block';
		const block = (profile.format === 'java_block' && kind === 'block') || id === 'geckolib4.block';
		if (input.facing !== undefined && !block) throw new ToolError('BAD_INPUT', 'facing is for blocks.');
		// Asking for another number of directions is asking for the file that holds them.
		const turns = profile.format === 'java_block' && (input.facing || (input.facing === false && settingsOf(snapshot).facing));
		const bundle = buildBundle(snapshot, compiled, { target: id, kind, to, companions: companions || !!turns, particle: settings.particle, facing: settings.facing });

		const { differences } = bundle;
		const list = [...differences.slice(0, 12).map((line) => `  ${line}`), ...(differences.length > 12 ? [`  … ${differences.length - 12} more`] : [])].join('\n');
		if (differences.length && !allow_differences) {
			throw new ToolError('TARGET_LIMIT', `Read back as the game does, the files would not show this model:\n${list}`, 'Nothing was written. Change these parts, or ask the user before passing allow_differences: true.');
		}

		const written = settings.written ?? {};
		const plan: { file: OutputFile; key: string; same: boolean }[] = [], blocked: string[] = [], kept: string[] = [];
		for (const file of bundle.files) {
			const key = short(ctx, file.path);
			const there = (await ctx.files.exists(file.path)) ? await ctx.files.read(file.path) : null;
			const same = !!there && there.equals(Buffer.from(file.data));
			// A starter belongs to the mod's author as soon as it is not ours any more, letter by letter.
			if (there && file.starter && (same || fingerprint(there) !== written[key])) kept.push(key);
			else if (there && !same && !overwrite && fingerprint(there) !== written[key]) blocked.push(key);
			else plan.push({ file, key, same });
		}
		if (blocked.length && !check_only) {
			throw new ToolError('CONFLICT', `These files were changed by hand or come from elsewhere: ${blocked.join(', ')}. Nothing was written.`, 'Ask the user whether they may be replaced, then pass overwrite: true. Or pick another name.');
		}

		if (!check_only) {
			const fresh: Record<string, string> = { ...written };
			for (const { file, key, same } of plan) {
				if (!same) {
					const full = await ctx.files.write(file.path, file.data, { overwrite: true });
					if (!(await ctx.files.read(full)).equals(Buffer.from(file.data))) throw new ToolError('INTERNAL', `${key} is not on the disk as it was written.`, 'Check whether another program has the file open, then export again.');
				}
				fresh[key] = fingerprint(file.data);
			}
			await remember(ctx, snapshot, { ...settings, written: fresh }, 'Export');
		}
		const lines = [differences.length
			? `${check_only ? 'Nothing written' : 'Written on request'}, DIFFERENT IN THE GAME:\n${list}`
			: `${check_only ? 'Nothing written, this was a check' : 'Written'}. Read back for ${to.minecraft} and equal to the model: ${bundle.checked.join(', ')}.${assumed ? ' That version was assumed, because neither the target nor the folder names one: pass minecraft for the other.' : ''}`];
		if (blocked.length) lines.push(`Changed by hand, an export would stop at: ${blocked.join(', ')}`);
		// The folder once, not on every line.
		const assets = `${short(ctx, paths(id, kind, to).assets)}/`;
		const inAssets = plan.some(({ key }) => key.startsWith(assets));
		if (inAssets) lines.push(assets);
		lines.push(...plan.map(({ key, file, same }) => `  ${inAssets && key.startsWith(assets) ? key.slice(assets.length) : key} · ${file.what}${same ? ' · unchanged' : ''}`));
		if (kept.length) lines.push(`Already there, left as they are: ${kept.join(', ')}`);
		const state = settings.facing && bundle.files.find((file) => file.what === 'blockstate, four directions');
		if (state && kept.includes(short(ctx, state.path)) && !(await ctx.files.read(state.path)).equals(Buffer.from(state.data))) lines.push(`That blockstate is not ours, so it was not given the four directions. It needs: ${JSON.stringify(JSON.parse(state.data as string))}`);
		if (bundle.usage.length) {
			const said = (ctx.session.data.get('target') as Map<string, string> | undefined) ?? new Map<string, string>(), usage = bundle.usage.join('\n');
			ctx.session.data.set('target', said);
			lines.push(...(said.get(snapshot.project.uuid) === usage ? ['In the mod: the same lines as before.'] : ['In the mod:', ...bundle.usage.map((line) => `  ${line}`)]));
			said.set(snapshot.project.uuid, usage);
		}
		for (const text of [...bundle.notes, ...problems.map((problem) => describeProblem(problem).replace('[note] ', ''))]) lines.push(`Note: ${text}`);
		if (!to.mod) lines.push('These are loose files. In the mod they belong under src/main/resources/assets/<mod id>, Java classes under src/main/java.');
		return { text: lines.join('\n') };
	},
});

const slotValues = z.object({ rotation: vec3.optional(), translation: vec3.optional(), scale: vec3.optional() });
const VIEWS = { gui: 'gui', firstperson: 'firstperson_righthand', thirdperson: 'thirdperson_righthand', ground: 'ground' } as const;
type View = keyof typeof VIEWS;

const display = defineTool({
	name: 'bb_display',
	title: 'How an item sits in hand and inventory',
	description: [
		'Sets the display values of an item or block model and shows the result: inventory slot (large and at its true 64, 32 and 16 px), first person, third person, dropped on the ground. Says for each slot which value moves what, and in first person how much of the screen the item covers.',
		'fit works all slots out from the model\'s real size. handheld: a sword, tool or staff, blade pointing up in the project; pass grip, the point where the fist closes, and edge, the side that strikes. First person is chosen so that the item stays in the picture. block: like a vanilla block.',
		'slots sets single values, in degrees, pixels and factors; null clears a slot. Left-hand slots are normally left empty, the game mirrors the right hand.',
		'Without fit and slots it only shows the current state.',
	].join('\n'),
	scope: 'project',
	effect: 'write',
	input: {
		fit: z.enum(['handheld', 'block']).optional().describe('Work out all slots'),
		grip: vec3.optional().describe('handheld: point in model coordinates where the fist closes. Default: a little above the lower end'),
		edge: z.enum(Object.keys(SIDES) as [Side, ...Side[]]).optional().describe('handheld: side of the model with the cutting edge, axe head or hook. It faces down and forward in the hand. Default: the side that stands out furthest from the grip'),
		yaw: z.number().min(-90).max(90).optional().describe('handheld, first person: degrees around the blade on top of the fit. More shows more of the flat side, less more of the edge'),
		size: z.number().min(0.1).max(4).default(1).describe('Size in the hand. 1: a model pixel is as large as a pixel of a vanilla sword'),
		slots: z.partialRecord(z.enum(DISPLAY_SLOTS), slotValues.nullable()).optional().describe('Single slots, applied after fit'),
		views: z.array(z.enum(Object.keys(VIEWS) as [View, ...View[]])).max(4).default(['gui', 'firstperson', 'thirdperson']).describe('Pictures to return'),
		picture: z.number().int().min(160).max(1024).default(400).describe('Height of each picture in pixels. The inventory picture holds the true sizes as well'),
	},
	async run({ fit, grip, edge, yaw, size, slots, views, picture }, ctx) {
		const snapshot = await ctx.snapshot();
		const { format } = snapshot.project;
		const centred = format === 'geckolib_model';
		if (format !== 'java_block' && !['geckolib4.item', 'geckolib4.block'].includes(snapshot.meta.target ?? '')) {
			throw new ToolError('TARGET_LIMIT', 'Only block, item and GeckoLib item or block models have display values.');
		}
		if (fit !== 'handheld' && (grip || edge || yaw !== undefined)) throw new ToolError('BAD_INPUT', 'grip, edge and yaw belong to fit: "handheld".');
		const cubes = exportedCubes(snapshot).length;
		if (fit && !cubes) throw new ToolError('BAD_INPUT', 'There is no cube to fit yet.');
		const change: Record<string, DisplayJson | null> = {};
		if (fit) {
			// Old left-hand values would no longer match.
			for (const slot of ['thirdperson_lefthand', 'firstperson_lefthand']) change[slot] = null;
			Object.assign(change, fitDisplay(snapshot, { style: fit, grip, edge, yaw, size, centred }));
		}
		for (const [slot, values] of Object.entries(slots ?? {})) {
			if (values?.translation?.some((v) => Math.abs(v) > 80) || values?.scale?.some((v) => Math.abs(v) > 4)) {
				throw new ToolError('TARGET_LIMIT', `${slot}: the game cuts translation at 80 and scale at 4.`);
			}
			change[slot] = values && { ...change[slot], ...values } as DisplayJson;
		}
		let current: Record<string, DisplayJson>;
		if (Object.keys(change).length) current = (await ctx.call<{ display: typeof current }>('target.setDisplay', { slots: change, label: fit ? `Display values, ${fit}` : 'Display values' })).value.display;
		else current = (await ctx.call<{ display: typeof current }>('target.display')).value.display;

		const lines: string[] = [];
		const hold = cubes ? holdOf(snapshot, { grip, edge, centred }) : null;
		if (fit === 'handheld' && hold) lines.push(`Taken as: tip ${hold.points}, edge ${hold.side}${edge ? '' : ' (a guess: pass edge if another side strikes)'}.`);
		// What was asked for comes first and with its explanation, the rest only as numbers.
		const shown = new Map(views.map((view) => [VIEWS[view] as string, view]));
		for (const slot of [...shown.keys(), ...Object.keys(current).filter((slot) => !shown.has(slot))]) {
			const values = current[slot], view = shown.get(slot);
			if (!values) continue;
			lines.push(`${slot}: rotation ${values.rotation!.join(', ')} · translation ${values.translation!.join(', ')} · scale ${[...new Set(values.scale)].length === 1 ? values.scale![0] : values.scale!.join(', ')}`);
			if (!hold || !view) continue;
			if (view === 'firstperson') lines.push(`  ${framing(snapshot, values, centred)}`);
			if (view !== 'ground') lines.push(`  ${explain(view, values, hold)}`);
		}
		if (!Object.keys(current).length) lines.push('No display values: the game shows the model at full size, unturned.');
		const images = views.length ? (await ctx.call('target.drawDisplay', { views, size: picture, lift: GECKO_LIFT, centred })).files : [];
		return { text: lines.join('\n'), images, next: images.length ? `Judge the pictures. Change single values with slots${fit === 'handheld' ? ', or fit again with another grip, edge or yaw' : ''}.` : undefined };
	},
});

export default defineFeature({ id: 'target', tools: [target, exporter, display] });
