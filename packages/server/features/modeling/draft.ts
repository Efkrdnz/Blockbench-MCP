import { randomUUID } from 'node:crypto';
import { FACES, makeRef, parseRef, resolveRef, ToolError, type CubeFaceData, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { BoneFields, Change, Creation, CubeFields, FaceFields, Update } from '../../../plugin/features/modeling/wire.ts';
import { add, editorBox, keepWhole, map3, mirrorPlane, same, tidy } from './space.ts';
import type { Part } from './joints.ts';

interface Common {
	uuid: string;
	name: string;
	parent: string | null;
	/** Made in this call. */
	fresh?: boolean;
	/** Copy of this node. */
	like?: string;
}
export interface DraftBone extends Common, Omit<BoneFields, 'name'> {
	kind: 'bone';
}
export interface DraftCube extends Common, Omit<CubeFields, 'name' | 'faces'> {
	kind: 'cube';
	faces: Record<FaceName, FaceFields>;
}
export interface DraftOther extends Common {
	kind: 'other';
	type: string;
	position?: Vec3;
	by: Vec3;
}
export type DraftNode = DraftBone | DraftCube | DraftOther;

const BONE_FIELDS = ['name', 'pivot', 'rotation', 'visible', 'export'] as const;
const CUBE_FIELDS = ['name', 'from', 'to', 'origin', 'rotation', 'inflate', 'boxUv', 'uvOffset', 'mirrorUv', 'shade', 'visible', 'export'] as const;

/**
 * The model as it should be after the call. Tools change it freely; `change()` works out the difference to the model
 * as it is. Nothing reaches Blockbench before the whole plan is valid.
 */
export class Draft {
	readonly snapshot: Snapshot;
	readonly plane: number;
	readonly nodes = new Map<string, DraftNode>();
	readonly #children = new Map<string | null, string[]>();
	readonly #before: Map<string, DraftNode>;
	readonly #orderBefore: Map<string | null, string[]>;

	constructor(snapshot: Snapshot) {
		this.snapshot = snapshot;
		this.plane = mirrorPlane(snapshot);
		const id = new Map([...snapshot.bones, ...snapshot.cubes, ...snapshot.others].map((n) => [n.ref, n.uuid]));
		const textures = new Map(snapshot.textures.map((t) => [t.ref, t.uuid]));
		const face = (data: CubeFaceData): FaceFields => ({
			uv: [...data.uv],
			texture: !data.enabled ? null : data.texture ? textures.get(data.texture)! : false,
			rotation: data.rotation,
			cullface: data.cullface ?? '',
			tint: data.tint ?? -1,
		});
		const all: DraftNode[] = [];
		for (const b of snapshot.bones) all.push({ kind: 'bone', uuid: b.uuid, name: b.name, parent: null, pivot: [...b.pivot], rotation: [...b.rotation], visible: b.visible, export: b.export });
		for (const c of snapshot.cubes) {
			const { kind, uuid, name, from, to, origin, rotation, inflate, boxUv, uvOffset, mirrorUv, shade, visible } = c;
			all.push({
				kind, uuid, name, parent: null, from: [...from], to: [...to], origin: [...origin], rotation: [...rotation], inflate, boxUv, uvOffset: [...uvOffset], mirrorUv, shade, visible,
				export: c.export,
				faces: Object.fromEntries(FACES.map((f) => [f, face(c.faces[f])])) as Record<FaceName, FaceFields>,
			});
		}
		for (const o of snapshot.others) all.push({ kind: 'other', uuid: o.uuid, name: o.name, type: o.type, parent: null, position: o.position, by: [0, 0, 0] });
		for (const node of all) this.nodes.set(node.uuid, node);
		const siblings = [...snapshot.bones, ...snapshot.cubes, ...snapshot.others].sort((a, b) => a.index - b.index);
		for (const { uuid, parent } of siblings) {
			const up = parent ? id.get(parent)! : null;
			this.nodes.get(uuid)!.parent = up;
			this.#list(up).push(uuid);
		}
		this.#before = structuredClone(this.nodes);
		this.#orderBefore = structuredClone(this.#children);
	}

	#list(parent: string | null): string[] {
		let list = this.#children.get(parent);
		if (!list) this.#children.set(parent, (list = []));
		return list;
	}

	// ---- finding

	ref = (node: { name: string; uuid: string }) => makeRef(node.name, node.uuid);
	get bones(): DraftBone[] {
		return [...this.nodes.values()].filter((n) => n.kind === 'bone');
	}
	get cubes(): DraftCube[] {
		return [...this.nodes.values()].filter((n) => n.kind === 'cube');
	}
	bone(ref: string): DraftBone {
		return resolveRef(this.bones, ref, 'bone');
	}
	cube(ref: string): DraftCube {
		return resolveRef(this.cubes, ref, 'cube');
	}
	/** A bone or a cube. A leg and its only cube often share a name: then `kind` decides, or the answer says which handle is which. */
	part(ref: string, kind?: 'bone' | 'cube'): DraftBone | DraftCube {
		const [bone, cube] = [this.bones, this.cubes].map((all) => all.filter((node) => node.name === ref));
		if (bone.length === 1 && cube.length === 1) {
			if (kind) return kind === 'bone' ? bone[0] : cube[0];
			throw new ToolError('AMBIGUOUS', `"${ref}" is a bone and a cube.`, `Use ${this.ref(bone[0])} for the bone with everything inside, or ${this.ref(cube[0])} for the cube.`);
		}
		const node = resolveRef([...this.nodes.values()], ref, 'part');
		if (node.kind === 'other') throw new ToolError('BAD_INPUT', `${this.ref(node)} is a ${node.type}. This tool works on bones and cubes.`);
		return node;
	}
	/** One part, or all whose name fits a pattern such as mane_*. */
	parts(ref: string, kind?: 'bone' | 'cube'): (DraftBone | DraftCube)[] {
		if (!ref.includes('*')) return [this.part(ref, kind)];
		const pattern = new RegExp(`^${ref.split('*').map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
		const hits = [...this.nodes.values()].filter((node): node is DraftBone | DraftCube => node.kind !== 'other' && pattern.test(node.name));
		if (!hits.length) throw new ToolError('NOT_FOUND', `No part matches "${ref}".`, 'Call bb_context for the current handles.');
		return hits;
	}
	/** Is this name still free among nodes of the kind? */
	taken(kind: 'bone' | 'cube', name: string): DraftNode | undefined {
		return [...this.nodes.values()].find((n) => n.kind === kind && n.name === name);
	}
	parentOf(node: DraftNode): DraftBone | null {
		return node.parent ? (this.nodes.get(node.parent) as DraftBone) : null;
	}
	childrenOf(uuid: string | null): DraftNode[] {
		return this.#list(uuid).map((id) => this.nodes.get(id)!);
	}
	/** The node and everything inside, parents first. */
	subtree(node: DraftNode): DraftNode[] {
		return [node, ...(node.kind === 'bone' ? this.childrenOf(node.uuid).flatMap((child) => this.subtree(child)) : [])];
	}
	inside(node: DraftNode, ancestor: string): boolean {
		for (let at: DraftNode | null = node; at; at = this.parentOf(at)) if (at.uuid === ancestor) return true;
		return false;
	}

	/** The cubes that make up a bone: its own, or those of the bones inside when it has none. */
	solids(bone: DraftBone): DraftCube[] {
		const children = this.childrenOf(bone.uuid);
		const own = children.filter((n) => n.kind === 'cube');
		return own.length ? own : children.filter((n) => n.kind === 'bone').flatMap((child) => this.solids(child));
	}
	/** Do both sit under bones that are not turned against each other? Only then their numbers say whether they touch. */
	comparable(cube: DraftCube, bone: DraftBone): boolean {
		const above = (node: DraftNode) => {
			const out: DraftBone[] = [];
			for (let up = this.parentOf(node); up; up = this.parentOf(up)) out.push(up);
			return out;
		};
		const [p, q] = [above(cube), above(bone)];
		return [...p.filter((b) => !q.includes(b)), ...q.filter((b) => !p.includes(b))].every(({ rotation }) => rotation.every((v) => v === 0));
	}
	asPart = (cube: DraftCube): Part => ({ name: cube.name, box: editorBox(cube, this.snapshot.project.eulerOrder) });

	// ---- changing

	insert<T extends DraftNode>(node: T, index?: number): T {
		this.nodes.set(node.uuid, node);
		const list = this.#list(node.parent);
		if (index === undefined) list.push(node.uuid);
		else list.splice(index, 0, node.uuid);
		return node;
	}
	newBone(data: Partial<DraftBone> & { name: string }): DraftBone {
		return { kind: 'bone', uuid: randomUUID(), parent: null, pivot: [0, 0, 0], rotation: [0, 0, 0], visible: true, export: true, ...data, fresh: true };
	}
	newCube(data: Partial<DraftCube> & { name: string; from: Vec3; to: Vec3 }): DraftCube {
		const blank = (): FaceFields => ({ uv: [0, 0, 0, 0], rotation: 0, cullface: '', tint: -1 });
		return {
			kind: 'cube', uuid: randomUUID(), parent: null, origin: tidy(map3((i) => (data.from[i] + data.to[i]) / 2)), rotation: [0, 0, 0], inflate: 0, boxUv: this.snapshot.project.boxUv, uvOffset: [0, 0],
			mirrorUv: false, shade: true, visible: true, export: true, faces: Object.fromEntries(FACES.map((f) => [f, blank()])) as Record<FaceName, FaceFields>, ...data, fresh: true,
		};
	}
	place(node: DraftNode, parent: string | null, index?: number): void {
		if (parent && node.kind === 'bone' && this.inside(this.nodes.get(parent)!, node.uuid)) {
			throw new ToolError('BAD_INPUT', `${this.ref(node)} cannot go inside itself.`);
		}
		const old = this.#list(node.parent);
		old.splice(old.indexOf(node.uuid), 1);
		node.parent = parent;
		const list = this.#list(parent);
		list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, node.uuid);
	}
	remove(node: DraftNode): void {
		for (const item of this.subtree(node).reverse()) {
			const list = this.#list(item.parent);
			list.splice(list.indexOf(item.uuid), 1);
			this.#children.delete(item.uuid);
			this.nodes.delete(item.uuid);
		}
	}
	/** Moves a part with everything in it. */
	shift(node: DraftNode, by: Vec3): void {
		for (const item of this.subtree(node)) {
			if (item.kind === 'bone') item.pivot = tidy(add(item.pivot, by));
			else if (item.kind === 'cube') for (const key of ['from', 'to', 'origin'] as const) item[key] = tidy(add(item[key], by));
			else item.by = add(item.by, by);
		}
	}

	// ---- result

	/** Cubes that are new or have another shape than before. */
	touchedCubes(): DraftCube[] {
		return this.cubes.filter((cube) => {
			const old = this.#before.get(cube.uuid) as DraftCube | undefined;
			return !old || !same(old.from, cube.from) || !same(old.to, cube.to) || !same(old.rotation, cube.rotation);
		});
	}
	original(uuid: string): DraftNode | undefined {
		return this.#before.get(uuid);
	}

	change(label: string): Change {
		const { epoch, rev } = this.snapshot;
		const change: Change = { label, basis: { epoch, rev }, create: [], update: [], shift: [], remove: [], order: [] };
		const fresh = new Set<string>();
		for (const cube of this.touchedCubes()) if (cube.boxUv) keepWhole(cube);
		const visit = (parent: string | null) => {
			for (const node of this.childrenOf(parent)) {
				const old = this.#before.get(node.uuid);
				if (!old) fresh.add(node.uuid);
				else if (node.kind === 'other') {
					if (node.by.some((v) => v !== 0)) change.shift.push({ uuid: node.uuid, by: node.by });
				} else {
					const update = difference(old, node);
					if (update) change.update.push(update);
				}
				if (node.kind === 'bone') visit(node.uuid);
			}
			const before = this.#orderBefore.get(parent) ?? [], now = this.#list(parent);
			if (before.length !== now.length || before.some((uuid, i) => uuid !== now[i])) change.order.push({ parent, children: [...now] });
		};
		visit(null);
		// Bones top down, then cubes in the order they were asked for.
		const made = [...fresh].map((uuid) => this.nodes.get(uuid)!);
		change.create.push(...made.filter((n) => n.kind === 'bone').map((n) => this.#creation(n)));
		for (const node of this.nodes.values()) if (node.kind === 'cube' && fresh.has(node.uuid)) change.create.push(this.#creation(node));
		for (const [uuid, old] of this.#before) {
			// Whatever sat inside a removed bone goes with it.
			if (!this.nodes.has(uuid) && (old.parent === null || this.nodes.has(old.parent))) change.remove.push(uuid);
		}
		return change;
	}
	#creation(node: DraftNode): Creation {
		const base = { uuid: node.uuid, parent: node.parent, ...(node.like ? { like: node.like } : {}) };
		if (node.kind === 'bone') return { ...base, kind: 'bone', fields: pick(node, BONE_FIELDS) };
		if (node.kind === 'cube') return { ...base, kind: 'cube', fields: { ...pick(node, CUBE_FIELDS), faces: faceFields(node) } };
		throw new ToolError('INTERNAL', `Cannot create a ${node.type}.`);
	}
}

/** Box UV cubes get their rectangles from offset and size; only what else a face knows is sent. */
function faceFields(cube: DraftCube): CubeFields['faces'] {
	return Object.fromEntries(FACES.map((f) => {
		const { uv, rotation, ...rest } = cube.faces[f];
		return [f, cube.boxUv ? rest : { uv, rotation, ...rest }];
	}));
}
function pick<T, K extends keyof T>(from: T, keys: readonly K[]): Pick<T, K> {
	return Object.fromEntries(keys.map((key) => [key, from[key]])) as Pick<T, K>;
}
function equal(a: unknown, b: unknown): boolean {
	return Array.isArray(a) && Array.isArray(b) ? same(a, b, 6e-5) : a === b;
}
function difference(old: DraftNode, now: DraftBone | DraftCube): Update | null {
	const keys = now.kind === 'bone' ? BONE_FIELDS : CUBE_FIELDS;
	const fields: Record<string, unknown> = {};
	for (const key of keys) if (!equal((old as never)[key], (now as never)[key])) fields[key] = (now as never)[key];
	if (now.kind === 'cube') {
		const before = faceFields(old as DraftCube), after = faceFields(now);
		const faces: Record<string, object> = {};
		for (const f of FACES) {
			const changed = Object.entries(after[f]!).filter(([key, value]) => value !== undefined && !equal((before[f] as Record<string, unknown>)[key], value));
			if (changed.length) faces[f] = Object.fromEntries(changed);
		}
		if (Object.keys(faces).length) fields.faces = faces;
	}
	return Object.keys(fields).length ? ({ uuid: now.uuid, kind: now.kind, fields } as Update) : null;
}

export { parseRef };
