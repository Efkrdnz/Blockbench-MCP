import { ToolError, type Snapshot } from '@bbmcp/contract';
import type { Core, ProjectState } from '../../core/api.ts';
import { meshesOf, type MeshData } from './meshes.ts';

interface Kept {
	snapshot: Snapshot;
	meshes: MeshData[];
	bytes: number;
}

const MAX_REVISIONS = 300;
const MAX_BYTES = 96 * 1024 * 1024;

/**
 * Old revisions of each project, so that "before" can be drawn after the fact, from any angle. The journal makes a new
 * snapshot for every change and never touches the old one again: keeping it costs a pointer plus the pixels that changed.
 */
export class History {
	#kept = new WeakMap<BB.Project, Map<number, Kept>>();

	/** Notes the state the journal currently holds. Call it whenever a new one may have appeared. */
	remember(state: ProjectState | null): void {
		if (!state?.shadow) return;
		let revisions = this.#kept.get(state.project);
		if (!revisions) this.#kept.set(state.project, (revisions = new Map()));
		const { shadow } = state;
		const known = revisions.get(state.rev);
		if (known?.snapshot.pixels && sameTextures(known.snapshot, shadow) && known.snapshot.cubes === shadow.cubes) return;

		let bytes = 0;
		const last = revisions.get(state.rev) ?? revisions.get(state.rev - 1);
		const pixels: NonNullable<Snapshot['pixels']> = {};
		for (const texture of shadow.textures) {
			const old = last?.snapshot.textures.find((t) => t.uuid === texture.uuid && t.hash === texture.hash && t.width === texture.width && t.height === texture.height);
			const same = old && last!.snapshot.pixels![old.ref];
			pixels[texture.ref] = same ?? shadow.pixels![texture.ref];
			if (!same) bytes += pixels[texture.ref].byteLength;
		}
		const others = shadow.others.map((node) => node.ref + node.hash).join();
		const meshes = !others ? [] : last && last.snapshot.others.map((node) => node.ref + node.hash).join() === others ? last.meshes : state.project === Project ? meshesOf() : [];
		revisions.set(state.rev, { snapshot: { ...shadow, pixels }, meshes, bytes });

		let total = 0;
		for (const kept of revisions.values()) total += kept.bytes;
		for (const [rev, kept] of revisions) {
			if (revisions.size <= 2 || (revisions.size <= MAX_REVISIONS && total <= MAX_BYTES)) break;
			revisions.delete(rev);
			total -= kept.bytes;
		}
	}

	recall(state: ProjectState, rev: number): Kept {
		const revisions = this.#kept.get(state.project);
		const kept = revisions?.get(rev);
		if (kept) return kept;
		const known = [...(revisions?.keys() ?? [])].sort((a, b) => a - b);
		throw new ToolError('NOT_FOUND', `Revision ${rev} is not kept.`, known.length ? `Kept: ${ranges(known)}.` : 'Nothing is kept yet.');
	}
	revisions(state: ProjectState): number[] {
		return [...(this.#kept.get(state.project)?.keys() ?? [])].sort((a, b) => a - b);
	}
}

function sameTextures(a: Snapshot, b: Snapshot): boolean {
	return a.textures.length === b.textures.length && a.textures.every((t, i) => t.uuid === b.textures[i].uuid && t.hash === b.textures[i].hash);
}
export function ranges(numbers: number[]): string {
	const out: [number, number][] = [];
	for (const n of numbers) {
		const last = out.at(-1);
		if (last && last[1] === n - 1) last[1] = n;
		else out.push([n, n]);
	}
	return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
}

/** Keeps the history filled. */
export function follow(core: Core, history: History): () => void {
	const now = () => history.remember(core.journal.current());
	const events = ['init_edit', 'select_project', 'finished_edit', 'undo', 'redo'];
	for (const event of events) Blockbench.on(event, now);
	const stop = [core.on('entry', (_entry, state) => history.remember(state)), core.on('call', now)];
	now();
	return () => {
		for (const event of events) Blockbench.removeListener(event, now);
		for (const off of stop) off();
	};
}
