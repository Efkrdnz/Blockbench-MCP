import { ToolError, type Vec3 } from '@bbmcp/contract';
import type { Detail } from '@bbmcp/quality';
import { atomsOf, findTwins, likeness, readTags } from './atoms.ts';
import type { Kind, Part } from './cast.ts';
import type { Turning } from './frame.ts';
import { contacts, groupAtoms, nameGroups, treeOf } from './group.ts';
import { setStage, shiftStage, transform, type Bitmap, type Placement, type Stage } from './stage.ts';
import type { SourceMesh } from './source.ts';
import { fill, gridFor, type Volume } from './volume.ts';

/** A 3D file as this session thinks of it. */
export interface Opened {
	path: string;
	place: Placement;
	stage: Stage;
	volume: Volume;
	symmetric: boolean;
	alike: number;
	parts: Part[];
	/** Index into parts per cell, -1 for air. */
	at: Int16Array;
}

const GROUPING: Record<Detail, { most: number; tolerance: number; least: number }> = {
	plain: { most: 9, tolerance: 0.6, least: 8 },
	standard: { most: 16, tolerance: 0.5, least: 5 },
	detailed: { most: 26, tolerance: 0.4, least: 3 },
	showpiece: { most: 40, tolerance: 0.35, least: 2 },
};

export function openMesh(path: string, mesh: SourceMesh, images: (Bitmap | null)[], place: Placement, options: { detail: Detail; kind: Kind; turning: Turning }): Opened {
	if (!mesh.index.length) throw new ToolError('BAD_INPUT', 'The file holds no surface.', 'Export the visible mesh, not only curves, lights or a skeleton.');
	const stage = setStage(mesh, images, place), { tagOf, sources } = readTags(stage);
	let volume = fill(stage, gridFor(stage), tagOf);
	// Something held in one hand pulls the outer edges to one side: the middle is where both halves match best.
	let best = 0, alike = likeness(volume);
	for (let shift = -Math.round(volume.n[0] * 0.2); shift <= volume.n[0] * 0.2; shift++) {
		const value = likeness(volume, shift);
		if (value > alike + 0.03) (alike = value), (best = shift);
	}
	if (best && alike > 0.75) {
		shiftStage(stage, [-best / 2 / volume.res, 0, 0]);
		volume = fill(stage, gridFor(stage), tagOf);
		alike = likeness(volume);
	}
	if (!volume.count) throw new ToolError('BAD_INPUT', 'At this size nothing of the shape is left.', 'Open it with a larger size.');
	const symmetric = alike > 0.82;
	const { atoms, atomAt } = atomsOf(volume, sources, { split: true, finest: 0.003 });
	if (symmetric) findTwins(volume, atoms, atomAt);
	const touching = contacts(volume, atomAt, atoms.length);
	const sets = groupAtoms(volume, atoms, touching, mesh, { ...GROUPING[options.detail], symmetric, turning: options.turning });
	const groups = treeOf(volume, atoms, touching, mesh, sets), names = nameGroups(groups, atoms, stage.middle);
	const parts = groups.map(({ atoms: ids, parent, twin }, i): Part => {
		const joints = [...new Set(ids.map((id) => atoms[id].joint).filter((joint) => joint >= 0))], [top] = joints.filter((j) => !joints.includes(mesh.joints[j].parent));
		return {
			name: names[i], cells: ids.flatMap((id) => atoms[id].cells), parent: parent < 0 ? null : names[parent], twin: twin < 0 ? null : names[twin],
			from: [...new Set(ids.map((id) => atoms[id].from).filter(Boolean))], form: 'auto',
			...(top !== undefined ? { pivot: jointAt(stage, top) } : {}),
		};
	});
	const out: Opened = { path, place, stage, volume, symmetric, alike, parts, at: new Int16Array(volume.solid.length) };
	relabel(out);
	return out;
}
export const jointAt = (stage: Stage, joint: number): Vec3 => transform(stage.matrix, stage.mesh.joints[joint].rest.subarray(12, 15));

/** Writes down which cell belongs to which part. */
export function relabel(opened: Opened): void {
	opened.at.fill(-1);
	opened.parts.forEach(({ cells }, i) => cells.forEach((cell) => (opened.at[cell] = i)));
}
