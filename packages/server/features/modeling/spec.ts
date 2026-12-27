import { FACES, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { Draft, type DraftBone, type DraftCube, type DraftNode } from './draft.ts';
import { centreOf, same, sizeOf, tidy } from './space.ts';

/** Leaves room for the rest of the answer. */
const ROOM = 6000;

const isZero = (v: Vec3) => v.every((n) => n === 0);

/**
 * The model as input for bb_build with `exact`. Building it again in an empty project gives the same bones and cubes.
 * Long models come in parts that are built one after the other.
 */
export function exportSpec(snapshot: Snapshot, options: { of?: string; part?: number; room?: number } = {}) {
	const draft = new Draft(snapshot);
	const textures = new Map(snapshot.textures.map((t) => [t.uuid, t.ref]));
	const root = options.of ? draft.part(options.of) : null;
	const skipped = (root ? draft.subtree(root) : [...draft.nodes.values()]).filter((n) => n.kind === 'other');
	const entries: { kind: 'bone' | 'cube'; json: Record<string, unknown> }[] = [];

	const visit = (nodes: DraftNode[], top: boolean) => {
		const parts = nodes.filter((n) => n.kind !== 'other');
		// bb_build adds bones first, then cubes. Only another order has to be spelled out.
		const firstCube = parts.findIndex((n) => n.kind === 'cube');
		const mixed = firstCube >= 0 && parts.slice(firstCube).some((n) => n.kind === 'bone');
		parts.forEach((node, i) => {
			const extra: Record<string, unknown> = mixed && !(top && root) ? { index: i } : {};
			// Without its surroundings a part stands at the top level.
			const parent = top ? undefined : draft.parentOf(node)?.name;
			if (node.kind === 'bone') {
				entries.push({ kind: 'bone', json: { ...boneSpec(node, parent), ...extra } });
				visit(draft.childrenOf(node.uuid), false);
			} else entries.push({ kind: 'cube', json: { ...cubeSpec(node, parent, textures, snapshot), ...extra } });
		});
	};
	visit(root ? [root] : draft.childrenOf(null), true);

	const parts: { bones: object[]; cubes: object[] }[] = [];
	let room = 0;
	for (const { kind, json } of entries) {
		const length = JSON.stringify(json).length + 1;
		if (!parts.length || length > room) {
			parts.push({ bones: [], cubes: [] });
			room = options.room ?? ROOM;
		}
		room -= length;
		parts.at(-1)![kind === 'bone' ? 'bones' : 'cubes'].push(json);
	}
	const part = Math.min(Math.max(options.part ?? 1, 1), Math.max(parts.length, 1));
	return { spec: { label: root ? root.name : snapshot.project.name || 'model', exact: true, ...(parts[part - 1] ?? { bones: [], cubes: [] }) }, part, parts: Math.max(parts.length, 1), skipped: skipped.map((n) => n.name) };
}

function boneSpec(bone: DraftBone, parent: string | undefined): Record<string, unknown> {
	const out: Record<string, unknown> = { name: bone.name };
	if (parent) out.parent = parent;
	out.pivot = bone.pivot;
	if (!isZero(bone.rotation)) out.rotation = bone.rotation;
	if (!bone.visible) out.visible = false;
	if (!bone.export) out.export = false;
	return out;
}

function cubeSpec(cube: DraftCube, bone: string | undefined, textures: Map<string, string>, { project }: Snapshot): Record<string, unknown> {
	const out: Record<string, unknown> = { name: cube.name };
	if (bone) out.bone = bone;
	out.from = cube.from;
	out.size = sizeOf(cube);
	if (!isZero(cube.rotation)) out.rotation = cube.rotation;
	if (!same(cube.origin, tidy(centreOf(cube)))) out.pivot = cube.origin;
	if (cube.inflate) out.inflate = cube.inflate;
	if (cube.boxUv !== project.boxUv) out.box_uv = cube.boxUv;
	if (cube.boxUv && !same(cube.uvOffset, [0, 0])) out.uv = cube.uvOffset;
	if (cube.mirrorUv) out.mirror_uv = true;
	if (!cube.shade) out.shade = false;
	if (!cube.visible) out.visible = false;
	if (!cube.export) out.export = false;
	const faces: Record<string, unknown> = {};
	for (const face of FACES) {
		const { uv, texture, rotation, cullface, tint } = cube.faces[face];
		if (texture === null) {
			faces[face] = false;
			continue;
		}
		// Box UV works out its rectangles, and one texture for all needs no mention.
		if (cube.boxUv) continue;
		faces[face] = { uv, ...(rotation ? { rotation } : {}), ...(texture && !project.singleTexture ? { texture: textures.get(texture) } : {}), ...(cullface ? { cullface } : {}), ...(tint >= 0 ? { tint } : {}) };
	}
	if (Object.keys(faces).length) out.faces = faces;
	return out;
}
