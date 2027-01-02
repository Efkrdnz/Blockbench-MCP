import { modelBounds, type Bone, type Cube, type OtherNode, type Snapshot } from '@bbmcp/contract';
import { detailOf } from '@bbmcp/quality';
import { clip, count, num, some, turned, vec } from './text.ts';
import type { View } from './view.ts';

/** Lines before the tree in the details of a bone. */
export const BONE_HEAD = 2;

export type Node = Bone | Cube | OtherNode;

/** Children in outliner order. */
export class Tree {
	readonly #children = new Map<string | null, Node[]>();
	constructor(snapshot: Snapshot) {
		const refs = new Set(snapshot.bones.map((bone) => bone.ref));
		for (const node of [...snapshot.bones, ...snapshot.cubes, ...snapshot.others]) {
			const parent = node.parent && refs.has(node.parent) ? node.parent : null;
			this.#children.set(parent, [...(this.#children.get(parent) ?? []), node]);
		}
		for (const list of this.#children.values()) list.sort((a, b) => a.index - b.index);
	}
	/** All nodes below, parents before children, with their depth. This order is what `skip` counts in. */
	flat(parent: string | null, level = 0): { node: Node; level: number }[] {
		return this.of(parent).flatMap((node) => [{ node, level }, ...(node.kind === 'bone' ? this.flat(node.ref, level + 1) : [])]);
	}
	of(parent: string | null): Node[] {
		return this.#children.get(parent) ?? [];
	}
	below(parent: string | null): Node[] {
		return this.flat(parent).map(({ node }) => node);
	}
}

export interface Marks {
	locks: ReadonlySet<string>;
	edited: Readonly<Record<string, number>>;
}
export function marksOf(snapshot: Snapshot, view: View): Marks {
	return { locks: new Set(snapshot.meta.locks ?? []), edited: view.edited };
}

/** What is unusual about an item. Nothing is said about the normal case. */
export function flags(item: { uuid: string; visible?: boolean; export?: boolean }, { locks, edited }: Marks): string {
	const out: string[] = [];
	if (locks.has(item.uuid)) out.push('LOCKED');
	if (item.visible === false) out.push('hidden');
	if (item.export === false) out.push('not exported');
	if (edited[item.uuid] !== undefined) out.push(`user edit, rev ${edited[item.uuid]}`);
	return out.length ? ` [${out.join('; ')}]` : '';
}

export function nodeLine(node: Node, marks: Marks): string {
	const tail = flags(node, marks);
	if (node.kind === 'bone') return `${node.ref} pivot ${vec(node.pivot)}${turned(node.rotation) ? ` rot ${vec(node.rotation)}` : ''}${tail}`;
	if (node.kind === 'other') return `${node.ref} (${node.type})${node.position ? ` at ${vec(node.position)}` : ''}${tail}`;
	const size = node.to.map((v, i) => num(v - node.from[i])).join('x');
	const turn = turned(node.rotation) ? ` rot ${vec(node.rotation)} around ${vec(node.origin)}` : '';
	return `${node.ref} ${size} at ${vec(node.from)}${turn}${node.inflate ? ` inflate ${num(node.inflate)}` : ''}${node.mirrorUv && node.boxUv ? ' mirrored UV' : ''}${tail}`;
}

/** Numbers of the whole model and what the user is doing. Does not grow with the model. */
export function headLines(snapshot: Snapshot, view: View, active: boolean): string[] {
	const { project, meta, bones, cubes, others, textures, animations } = snapshot;
	const parts = [count(bones.length, 'bone'), count(cubes.length, 'cube')];
	if (others.length) parts.push(count(others.length, 'other part'));
	const lines = [`${meta.target ?? project.format} · ${project.boxUv ? 'box UV' : 'per-face UV'} · UV space ${project.uvWidth}x${project.uvHeight} · ${parts.join(', ')}${meta.stage ? ` · stage ${meta.stage}` : ''}${meta.brief?.detail ? ` · detail ${detailOf(meta.brief)}` : ''}`];
	const box = modelBounds(snapshot);
	if (box) {
		const size = box.max.map((v, i) => num(v - box.min[i]));
		lines.push(`Size ${size.join('x')} px (x ${num(box.min[0])}..${num(box.max[0])}, y ${num(box.min[1])}..${num(box.max[1])}, z ${num(box.min[2])}..${num(box.max[2])}), bone rotations included`);
	}
	const { weapon } = (meta.ext ?? {}) as { weapon?: { name: string } };
	if (weapon) lines.push(`Made with bb_weapon from a file: change it there, name ${weapon.name}, file weapon.py. Changes made here with other tools are lost when it is built again.`);
	if (meta.brief?.idea) lines.push(`Idea: ${clip(meta.brief.idea.replace(/\s+/g, ' '), 200)}`);

	if (view.paused) lines.push('The user PAUSED you: read, but do not change anything until they resume.');
	const doing: string[] = [];
	if (view.selected.length) doing.push(`selected ${some(view.selected, 8)}${view.faces ? ` (faces ${view.faces.join(', ')})` : ''}`);
	if (view.texture) doing.push(`painting on ${view.texture}`);
	if (view.animation) doing.push(`animation ${view.animation} at tick ${num(view.tick ?? 0)}`);
	if (view.keys) doing.push(`keyframes ${some(view.keys, 6)}`);
	// "This one" in the user's words is what they have selected.
	const mode = `${view.mode} mode${doing.length ? `: ${doing.join('; ')}` : ''}`;
	if (!active) lines.push(`The user is on another tab. They left this one in ${mode}`);
	else if (doing.length || view.mode !== 'edit') lines.push(`The user is in ${mode}`);
	if (meta.locks?.length) {
		const named = [...bones, ...cubes, ...others, ...textures, ...animations].filter((item) => meta.locks!.includes(item.uuid)).map((item) => item.ref);
		if (named.length) lines.push(`Locked by the user, everything inside included: ${some(named, 12)}`);
	}
	return lines;
}

export function pictureLines(snapshot: Snapshot, marks: Marks): string[] {
	return snapshot.textures.map((texture) => {
		const users = snapshot.cubes.filter((cube) => Object.values(cube.faces).some((face) => face.texture === texture.ref)).length;
		const layers = texture.layers?.length ? `, layers ${some(texture.layers.map((layer) => layer.name), 6)}` : '';
		const space = texture.uvWidth !== texture.width || texture.uvHeight !== texture.height ? ` on UV ${texture.uvWidth}x${texture.uvHeight}` : '';
		return `texture ${texture.ref} ${texture.width}x${texture.height}${space}${texture.renderMode !== 'default' ? ` ${texture.renderMode}` : ''}${layers}${users ? `, on ${count(users, 'cube')}` : ', not used'}${flags(texture, marks)}`;
	});
}

export function clipLines(snapshot: Snapshot, marks: Marks): string[] {
	return snapshot.animations.map((animation) => {
		const bones = new Set(animation.tracks.map((track) => track.bone)).size;
		const keys = animation.tracks.reduce((sum, track) => sum + track.keys.length, 0);
		return `animation ${animation.ref} ${num(animation.length)} ticks, ${animation.loop}, ${count(bones, 'bone')}, ${count(keys, 'key')}${animation.effects ? `, ${count(animation.effects.length, 'effect')}` : ''}${flags(animation, marks)}`;
	});
}

/** The whole tree, one line per part. */
export function fullTree(snapshot: Snapshot, marks: Marks): string[] {
	return new Tree(snapshot).flat(null).map(({ node, level }) => `${'  '.repeat(level)}${nodeLine(node, marks)}`);
}

/** Lines that hold up to `max` of a long list of textures or animations. */
export function capped(lines: string[], max: number, word: string): string[] {
	return lines.length <= max ? lines : [...lines.slice(0, max), `… ${lines.length - max} more ${word}`];
}

/**
 * The tree within a budget. Small models are shown whole. In big ones bones are opened from the top down, first those
 * the user has selected or edited, and what stays closed says what is in it.
 */
export function treeLines(snapshot: Snapshot, marks: Marks, view: View, budget: number): string[] {
	const tree = new Tree(snapshot);
	const flat = tree.flat(null);
	const depth = new Map(flat.map(({ node, level }) => [node.ref, level]));
	const line = (node: Node) => `${'  '.repeat(depth.get(node.ref)!)}${nodeLine(node, marks)}`;

	// Bones that lead to something the user cares about come first.
	const wanted = new Set<string>();
	const parents = new Map([...snapshot.bones, ...snapshot.cubes, ...snapshot.others].map((node) => [node.ref, node.parent]));
	for (const node of [...snapshot.bones, ...snapshot.cubes, ...snapshot.others]) {
		if (!view.selected.includes(node.ref) && marks.edited[node.uuid] === undefined) continue;
		for (let at: string | null | undefined = node.parent; at && !wanted.has(at); at = parents.get(at)) wanted.add(at);
	}

	const shown = new Map<string | null, number>();
	/** A closed bone also says what is in it: " … 3 bones, 12 cubes inside". Refunded when it is opened. */
	const CLOSED = 36;
	const price = (node: Node) => line(node).length + 1 + (node.kind === 'bone' && tree.of(node.ref).length ? CLOSED : 0);
	const cost = (nodes: Node[]) => nodes.reduce((sum, node) => sum + price(node), 0);
	/** Room for a note such as "… 12 bones, 34 cubes more here: …". */
	const NOTE = 110;
	let left = budget;
	const queue: (string | null)[] = [null];
	while (queue.length) {
		const next = Math.max(0, queue.findIndex((ref) => ref !== null && wanted.has(ref)));
		const [parent] = queue.splice(next, 1);
		const children = tree.of(parent);
		if (!children.length) continue;
		let fits = children.length;
		const refund = parent === null ? 0 : CLOSED;
		if (cost(children) > left + refund) {
			// The list itself is too long. The top level and bones the user cares about are shown in part, others stay closed.
			fits = 0;
			if (parent === null || wanted.has(parent)) {
				for (let used = NOTE; fits < children.length; fits++) {
					used += price(children[fits]);
					if (used > left + refund) break;
				}
			}
		}
		if (!fits) continue;
		shown.set(parent, fits);
		left += refund - cost(children.slice(0, fits)) - (fits < children.length ? NOTE : 0);
		for (const child of children.slice(0, fits)) if (child.kind === 'bone' && tree.of(child.ref).length) queue.push(child.ref);
	}

	const out: string[] = [];
	const print = (parent: string | null) => {
		const children = tree.of(parent);
		const fits = shown.get(parent) ?? 0;
		for (const node of children.slice(0, fits)) {
			const inside = node.kind === 'bone' && !shown.has(node.ref) ? tree.below(node.ref) : [];
			out.push(`${line(node)}${inside.length ? ` … ${contents(inside)} inside` : ''}`);
			if (shown.has(node.ref)) print(node.ref);
		}
		if (fits < children.length) {
			const list = parent ? tree.below(parent) : flat.map(({ node }) => node);
			const skip = list.indexOf(children[fits]) + (parent ? BONE_HEAD : 0);
			const level = parent ? depth.get(parent)! + 1 : 0;
			const hidden = children.slice(fits).flatMap((node) => [node, ...tree.below(node.ref)]);
			out.push(`${'  '.repeat(level)}… ${contents(hidden)} more here: ${parent ? `parts: ["${parent}"], ` : ''}skip: ${skip}`);
		}
	};
	print(null);
	return out;
}

export function contents(nodes: readonly Node[]): string {
	const of = (kind: Node['kind']) => nodes.filter((node) => node.kind === kind).length;
	return ([['bone', 'bone'], ['cube', 'cube'], ['other', 'other part']] as const).filter(([kind]) => of(kind)).map(([kind, word]) => count(of(kind), word)).join(', ');
}
