import {
	allItems, diffSnapshots, isEmptyDiff, makeRef, mergeDiffs, sameJson, type Actor, type ClientInfo, type Diff, type JournalEntry, type OpenProject,
	type Seen, type Snapshot, type Sync,
} from '@bbmcp/contract';
import { readMeta } from './meta.ts';
import { capture, hashBytes, readPixels } from './snapshot.ts';

const MAX_ENTRIES = 600;
/** Above this many pixels in all textures together, only textures known to have changed are read again. */
const PIXEL_BUDGET = 1 << 20;

export interface Entry extends JournalEntry {
	/** The undo step this entry belongs to, when there is one. */
	step?: BB.UndoEntry;
}

/** Everything we remember about one open project. */
export class ProjectState {
	readonly project: BB.Project;
	/** Changes when the plugin restarts: revisions from before mean nothing any more. */
	readonly epoch = Math.random().toString(36).slice(2, 10);
	rev = 0;
	entries: Entry[] = [];
	/** The model as of `rev`, pixels included. */
	shadow!: Snapshot;
	constructor(project: BB.Project) {
		this.project = project;
	}
}

export interface RecordOptions {
	actor: Actor;
	client?: ClientInfo;
	label: string;
	step?: BB.UndoEntry;
	/** Textures whose pixels may have changed. `all` reads everything. Default: whatever fits the budget. */
	textures?: 'all' | readonly string[];
}

/**
 * Journal by comparison: after every event the model is read again and compared with the last known state. Slower than
 * reading undo entries, but it cannot miss anything and does not depend on their format.
 */
export class Journal {
	readonly #states = new WeakMap<BB.Project, ProjectState>();
	readonly #listeners = new Set<(entry: Entry, state: ProjectState) => void>();

	/** State of the active project. */
	current(): ProjectState | null {
		const project = Project as BB.Project | 0;
		return project ? this.of(project) : null;
	}
	of(project: BB.Project): ProjectState {
		let state = this.#states.get(project);
		if (!state) {
			state = new ProjectState(project);
			this.#states.set(project, state);
		}
		if (!state.shadow && project === Project) state.shadow = capture(state.epoch, state.rev, { pixels: true });
		return state;
	}
	/** Takes the current state as the starting point without writing it down, e.g. after a file has finished loading. */
	rebase(project: BB.Project): void {
		const state = this.of(project);
		if (project === Project) state.shadow = capture(state.epoch, state.rev, { pixels: true });
	}
	onEntry(listener: (entry: Entry, state: ProjectState) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Reads the active project, reusing pixels that cannot have changed. */
	read(state: ProjectState, textures?: 'all' | readonly string[]): Snapshot {
		const total = Texture.all.reduce((sum, t) => sum + t.canvas.width * t.canvas.height, 0);
		const everything = textures === 'all' || total <= PIXEL_BUDGET;
		return capture(state.epoch, state.rev, {
			pixels: true,
			trusted: (texture) => {
				if (everything || textures?.includes(texture.uuid)) return undefined;
				const old = state.shadow.textures.find((t) => t.uuid === texture.uuid);
				if (!old || old.width !== texture.canvas.width || old.height !== texture.canvas.height) return undefined;
				return { hash: old.hash, pixels: state.shadow.pixels![old.ref], layers: Object.fromEntries((old.layers ?? []).map((layer) => [layer.uuid, layer.hash])) };
			},
		});
	}

	/** Compares the active project with its last known state and writes down the difference, if there is one. */
	record(options: RecordOptions): Entry | null {
		const state = this.current();
		if (!state) return null;
		const now = this.read(state, options.textures);
		return this.commit(state, now, diffSnapshots(state.shadow, now), options);
	}
	/** Writes down a difference that is already known. */
	commit(state: ProjectState, now: Snapshot, diff: Diff, options: RecordOptions): Entry | null {
		if (isEmptyDiff(diff)) {
			state.shadow = now;
			now.rev = state.rev;
			return null;
		}
		state.rev++;
		now.rev = state.rev;
		state.shadow = now;
		const entry: Entry = { rev: state.rev, at: Date.now(), actor: options.actor, label: options.label, diff };
		if (options.client) entry.client = options.client.id;
		if (options.step) entry.step = options.step;
		state.entries.push(entry);
		if (state.entries.length > MAX_ENTRIES) state.entries.splice(0, state.entries.length - MAX_ENTRIES);
		for (const listener of this.#listeners) {
			try {
				listener(entry, state);
			} catch (error) {
				console.error('[bbmcp] journal listener:', error);
			}
		}
		return entry;
	}

	/** Entries after a revision, or null when the journal does not reach back that far. */
	since(state: ProjectState, seen: Seen): Entry[] | null {
		if (seen.epoch !== state.epoch) return null;
		if (seen.rev >= state.rev) return [];
		if (state.entries.length === 0 || state.entries[0].rev > seen.rev + 1) return null;
		return state.entries.filter((entry) => entry.rev > seen.rev);
	}

	/** The part of an answer that tells a client what happened. `from` is the revision before the current call. */
	sync(state: ProjectState, client: ClientInfo | undefined, seen: Seen | undefined, from: number): Sync {
		const sync: Sync = { project: makeRef(state.project.name, state.project.uuid), epoch: state.epoch, rev: state.rev };
		const put = (key: 'mine' | 'user' | 'external' | 'peers', entries: Entry[]) => {
			const diff = mergeDiffs(entries.map((entry) => entry.diff));
			if (!isEmptyDiff(diff)) sync[key] = diff;
		};
		const own = (entry: Entry) => entry.actor === 'ai' && entry.client === client?.id;
		put('mine', state.entries.filter((entry) => entry.rev > from && own(entry)));
		if (!seen) return sync;
		const missed = this.since(state, seen);
		if (!missed) return { ...sync, reset: true };
		put('user', missed.filter((entry) => entry.actor === 'user'));
		put('external', missed.filter((entry) => entry.actor === 'external'));
		put('peers', missed.filter((entry) => entry.actor === 'ai' && !own(entry)));
		return sync;
	}

	list(): OpenProject[] {
		return ModelProject.all.map((project) => {
			const state = this.of(project);
			const out: OpenProject = {
				ref: makeRef(project.name, project.uuid),
				uuid: project.uuid,
				name: project.name,
				format: project.format?.id ?? '',
				active: project === Project,
				epoch: state.epoch,
				rev: state.rev,
			};
			if (project.save_path) out.savePath = project.save_path;
			const { target } = readMeta(project);
			if (target) out.target = target;
			return out;
		});
	}
}

/** Structure, order and pixels identical? Used to prove that a rollback left nothing behind. */
export function differences(before: Snapshot, after: Snapshot): string[] {
	const out: string[] = [];
	const old = new Map(allItems(before).map((item) => [item.uuid, item]));
	for (const item of allItems(after)) {
		const was = old.get(item.uuid);
		old.delete(item.uuid);
		if (!was) out.push(`${item.ref} left over`);
		else if (!sameJson(was as never, item as never)) out.push(`${item.ref} differs`);
	}
	for (const item of old.values()) out.push(`${item.ref} missing`);
	const { saved: _a, ...a } = before.project, { saved: _b, ...b } = after.project;
	if (!sameJson(a as never, b as never)) out.push('project settings differ');
	if (!sameJson(before.meta as never, after.meta as never)) out.push('project notes differ');
	return out;
}

export { hashBytes, readPixels };
