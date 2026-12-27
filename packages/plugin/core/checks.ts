import { ToolError, type Diff, type Snapshot } from '@bbmcp/contract';

/** Textures and animations are saved for undo only when named, so touching another one must fail loudly. */
export function checkDeclared(diff: Diff, before: Snapshot, named: readonly string[]): void {
	const declared = new Set(named);
	const known = new Set([...before.textures, ...before.animations].map((item) => item.uuid));
	const stray = [...diff.changed, ...diff.removed].filter((item) => (item.kind === 'texture' || item.kind === 'animation') && known.has(item.uuid) && !declared.has(item.uuid));
	// Deleting or renaming a bone changes the tracks that belong to it; the caller must name those animations too.
	if (stray.length) throw new ToolError('INTERNAL', `The edit touched ${stray.map((item) => item.ref).join(', ')} without declaring it, so undo would not restore it.`);
}

/** Nothing inside a locked bone may change, be added or leave. */
export function checkLocks(diff: Diff, before: Snapshot, after: Snapshot): void {
	const locks = new Set(before.meta.locks ?? []);
	if (!locks.size) return;
	if (!sameSet(locks, new Set(after.meta.locks ?? []))) throw new ToolError('LOCKED', 'Only the user can change locks.', 'Ask the user to do it in the Blockbench panel.');
	// Moving something into or out of a locked bone counts too, so both trees are searched.
	const trees = [before, after].map((snapshot) => {
		const uuids = new Map(snapshot.bones.map((bone) => [bone.ref, bone.uuid]));
		return new Map([...snapshot.bones, ...snapshot.cubes, ...snapshot.others].map((item) => [item.uuid, item.parent ? uuids.get(item.parent) : undefined]));
	});
	const locked = (uuid: string) =>
		trees.some((parents) => {
			for (let at: string | undefined = uuid; at; at = parents.get(at)) if (locks.has(at)) return true;
			return false;
		});
	const hits = [...diff.added, ...diff.changed, ...diff.removed].filter((item) => locked(item.uuid));
	if (hits.length) throw new ToolError('LOCKED', `The user locked ${hits.slice(0, 5).map((item) => item.ref).join(', ')}.`, 'Leave these parts as they are, or ask the user to unlock them in Blockbench.');
}


function sameSet(a: Set<string>, b: Set<string>): boolean {
	return a.size === b.size && [...a].every((v) => b.has(v));
}
