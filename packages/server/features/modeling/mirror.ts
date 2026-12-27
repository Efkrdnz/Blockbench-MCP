import { randomUUID } from 'node:crypto';
import { FACES, ToolError, type FaceName, type Vec3, type Vec4 } from '@bbmcp/contract';
import type { FaceFields } from '../../../plugin/features/modeling/wire.ts';
import type { Draft, DraftBone, DraftCube, DraftNode } from './draft.ts';
import { sided } from './names.ts';
import type { Snaps } from './snap.ts';
import { around, round } from './space.ts';

// Mirroring happens across the middle of the model, left to right. Turning around x stays, around y and z it flips.
const point = (v: Vec3, plane: number): Vec3 => [round(2 * plane - v[0]), v[1], v[2]];
const angles = (v: Vec3): Vec3 => [v[0], -v[1] || 0, -v[2] || 0];

const ACROSS: Partial<Record<FaceName, FaceName>> = { east: 'west', west: 'east' };
export const acrossFace = (face: FaceName): FaceName => ACROSS[face] ?? face;

export function mirrorFace(face: FaceFields): FaceFields {
	const [a, b, c, d] = face.uv;
	const uv: Vec4 = face.rotation % 180 ? [a, d, c, b] : [c, b, a, d];
	return { ...face, uv, cullface: ACROSS[face.cullface as FaceName] ?? face.cullface };
}
const mirrorFaces = (faces: DraftCube['faces']): DraftCube['faces'] =>
	Object.fromEntries(FACES.map((f) => [f, mirrorFace(faces[acrossFace(f)])])) as DraftCube['faces'];

export function mirrorShape(cube: DraftCube, plane: number): Pick<DraftCube, 'from' | 'to' | 'origin' | 'rotation' | 'inflate'> {
	const from: Vec3 = [round(2 * plane - cube.to[0]), cube.from[1], cube.from[2]];
	const to: Vec3 = [round(2 * plane - cube.from[0]), cube.to[1], cube.to[2]];
	return { from, to, origin: point(cube.origin, plane), rotation: angles(cube.rotation), inflate: cube.inflate };
}
export const mirrorPose = (bone: DraftBone, plane: number): Pick<DraftBone, 'pivot' | 'rotation'> => ({ pivot: point(bone.pivot, plane), rotation: angles(bone.rotation) });

/** Middle of a part on the x axis, in editor space. A bone is where its own cubes are, not what hangs further out. */
export function middle(draft: Draft, node: DraftNode): number | null {
	if (node.kind === 'other') return null;
	const own = node.kind === 'cube' ? [node] : draft.childrenOf(node.uuid).filter((n) => n.kind === 'cube');
	const cubes = own.length || !sided(node.name).side ? own : draft.solids(node as DraftBone);
	const box = around(cubes.map((cube) => draft.asPart(cube).box));
	if (box) return (box.min[0] + box.max[0]) / 2;
	return node.kind === 'bone' ? node.pivot[0] : null;
}
/** The side a part really is on. A creature's own left is -x. */
export function sideOf(draft: Draft, node: DraftNode): 'left' | 'right' | null {
	const x = middle(draft, node);
	return x === null || Math.abs(x - draft.plane) < 0.26 ? null : x < draft.plane ? 'left' : 'right';
}

/** The counterpart on the other side, if the model has one. Twins are recognised by name. */
export function twinOf(draft: Draft, node: DraftNode): DraftNode | null {
	const { twin } = sided(node.name);
	const names = twin ? [twin, ...(/^(left|right)_/i.test(twin) ? [twin.replace(/^(left|right)_/i, '')] : [])] : [];
	if (!twin) {
		const side = sideOf(draft, node);
		if (side) names.push(`${side === 'left' ? 'right' : 'left'}_${node.name}`);
	}
	for (const name of names) {
		const hits = [...draft.nodes.values()].filter((n) => n.kind === node.kind && n.uuid !== node.uuid && n.name === name);
		if (!hits.length) continue;
		// Several cubes may share a name; the one in the twin bone is meant.
		const parent = draft.parentOf(node), twinParent = parent && sided(parent.name).twin;
		return hits.find((hit) => draft.parentOf(hit)?.name === twinParent) ?? hits[0];
	}
	return null;
}

export interface MirrorReport {
	made: number;
	updated: number;
	/** Parts that exist only on the other side, or were asked to be left alone. */
	kept: string[];
	overlap: string[];
}

/**
 * Makes or refreshes the other side of a part. An existing twin gets the shape, position and pivots of the original,
 * but keeps its identity, its UV and everything the original does not have. That way one side can be reworked without
 * losing the deliberate differences of the other.
 */
export function mirrorPart(draft: Draft, source: DraftBone | DraftCube, options: { keep?: Set<string>; snaps: Snaps; mayRename: boolean }): MirrorReport {
	const { plane } = draft;
	const report: MirrorReport = { made: 0, updated: 0, kept: [], overlap: [] };
	const side = sideOf(draft, source);
	if (!side) {
		const within = draft.subtree(source).filter((n) => n !== source && sided(n.name).side && sideOf(draft, n));
		throw new ToolError('BAD_INPUT', `"${source.name}" sits in the middle, so its mirror image would be in the same place.`, within.length ? `Mirror what is on one side of it: ${within.slice(0, 4).map((n) => n.name).join(', ')}.` : 'Mirror only parts that are on one side.');
	}
	const other = side === 'left' ? 'right' : 'left';
	const root = around(draft.subtree(source).filter((n) => n.kind === 'cube').map((n) => draft.asPart(n).box));
	if (root && root.min[0] < plane - 0.01 && root.max[0] > plane + 0.01) report.overlap.push(source.name);

	const twinName = (node: DraftNode): string => {
		const own = sided(node.name);
		if (own.twin) return own.twin;
		if (options.mayRename && node.fresh) {
			const name = `${side}_${node.name}`;
			options.snaps.note(draft.ref(node), 'name', node.name, name);
			node.name = name;
		}
		return `${other}_${own.twin ?? node.name.replace(new RegExp(`^${side}_`), '')}`;
	};
	const copy = (node: DraftNode, parent: string | null, existing: DraftNode | null): void => {
		if (node.kind === 'other') {
			report.kept.push(`${node.name} (${node.type}, not mirrored)`);
			return;
		}
		if (existing) {
			if (options.keep?.has(existing.uuid)) report.kept.push(existing.name);
			else {
				if (node.kind === 'bone') Object.assign(existing, mirrorPose(node, plane));
				else Object.assign(existing, mirrorShape(node, plane));
				report.updated++;
			}
			if (node.kind === 'bone') children(node, existing as DraftBone);
			return;
		}
		const name = twinName(node);
		report.made++;
		if (node.kind === 'bone') {
			const bone = draft.insert(draft.newBone({ name, parent, visible: node.visible, export: node.export, like: node.fresh ? undefined : node.uuid, ...mirrorPose(node, plane) }));
			children(node, bone);
		} else {
			draft.insert(draft.newCube({
				...node, uuid: randomUUID(), name, parent, like: node.fresh ? undefined : node.uuid, ...mirrorShape(node, plane),
				// The twin shares the picture, flipped, as vanilla legs and arms do.
				mirrorUv: node.boxUv ? !node.mirrorUv : node.mirrorUv, faces: mirrorFaces(node.faces),
			}));
		}
	};
	const children = (from: DraftBone, to: DraftBone) => {
		const before = new Set(draft.childrenOf(to.uuid).map((n) => n.uuid));
		const matched = new Set<string>();
		for (const child of draft.childrenOf(from.uuid)) {
			// Inside twin bones the parts may well have the same name on both sides.
			const names = [sided(child.name).twin ?? child.name, `${other}_${child.name}`, child.name.replace(new RegExp(`^${side}_`), '')];
			const twin = draft.childrenOf(to.uuid).find((n) => n.kind === child.kind && names.includes(n.name)) ?? null;
			if (twin) matched.add(twin.uuid);
			copy(child, to.uuid, twin);
		}
		for (const child of draft.childrenOf(to.uuid)) if (before.has(child.uuid) && !matched.has(child.uuid)) report.kept.push(child.name);
	};

	const parent = draft.parentOf(source);
	const twinParent = parent && sideOf(draft, parent) ? twinOf(draft, parent) : null;
	copy(source, twinParent?.kind === 'bone' ? twinParent.uuid : source.parent, twinOf(draft, source));
	return report;
}
