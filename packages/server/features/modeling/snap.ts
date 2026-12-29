import { TARGETS, ToolError, type Snap, type Snapshot, type TargetProfile, type Vec3 } from '@bbmcp/contract';
import { AXES, map3, round, same, tidy } from './space.ts';

export interface Limits {
	label: string;
	bounds: { min: Vec3; max: Vec3 } | null;
	/** Angles a cube may have, or null for any. */
	angles: number[] | null;
	singleAxis: boolean;
	/** Bones turn and carry their contents. false: they are folders. */
	bones: boolean;
	/** Stands next to vanilla mobs rather than next to a chest. */
	creature: boolean;
	/** A curved row may have sides of half pixels: the angles are free, and each side can get its own piece of the texture. Box UV would round them down. */
	halves: boolean;
}

/** Follows the target if one is set, otherwise the closest thing the format says about itself. */
export function limitsOf({ project, meta }: Pick<Snapshot, 'project' | 'meta'>): Limits {
	let profile: TargetProfile | undefined = meta.target && TARGETS[meta.target];
	if (!profile && project.format === 'java_block' && (project.javaBlockVersion ?? '1.9.0') === '1.9.0') profile = TARGETS['java_block.1_21_1'];
	const block = project.format === 'java_block' || meta.target === 'geckolib4.block';
	return {
		label: profile?.label ?? `the format ${project.format}`,
		bounds: profile?.limits.bounds ?? null,
		angles: profile?.limits.cubeAngles ?? null,
		singleAxis: profile?.limits.singleAxis ?? false,
		bones: project.boneRig,
		halves: !profile?.limits.cubeAngles && project.format !== 'java_block' && (!project.boxUv || project.optionalBoxUv),
		creature: project.boneRig && !block && !/item|armor/.test(meta.target ?? ''),
	};
}

/** Collects every value that was not taken as given. */
export class Snaps {
	readonly list: Snap[] = [];
	note(ref: string, field: string, asked: unknown, got: unknown): void {
		this.list.push({ ref, field, asked, got });
	}
	vector(ref: string, field: string, asked: Vec3, got: Vec3): Vec3 {
		if (!same(asked, got)) this.note(ref, field, asked, got);
		return got;
	}
}

/** Corners sit on whole or half pixels. Halves are allowed because odd widths need them to be centred. */
export const onGrid = (v: Vec3): Vec3 => v.map((n) => round(n, 0.5)) as Vec3;
/** A turned cube lies between the pixels anyway. Where any angle is allowed its place counts to a tenth, or a row of them along an edge goes in small steps. */
export const nearly = (v: Vec3): Vec3 => v.map((n) => round(n, 0.1)) as Vec3;

/** Sides are whole pixels, because a texture has whole pixels. 0 makes a plane. */
export function wholeSize(name: string, size: Vec3): Vec3 {
	if (size.some((v) => v < 0)) throw new ToolError('BAD_INPUT', `"${name}" has a negative size (${size.join(' x ')}).`, '`from` is the lowest corner and `size` counts up from there.');
	if (size.filter((v) => v === 0).length > 1) throw new ToolError('BAD_INPUT', `"${name}" has no area (${size.join(' x ')}).`, 'Only one side may be 0, that makes a plane.');
	return size.map((v) => (v === 0 ? 0 : Math.max(1, Math.round(v)))) as Vec3;
}

/** Shortest way to say the same angle: -180 < a <= 180. */
const turn = (angle: number) => {
	const a = ((angle % 360) + 360) % 360;
	return round(a > 180 ? a - 360 : a);
};

export function cubeAngles(name: string, asked: Vec3, limits: Limits, exact: boolean): Vec3 {
	const angles = asked.map(turn) as Vec3;
	const { angles: allowed } = limits;
	if (limits.singleAxis && angles.filter((a) => a !== 0).length > 1) {
		throw new ToolError('TARGET_LIMIT', `"${name}" turns around ${angles.filter((a) => a).length} axes (${angles.join(', ')}). ${limits.label} allows one.`, 'Turn it around the axis that shows most and shape the rest with the cube sizes.');
	}
	if (!allowed) return exact ? angles : (angles.map((a) => round(a, 0.5)) as Vec3);
	return map3((i) => {
		const best = allowed.reduce((a, b) => (Math.abs(b - angles[i]) < Math.abs(a - angles[i]) ? b : a));
		const off = Math.abs(best - angles[i]);
		if (off > 11.25 || (exact && off > 1e-4)) {
			throw new ToolError('TARGET_LIMIT', `"${name}" is turned by ${angles[i]} degrees around ${AXES[i]}. ${limits.label} can only show ${allowed.join(', ')}.`, Math.abs(angles[i]) >= 67.5 ? 'For a quarter turn swap the sizes instead of rotating.' : 'Pick one of these angles.');
		}
		return best;
	});
}
export function boneAngles(name: string, asked: Vec3, limits: Limits, exact: boolean): Vec3 {
	if (asked.every((v) => v === 0)) return [0, 0, 0];
	if (!limits.bones) throw new ToolError('TARGET_LIMIT', `Bones cannot turn in ${limits.label}, they are only folders ("${name}").`, 'Rotate the cubes themselves.');
	const angles = asked.map(turn) as Vec3;
	return exact ? angles : (angles.map((a) => round(a, 2.5)) as Vec3);
}

export function checkBounds(name: string, from: Vec3, to: Vec3, limits: Limits): void {
	if (!limits.bounds) return;
	const { min, max } = limits.bounds;
	const out = ([0, 1, 2] as const).filter((i) => from[i] < min[i] - 1e-4 || to[i] > max[i] + 1e-4);
	if (!out.length) return;
	throw new ToolError(
		'TARGET_LIMIT',
		`"${name}" goes from ${tidy(from).join(',')} to ${tidy(to).join(',')}. ${limits.label} ends at ${min[0]} and ${max[0]} (${out.map((i) => AXES[i]).join(', ')}).`,
		'Make the model smaller or move it. 0..16 is one block.',
	);
}
