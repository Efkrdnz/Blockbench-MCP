import { diffSnapshots, type Snapshot } from '@bbmcp/contract';
import { expectReload, settleTextures, type Core } from '../../core/api.ts';

/** Quiet time after the user's last click or key before we look for changes that left no undo step. */
const SETTLE = 250;

interface LatePictures {
	project: BB.Project;
	textures: string[];
	actor: 'user' | 'external';
	label: string;
}

/**
 * Names the author of changes that Blockbench does not write into its undo history. Without this they surface at the
 * next AI call as "external, author unknown". The rules, most certain first:
 *
 * 1. A picture that finishes loading after its undo step (import, change file, discard) belongs to whoever made the step.
 * 2. A picture read again from disk is `external`: the file changed, we cannot know who did it.
 * 3. Project settings that were confirmed in the dialog are the user's.
 * 4. An edit that is still open (a drag, a brush stroke, a slider) is the user's.
 * 5. Any other change to the model right after real mouse or keyboard input is the user's. Pixels are left out here:
 *    they could just as well come from a file, so they stay `external` unless rule 1 or 4 knows better.
 *
 * The AI's own changes are in the journal the moment they are made, so nothing here can blame the user for them.
 */
export function watchAuthors(core: Core): () => void {
	const { journal, timers } = core;
	const cleanup: (() => void)[] = [];
	/** Real input since the last comparison. */
	let touched = false;
	/** A request is being handled: what changes now may be the AI's, and the dispatcher keeps the books. */
	let running = false;
	let timer: any;

	const late: LatePictures[] = [];

	const claim = () => {
		if (running || !touched || Undo?.current_save) return;
		touched = false;
		commit(core, 'user', 'Change without an undo step', { model: true });
	};
	const schedule = () => {
		timers.clearTimeout(timer);
		timer = timers.setTimeout(claim, SETTLE);
	};
	cleanup.push(() => timers.clearTimeout(timer));

	const input = (event: Event) => {
		if (!event.isTrusted) return;
		touched = true;
		schedule();
	};
	for (const type of ['pointerup', 'keyup', 'change', 'drop']) {
		window.addEventListener(type, input, true);
		cleanup.push(() => window.removeEventListener(type, input, true));
	}

	cleanup.push(
		core.on('call', ({ phase }) => {
			if (phase === 'end') {
				running = false;
				if (touched) schedule();
				return;
			}
			// This runs before the dispatcher looks for changes of unknown origin.
			if (Undo?.current_save) commit(core, 'user', 'Edit in progress', { model: true, pictures: openPictures() });
			else claim();
			running = true;
		}),
	);

	const listen = (event: string, handler: (data: any) => void) => {
		Blockbench.on(event, handler);
		cleanup.push(() => Blockbench.removeListener(event, handler));
	};
	listen('update_project_settings', () => {
		if (!running) commit(core, 'user', 'Change project settings', { model: true });
	});
	// Last moment before the tab is left.
	listen('save_editor_state', claim);

	const finish = (item: LatePictures) => {
		if (Project !== item.project) return void late.push(item);
		commit(core, item.actor, item.label, { pictures: item.textures });
	};
	const await_ = (item: LatePictures) => {
		// Registering now makes the dispatcher wait for the picture, too, and puts us in front of it.
		expectReload(item.textures);
		void settleTextures().then(() => finish(item));
	};
	listen('select_project', () => {
		for (const item of late.splice(0)) {
			if (item.project === Project) finish(item);
			else if (ModelProject.all.includes(item.project)) late.push(item);
		}
	});

	cleanup.push(
		core.on('entry', (entry, state) => {
			if (entry.actor !== 'user' || !entry.step) return;
			const textures = entry.diff.added.filter((item) => item.kind === 'texture').map((item) => item.uuid);
			if (textures.length) await_({ project: state.project, textures, actor: 'user', label: entry.label });
		}),
	);

	const known = (texture: BB.Texture) => !!Project && Texture.all.includes(texture);
	cleanup.push(
		// The file watcher, "Refresh texture" and "Discard changes" all end here.
		wrap(Texture.prototype, 'refresh', (texture: BB.Texture, result) => {
			if (result === false || !known(texture)) return;
			const discarding = !!Undo.current_save;
			await_({ project: Project as BB.Project, textures: [texture.uuid], actor: discarding ? 'user' : 'external', label: discarding ? 'Discard texture changes' : `Reload ${texture.name} from disk` });
		}),
		// On a texture that is already in the project this is "Change file"; during an import it is not in the list yet.
		wrap(Texture.prototype, 'fromPath', (texture: BB.Texture) => {
			if (known(texture) && !running) await_({ project: Project as BB.Project, textures: [texture.uuid], actor: 'user', label: 'Change texture file' });
		}),
	);

	return () => cleanup.reverse().forEach((undo) => undo());
}

/** Pictures the open undo step is about, e.g. the one under the brush. */
function openPictures(): string[] {
	const { textures = [], layers = [] } = Undo.current_save?.aspects ?? {};
	return [...textures, ...layers.map((layer: any) => layer.texture)].map((texture: any) => texture?.uuid).filter(Boolean);
}

/** Writes down only the part we can vouch for. What is left out stays visible as a difference and is found later. */
function commit(core: Core, actor: 'user' | 'external', label: string, scope: { model?: boolean; pictures?: readonly string[] }): void {
	const { journal } = core;
	const state = journal.current();
	if (!state) return;
	const before = state.shadow;
	const now = journal.read(state, scope.pictures ?? []);
	const after = scope.model ? now : { ...before, pixels: { ...before.pixels } };
	after.textures = mergePictures(before, now, after, scope.pictures ?? [], !!scope.model);
	journal.commit(state, after, diffSnapshots(before, after), { actor, label });
}

function mergePictures(before: Snapshot, now: Snapshot, after: Snapshot, vouched: readonly string[], addNew: boolean): Snapshot['textures'] {
	const old = new Map(before.textures.map((texture) => [texture.uuid, texture]));
	const pixels: NonNullable<Snapshot['pixels']> = {};
	const current = new Map(now.textures.map((texture) => [texture.uuid, texture]));
	const list = addNew ? now.textures : before.textures;
	const out = list.map((item) => {
		const was = old.get(item.uuid), is = current.get(item.uuid);
		const [texture, source] = was && !(is && vouched.includes(item.uuid)) ? [was, before] : [is!, now];
		if (source.pixels?.[texture.ref]) pixels[texture.ref] = source.pixels[texture.ref];
		return texture;
	});
	after.pixels = pixels;
	return out;
}

/** Runs `then` after a method of Blockbench. Returns what restores the original. */
function wrap(owner: any, name: string, then: (self: any, result: unknown) => void): () => void {
	const original = owner[name];
	let active = true;
	const wrapped = function (this: unknown, ...args: unknown[]) {
		const result = original.apply(this, args);
		if (active) {
			try {
				then(this, result);
			} catch (error) {
				console.error(`[bbmcp] after ${name}:`, error);
			}
		}
		return result;
	};
	owner[name] = wrapped;
	return () => {
		active = false;
		// Another plugin may have wrapped ours since.
		if (owner[name] === wrapped) owner[name] = original;
	};
}
