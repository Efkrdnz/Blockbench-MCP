import { diffSnapshots, diffUuids, isEmptyDiff, makeRef, mergeDiffs, ToolError, type ClientInfo, type Diff, type Seen, type Snapshot } from '@bbmcp/contract';
import { BBAnimation } from './globals.ts';
import { differences, type Entry, type Journal, type ProjectState } from './journal.ts';
import { readMeta, writeMeta } from './meta.ts';

export interface TransactOptions {
	/** What the user reads in Blockbench's history, without the `AI:` prefix. */
	label: string;
	/** Textures whose pixels or settings this changes. New textures need not be listed. */
	textures?: BB.Texture[] | 'all';
	/** Animations this changes. New ones need not be listed. */
	animations?: BB.Animation[] | 'all';
	/** Item display settings (java_block display mode). */
	displaySlots?: string[];
}
export interface Transaction<T> {
	value: T;
	diff: Diff;
	/** null when nothing changed. */
	entry: Entry | null;
}
interface Caller {
	client?: ClientInfo;
	seen?: Seen;
}

/** Is someone in the middle of something? Returns what. An open undo step with the mouse button down is a drag or a brush stroke. */
export function busyWith(pointerDown: boolean): string | null {
	if (Transformer.dragging) return 'moving something in the 3D view';
	if (Undo?.current_save && pointerDown) return Modes.paint ? 'painting' : 'dragging something';
	return null;
}

/**
 * The only way to change a model.
 *
 * - One call is one undo step called `AI: <label>`.
 * - `edit` is synchronous. Decode images and compute layouts first.
 * - Bones, cubes, order, UVs and project settings need no declaration: they are compared before and after, and the
 *   undo step contains exactly what changed.
 * - Afterwards the change is checked: locked parts, parts someone else changed since the caller last looked, textures
 *   or animations that were touched without being named. Any of these undoes everything and throws.
 */
export function transact<T>(journal: Journal, caller: Caller, options: TransactOptions, edit: () => T): Transaction<T> {
	const state = journal.current();
	if (!state) throw new ToolError('NO_PROJECT', 'No project is open in Blockbench.', 'Create one with bb_project.');
	const textures = options.textures === 'all' ? Texture.all.slice() : (options.textures ?? []);
	const animations = options.animations === 'all' ? BBAnimation.all.slice() : (options.animations ?? []);

	// Whatever happened outside the undo history until now is not ours.
	journal.record({ actor: 'external', label: 'Change outside the undo history' });
	const before = state.shadow;
	const pictures = textures.map((texture) => ({ texture, copies: [texture, ...texture.layers].map((s: any) => ({ s, data: s.ctx.getImageData(0, 0, s.canvas.width, s.canvas.height) })) }));
	const aspects = {
		elements: Outliner.elements.slice(),
		groups: Group.all.slice(),
		outliner: true,
		textures,
		bitmap: true,
		texture_order: true,
		selected_texture: true,
		animations,
		uv_mode: true,
		...(options.displaySlots ? { display_slots: options.displaySlots } : {}),
	};
	const save = Undo.initEdit(aspects);

	const rollback = (): string[] => {
		restore(save, before, pictures);
		delete Undo.current_save;
		return differences(before, journal.read(state, 'all'));
	};
	const abort = (error: unknown): never => {
		const leaks = rollback();
		if (leaks.length) {
			console.error('[bbmcp] rollback left differences:', leaks, error);
			// Keep the journal honest: what is left is our doing.
			journal.record({ actor: 'ai', client: caller.client, label: 'Remains of a failed edit', textures: 'all' });
			throw new ToolError('INTERNAL', `The edit failed (${ToolError.from(error).message}) and could not be undone completely: ${leaks.slice(0, 5).join(', ')}.`, 'Call bb_context to see the current state and tell the user.');
		}
		throw error;
	};

	let value: T;
	let after: Snapshot;
	let diff: Diff;
	try {
		value = edit();
		if (value && typeof (value as { then?: unknown }).then === 'function') throw new ToolError('INTERNAL', 'transact() needs a synchronous edit function.');
		after = journal.read(state, 'all');
		diff = diffSnapshots(before, after);
		if (!isEmptyDiff(diff)) {
			checkDeclared(diff, before, textures, animations);
			checkLocks(diff, before, after);
			checkConflicts(journal, state, caller, diff);
		}
	} catch (error) {
		return abort(error);
	}

	if (isEmptyDiff(diff)) {
		Undo.cancelEdit(false);
		return { value, diff, entry: null };
	}

	refresh(diff);
	const step = Undo.finishEdit(`AI: ${options.label}`, trim(save, diff, before, after, aspects));
	const entry = journal.commit(state, after, diff, { actor: 'ai', client: caller.client, label: options.label, step });
	updateSelection();
	return { value, diff, entry };
}

function checkDeclared(diff: Diff, before: Snapshot, textures: BB.Texture[], animations: BB.Animation[]): void {
	const declared = new Set([...textures, ...animations].map((item) => item.uuid));
	const known = new Set([...before.textures, ...before.animations].map((item) => item.uuid));
	const stray = [...diff.changed, ...diff.removed].filter((item) => (item.kind === 'texture' || item.kind === 'animation') && known.has(item.uuid) && !declared.has(item.uuid));
	// Deleting or renaming a bone changes the tracks that belong to it; the caller must name those animations too.
	if (stray.length) throw new ToolError('INTERNAL', `The edit touched ${stray.map((item) => item.ref).join(', ')} without declaring it, so undo would not restore it.`);
}

function checkLocks(diff: Diff, before: Snapshot, after: Snapshot): void {
	const locks = new Set(before.meta.locks ?? []);
	if (!locks.size) return;
	if (!sameSet(locks, new Set(after.meta.locks ?? []))) throw new ToolError('LOCKED', 'Only the user can change locks.', 'Ask the user to do it in the Blockbench panel.');
	const parents = new Map<string, string | null>();
	for (const snapshot of [before, after]) {
		const uuid = new Map(snapshot.bones.map((bone) => [bone.ref, bone.uuid]));
		for (const item of [...snapshot.bones, ...snapshot.cubes, ...snapshot.others]) {
			if (!parents.has(item.uuid)) parents.set(item.uuid, item.parent ? (uuid.get(item.parent) ?? null) : null);
		}
	}
	const lockedBy = (uuid: string): string | null => {
		for (let at: string | null | undefined = uuid; at; at = parents.get(at)) if (locks.has(at)) return at;
		return null;
	};
	const hits = [...diff.added, ...diff.changed, ...diff.removed].filter((item) => lockedBy(item.uuid));
	if (hits.length) throw new ToolError('LOCKED', `The user locked ${hits.slice(0, 5).map((item) => item.ref).join(', ')}.`, 'Leave these parts as they are, or ask the user to unlock them in Blockbench.');
}

function checkConflicts(journal: Journal, state: ProjectState, caller: Caller, diff: Diff): void {
	if (!caller.seen) return;
	const missed = journal.since(state, caller.seen);
	if (!missed) throw new ToolError('CONFLICT', 'Your picture of this model is out of date.', 'Call bb_context, then plan the change again.');
	const foreign = missed.filter((entry) => !(entry.actor === 'ai' && entry.client === caller.client?.id));
	if (!foreign.length) return;
	const theirs = new Set(diffUuids(mergeDiffs(foreign.map((entry) => entry.diff))));
	const hits = [...diff.changed, ...diff.removed].filter((item) => theirs.has(item.uuid));
	// Working inside a bone that was deleted meanwhile shows up as an error in the edit itself.
	if (!hits.length) return;
	const who = foreign.some((entry) => entry.actor === 'user') ? 'The user' : 'Someone else';
	throw new ToolError('CONFLICT', `${who} changed ${hits.slice(0, 5).map((item) => item.ref).join(', ')} since you last looked. Nothing was changed by this call.`, 'Read the edits listed here, adapt your plan to them and call again.');
}
function sameSet(a: Set<string>, b: Set<string>): boolean {
	return a.size === b.size && [...a].every((v) => b.has(v));
}

/** Reduces the undo step to what really changed, so that 256 steps of a big model do not fill the memory. */
function trim(save: any, diff: Diff, before: Snapshot, after: Snapshot, aspects: any): object {
	const touched = new Set(diffUuids(diff));
	for (const uuid of Object.keys(save.elements)) if (!touched.has(uuid)) delete save.elements[uuid];
	save.groups = save.groups.filter((group: any) => touched.has(group.uuid));
	const post: any = {
		...aspects,
		elements: Outliner.elements.filter((element) => touched.has(element.uuid)),
		groups: Group.all.filter((group) => touched.has(group.uuid)),
		textures: Texture.all.filter((t) => aspects.textures.includes(t) || !before.textures.some((old) => old.uuid === t.uuid)),
		animations: BBAnimation.all.filter((a) => aspects.animations.includes(a) || !before.animations.some((old) => old.uuid === a.uuid)),
	};
	const tree = (snapshot: Snapshot) => [...snapshot.bones, ...snapshot.cubes, ...snapshot.others].map((n) => `${n.uuid}:${n.parent}:${n.index}`).join();
	if (tree(before) === tree(after)) {
		delete save.outliner;
		post.outliner = false;
	}
	if (sameOrder(before, after)) {
		delete save.texture_order;
		post.texture_order = false;
	}
	delete save.selected_texture;
	post.selected_texture = false;
	return post;
}
const sameOrder = (a: Snapshot, b: Snapshot) => a.textures.map((t) => t.uuid).join() === b.textures.map((t) => t.uuid).join();

function restore(save: any, before: Snapshot, pictures: { copies: { s: any; data: ImageData }[]; texture: BB.Texture }[]): void {
	// The reference must name everything that exists now, otherwise new nodes would stay.
	const now = new UndoSystem.save({
		elements: Outliner.elements.slice(),
		groups: Group.all.slice(),
		outliner: true,
		textures: Texture.all.slice(),
		animations: BBAnimation.all.slice(),
		uv_mode: true,
	});
	// Textures and animations that were not declared are not in the save. They must not look new.
	for (const texture of before.textures) if (!save.textures[texture.uuid]) delete now.textures[texture.uuid];
	for (const animation of before.animations) if (!save.animations[animation.uuid]) delete now.animations[animation.uuid];
	const strayKeys = new Map(before.animations.map((a) => [a.uuid, a]));
	save.load(now);
	for (const animation of BBAnimation.all) {
		const saved = save.animations[animation.uuid];
		if (!strayKeys.has(animation.uuid) || !saved) continue;
		// Blockbench keeps animators that the edit added.
		for (const id of Object.keys(animation.animators)) if (!saved.animators?.[id]) delete animation.animators[id];
	}
	for (const { texture, copies } of pictures) {
		for (const { s, data } of copies) {
			s.canvas.width = data.width;
			s.canvas.height = data.height;
			s.ctx.putImageData(data, 0, 0);
		}
		texture.width = texture.canvas.width;
		texture.height = texture.canvas.height;
		texture.keep_size = true;
		texture.updateChangesAfterEdit();
	}
	const project = Project as BB.Project;
	project.name = before.project.name;
	if (JSON.stringify(readMeta(project)) !== JSON.stringify(before.meta)) writeMeta(project, before.meta);
	Canvas.updateAll();
}

/** Brings the 3D view up to date, so that no feature can forget it. */
function refresh(diff: Diff): void {
	const touched = [...diff.added, ...diff.changed];
	const nodes = touched.filter((item) => item.kind === 'cube' || item.kind === 'other').map((item) => OutlinerNode.uuids[item.uuid]).filter(Boolean);
	const bones = touched.some((item) => item.kind === 'bone');
	const project = touched.some((item) => item.kind === 'project');
	const textures = [...touched, ...diff.removed].some((item) => item.kind === 'texture' && (!('fields' in item) || Object.keys((item as any).fields).some((key) => key !== 'pixels')));
	if (bones) Canvas.updateAllBones();
	if (bones || project) Canvas.updateAllPositions(true);
	if (nodes.length) Canvas.updateView({ elements: nodes });
	if (project) Canvas.updateAllUVs();
	if (textures) Canvas.updateAllFaces();
	if (diff.changed.some((item) => item.kind === 'animation') && Modes.animate) Animator.preview();
}

export function projectRef(): string {
	const project = Project as BB.Project;
	return makeRef(project.name, project.uuid);
}
