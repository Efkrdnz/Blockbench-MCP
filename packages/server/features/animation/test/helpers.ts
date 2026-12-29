import { bone, cube, fixture, model } from '@bbmcp/contract/fixtures';
import { makeRef, type Animation, type Key, type Motion, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import type { ClipInput, Composed } from '../compose.ts';
import { curveOf } from '../keys.ts';
import { still, type Pose } from '../space.ts';

interface Build {
	bones: { name: string; parent?: string; pivot: Vec3; rotation?: Vec3 }[];
	cubes: { name: string; bone: string; from: Vec3; size: Vec3 }[];
}
/** The same description that bb_build takes, as a snapshot. */
export function built({ bones, cubes }: Build, format = 'geckolib_model'): Snapshot {
	const made = new Map(bones.map((b, i) => [b.name, bone(i + 1, b.name, { pivot: b.pivot, rotation: b.rotation ?? [0, 0, 0] })]));
	for (const b of bones) made.get(b.name)!.parent = b.parent ? made.get(b.parent)!.ref : null;
	const snapshot = model({
		bones: [...made.values()],
		cubes: cubes.map((c, i) => cube(i + 200, c.name, { parent: made.get(c.bone)!.ref, from: c.from, to: c.from.map((v, k) => v + c.size[k]) as Vec3 })),
	});
	snapshot.project.format = format;
	return snapshot;
}
/**
 * Low on long flat paws, as an otter is, or taller, with shins if you like: legs `high` px long, soles `sole` px long that stick out to the front.
 * `foot` names the bones that carry the soles. Without it the leg or the shin does.
 */
export function pawed({ high = 4, sole = 5, foot, shin = false, two = false }: { high?: number; sole?: number; foot?: string; shin?: boolean; two?: boolean } = {}): Snapshot {
	const legs = (two ? [0] : [-6, 6]).flatMap((z) => [-3, 3].map((x) => ({ name: `${x < 0 ? 'left' : 'right'}_${z < 0 ? 'front' : 'hind'}`, x, z })));
	const [joint, knee] = [Math.max(1, high * 0.12), high * 0.55];
	return built({
		bones: [{ name: 'body', pivot: [0, high, 0] }, ...legs.flatMap(({ name, x, z }) => [
			{ name: `${name}_leg`, parent: 'body', pivot: [x, high, z] as Vec3 },
			...(shin ? [{ name: `${name}_shin`, parent: `${name}_leg`, pivot: [x, knee, z] as Vec3 }] : []),
			...(foot ? [{ name: `${name}_${foot}`, parent: shin ? `${name}_shin` : `${name}_leg`, pivot: [x, joint, z] as Vec3 }] : []),
		])],
		cubes: [{ name: 'trunk', bone: 'body', from: [-4, high - 1, -9], size: [8, 7, 18] }, ...legs.flatMap(({ name, x, z }) => {
			const top = shin ? knee : joint;
			return [
				{ name: 'thigh', bone: `${name}_leg`, from: [x - 1, top, z - 1] as Vec3, size: [2, high - top, 2] as Vec3 },
				...(shin ? [{ name: 'shank', bone: `${name}_shin`, from: [x - 1, joint, z - 1] as Vec3, size: [2, knee - joint, 2] as Vec3 }] : []),
				{ name: 'sole', bone: `${name}_${foot ?? (shin ? 'shin' : 'leg')}`, from: [x - 1, 0, z + 1 - sole] as Vec3, size: [2, joint, sole] as Vec3 },
			];
		})],
	});
}
export const creature = () => fixture('creature');
export const refOf = (snapshot: Snapshot, name: string): Ref => snapshot.bones.find((b) => b.name === name)!.ref;

export const clipInput = (input: Partial<ClipInput>): ClipInput => ({ length: 20, loop: 'once', poses: [], overlap: 0, lag: {}, waves: [], plant: [], steady: [], drag: [], ...input });

/** Plays the finished keys, not the curves they came from. */
export function player(tracks: Composed['tracks'], loop: Animation['loop'] = 'once'): (t: number) => Pose {
	const curves = tracks.map((track) => ({ ...track, curve: curveOf(track.keys, loop) }));
	return (t) => (ref) => {
		const mine = curves.filter((track) => track.bone === ref);
		if (!mine.length) return undefined;
		const out = still();
		for (const { channel, curve } of mine) out[channel] = curve(t);
		return out;
	};
}
export function clipOf(tracks: Composed['tracks'], length: number, loop: Animation['loop'], name = 'clip'): Animation {
	const uuid = 'c1c1c100-0000-0000-0000-000000000000';
	return { kind: 'animation', ref: makeRef('clip', uuid), uuid, name, length, loop, tracks };
}
/** What core.motion would answer. */
export function motionOf(snapshot: Snapshot, clip: Animation): Motion {
	const play = player(clip.tracks, clip.loop);
	const frames = Array.from({ length: clip.length + 1 }, (_, t) => {
		const pose = play(t);
		const bones: Motion['frames'][number]['bones'] = {};
		for (const b of snapshot.bones) {
			const o = pose(b.ref);
			const base = snapshot.bones.find((p) => p.ref === b.parent)?.pivot ?? [0, 0, 0];
			if (o) bones[b.ref] = { position: b.pivot.map((v, i) => v - base[i] + o.position[i]) as Vec3, rotation: b.rotation.map((v, i) => v + o.rotation[i]) as Vec3, scale: o.scale };
		}
		return { t, bones };
	});
	return { animation: clip.ref, step: 1, frames };
}
export const key = (t: number, v: Vec3, easing?: string): Key => ({ t, v, interp: 'linear', ...(easing ? { easing } : {}) });
