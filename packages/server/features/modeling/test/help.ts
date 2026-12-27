import { boxUvFaces, FACES, makeRef, type Bone, type Cube, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { model } from '../../../../contract/fixtures/build.ts';
import type { Change } from '../../../../plugin/features/modeling/wire.ts';
import { planBuild } from '../build.ts';
import { planEdit } from '../edit.ts';
import { buildInput, editInput } from '../schema.ts';
import { z } from '../../../core/api.ts';

export const mob = (parts: Partial<Snapshot> = {}) => {
	const m = model(parts);
	m.project = { ...m.project, format: 'geckolib_model', boxUv: true, singleTexture: true, optionalBoxUv: false };
	m.meta = { target: 'geckolib4.entity', ...m.meta };
	return m;
};
export const block = (parts: Partial<Snapshot> = {}) => {
	const m = model(parts);
	m.project = { ...m.project, format: 'java_block', boneRig: false, animated: false, javaBlockVersion: '1.9.0' };
	m.meta = { target: 'java_block.1_20_1', ...m.meta };
	return m;
};

/** Does to a snapshot what the plugin does to Blockbench. Enough for bones and cubes. */
export function applied(snapshot: Snapshot, change: Change): Snapshot {
	const out = structuredClone(snapshot);
	type Item = Bone | Cube;
	const items = new Map<string, Item>([...out.bones, ...out.cubes].map((n) => [n.uuid, n]));
	const parent = new Map<string, string | null>([...items.values()].map((n) => [n.uuid, n.parent ? [...items.values()].find((p) => p.ref === n.parent)!.uuid : null]));
	const order = new Map<string | null, string[]>();
	for (const n of [...items.values()].sort((a, b) => a.index - b.index)) order.set(parent.get(n.uuid)!, [...(order.get(parent.get(n.uuid)!) ?? []), n.uuid]);
	const texture = (uuid: string | null | false | undefined) => (uuid ? out.textures.find((t) => t.uuid === uuid)!.ref : null);
	const setFaces = (cube: Cube, faces: object) => {
		for (const [f, data] of Object.entries(faces)) {
			const face = cube.faces[f as 'up'];
			if (data.uv) face.uv = data.uv;
			if (data.rotation !== undefined) face.rotation = data.rotation;
			if (data.texture !== undefined) [face.texture, face.enabled] = [texture(data.texture), data.texture !== null];
			if (data.cullface) face.cullface = data.cullface;
			if (data.tint >= 0) face.tint = data.tint;
		}
	};
	for (const c of change.create) {
		const base = { uuid: c.uuid, ref: '', parent: null, index: 0 };
		if (c.kind === 'bone') items.set(c.uuid, { kind: 'bone', ...base, ...structuredClone(c.fields) });
		else {
			const { faces, ...fields } = structuredClone(c.fields);
			const first = out.project.singleTexture ? (out.textures[0]?.ref ?? null) : null;
			const cube: Cube = { kind: 'cube', ...base, ...fields, faces: Object.fromEntries(FACES.map((f) => [f, { uv: [0, 0, 0, 0], texture: first, rotation: 0, enabled: true }])) as Cube['faces'] };
			setFaces(cube, faces);
			items.set(c.uuid, cube);
		}
		parent.set(c.uuid, c.parent);
	}
	for (const u of change.update) {
		const { faces, ...fields } = structuredClone(u.fields) as { faces?: object };
		Object.assign(items.get(u.uuid)!, fields);
		if (faces) setFaces(items.get(u.uuid) as Cube, faces);
	}
	for (const { parent: to, children } of change.order) {
		order.set(to, children);
		for (const uuid of children) parent.set(uuid, to);
	}
	const drop = (uuid: string) => {
		for (const [child, up] of [...parent]) if (up === uuid) drop(child);
		items.delete(uuid);
		parent.delete(uuid);
	};
	change.remove.forEach(drop);
	for (const n of items.values()) n.ref = makeRef(n.name, n.uuid);
	for (const n of items.values()) {
		const up = parent.get(n.uuid)!;
		n.parent = up ? items.get(up)!.ref : null;
		n.index = order.get(up)!.filter((id) => items.has(id)).indexOf(n.uuid);
		if (n.kind === 'cube' && n.boxUv) {
			const uv = boxUvFaces(n.to.map((v, i) => v - n.from[i]) as Vec3, n.uvOffset, n.mirrorUv);
			for (const f of FACES) n.faces[f].uv = uv[f];
		}
	}
	out.bones = [...items.values()].filter((n) => n.kind === 'bone');
	out.cubes = [...items.values()].filter((n) => n.kind === 'cube');
	out.rev++;
	return out;
}

export function build(snapshot: Snapshot, input: z.input<z.ZodObject<typeof buildInput>>) {
	const plan = planBuild(snapshot, z.strictObject(buildInput).parse(input));
	return { ...plan, text: plan.lines.join('\n'), after: applied(snapshot, plan.change) };
}
export function edit(snapshot: Snapshot, input: z.input<z.ZodObject<typeof editInput>>) {
	const plan = planEdit(snapshot, z.strictObject(editInput).parse(input));
	return { ...plan, text: plan.lines.join('\n'), after: applied(snapshot, plan.change) };
}
export const get = <T extends 'bones' | 'cubes'>(s: Snapshot, kind: T, name: string): Snapshot[T][number] => {
	const hit = s[kind].find((n) => n.name === name);
	if (!hit) throw new Error(`no ${name} in ${s[kind].map((n) => n.name)}`);
	return hit;
};

/** Without identities, in outliner order: two models are the same when these are. */
export function shape(snapshot: Snapshot, options: { textures?: boolean } = {}) {
	const names = new Map([...snapshot.bones, ...snapshot.cubes].map((n) => [n.ref, n.name]));
	const strip = (n: Bone | Cube) => {
		const { ref: _r, uuid: _u, parent, index: _i, ...rest } = structuredClone(n);
		if (rest.kind === 'cube' && options.textures === false) for (const f of Object.values(rest.faces)) f.texture = null;
		return { ...rest, parent: parent && names.get(parent) };
	};
	const all: (Bone | Cube)[] = [...snapshot.bones, ...snapshot.cubes];
	const visit = (parent: string | null): object[] => all.filter((n) => n.parent === parent).sort((a, b) => a.index - b.index).flatMap((n) => [strip(n), ...(n.kind === 'bone' ? visit(n.ref) : [])]);
	return visit(null);
}
