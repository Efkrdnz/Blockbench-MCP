import { apply, boneTransforms, multiply, ToolError, type Animation, type Channel, type Key, type Matrix, type Ref, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { basename } from 'node:path';
import type { ToolContext, ToolOutput } from '../../core/api.ts';
import { anglesOf, around, between, invert, length as long } from '../animation/space.ts';
import { pointOf } from './frame.ts';
import { compact } from './keys.ts';
import type { Memory } from './memory.ts';
import type { Opened } from './open.ts';
import type { Clip, Mat4 } from './source.ts';

const fromFile = (m: Mat4): Matrix => [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]];

/** The most a bone turns beyond its joint to reach where its end should be, radians. */
const MOST = 0.6;

/** Names as GeckoLib mods use them, or as a Java constant for vanilla. */
export function clipName(raw: string, vanilla: boolean): string {
	const word = raw.replace(/^.*[|:]/, '').replace(/([a-z])([A-Z])/g, '$1_$2').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'clip';
	if (vanilla) return /^[a-z]/.test(word) ? word.toUpperCase() : `CLIP_${word.toUpperCase()}`;
	const group = /walk|run|trot|gallop|fly|swim|crawl|jump|sneak/.test(word) ? 'move' : /attack|bite|hit|slash|punch|swing|shoot|cast/.test(word) ? 'attack' : 'misc';
	return `${group}.${word}`;
}

export interface Moved {
	bone: Ref;
	channel: Channel;
	keys: Key[];
}
export interface Brought {
	length: number;
	loop: 'once' | 'loop';
	tracks: Moved[];
	notes: string[];
}

/**
 * What the joints do, said by the bones of the model. The skeleton of the file rests in poses of its own, so only the
 * difference to its rest is taken, and put before the rest of each bone. `off` is how many degrees the few keys may be wrong.
 */
export function bring(clip: Clip, opened: Opened, snapshot: Snapshot, off = 2): Brought {
	const { mesh, matrix } = opened.stage, toModel = fromFile(matrix), back = invert(toModel);
	const undo = mesh.joints.map(({ rest }) => invert(fromFile(rest)));
	const joints = new Map(opened.parts.flatMap((part) => (part.joint === undefined ? [] : [[part.name, part.joint] as const])));
	const rest = boneTransforms(snapshot), byRef = new Map(snapshot.bones.map((bone) => [bone.ref, bone]));
	const jointOf = (ref: Ref | null): number => {
		for (let at = ref; at; at = byRef.get(at)?.parent ?? null) {
			const joint = joints.get(byRef.get(at)!.name);
			if (joint !== undefined) return joint;
		}
		return -1;
	};
	const bones = snapshot.bones.filter(({ name }) => joints.has(name)), length = Math.max(1, Math.round(clip.length * 20)), notes: string[] = [];
	const still: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
	// Parents first, because every bone starts from where its parent put its joint.
	const depth = (ref: Ref | null): number => (ref ? 1 + depth(byRef.get(ref)?.parent ?? null) : 0);
	bones.sort((a, b) => depth(a.ref) - depth(b.ref));
	const ends = new Map(bones.map((bone) => [bone.ref, tipOf(opened, bone.name, bone.pivot)]));
	// A thigh ends where the shin begins.
	for (const bone of bones) {
		const [next] = bones.filter(({ parent }) => parent === bone.ref).sort((a, b) => long(minus(ends.get(b.ref)!, b.pivot)) - long(minus(ends.get(a.ref)!, a.pivot)));
		if (next && long(minus(next.pivot, bone.pivot)) > 1.5) ends.set(bone.ref, next.pivot);
	}
	const holderOf = (ref: Ref | null): Ref | null => (!ref || bones.some((bone) => bone.ref === ref) ? ref : holderOf(byRef.get(ref)?.parent ?? null));
	const rows = bones.map(() => ({ rotation: [] as Vec3[], position: [] as Vec3[], scale: [] as Vec3[] }));
	for (let t = 0; t <= length; t++) {
		const now = clip.sample(Math.min(clip.length, (t / length) * clip.length));
		// How far each joint is from its rest, in the space of the model.
		const moved = now.map((m, j) => multiply(multiply(toModel, multiply(fromFile(m), undo[j])), back));
		const placed = new Map<Ref, Matrix>();
		bones.forEach((bone, b) => {
			const up = holderOf(bone.parent), holder = bone.parent ? rest.get(bone.parent)! : still, base = up ? placed.get(up)! : still;
			let turned = moved[joints.get(bone.name)!];
			// Joints between two bones of the model are gone, and stiff cubes would come loose. So a bone stays on its parent
			// and only turns, towards where its end lies in the file.
			if (up) {
				const from = apply(turned, bone.pivot), to = apply(base, bone.pivot), end = apply(turned, ends.get(bone.ref)!);
				const { axis, angle } = between(minus(end, from), minus(end, to)), aim = long(minus(end, from)) < 1 ? still : around(axis, Math.max(-MOST, Math.min(MOST, angle)));
				turned = multiply(shift(to), multiply(aim, multiply(shift(from.map((v) => -v) as Vec3), turned)));
			}
			placed.set(bone.ref, turned);
			const own = multiply(turned, rest.get(bone.ref)!), above = multiply(base, holder);
			const local = multiply(invert(above), own), size = [0, 1, 2].map((c) => Math.hypot(local[c], local[c + 4], local[c + 8])) as Vec3;
			const turn = local.map((v, i) => (i % 4 === 3 ? 0 : v / (size[i % 4] || 1))) as Matrix;
			const row = rows[b], last = row.rotation.at(-1) ?? [0, 0, 0];
			row.rotation.push(nearestAngles(anglesOf(turn, snapshot.project.eulerOrder).map((v, k) => v - bone.rotation[k]) as Vec3, last, bone.rotation));
			row.position.push(apply(local, bone.pivot).map((v, k) => v - bone.pivot[k]) as Vec3);
			row.scale.push(size);
		});
	}
	// It repeats when every joint ends as it began, wherever that is.
	const [begin, finish] = [0, clip.length].map((t) => clip.sample(t)), used = new Set(joints.values());
	const apart = Math.max(0, ...[...used].flatMap((j) => [0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => Math.abs(begin[j][i] - finish[j][i]) / (Math.hypot(begin[j][0], begin[j][1], begin[j][2]) || 1))));
	const loop = apart < 0.12 ? 'loop' : 'once';
	// A walk that really walks away: in the game the entity moves itself.
	const roots = bones.map((bone, b) => ({ bone, b })).filter(({ bone }) => jointOf(bone.parent) < 0);
	for (const { b } of roots) {
		const path = rows[b].position, away = [0, 2].map((k) => path.at(-1)![k] - path[0][k]);
		if (loop !== 'loop' || Math.hypot(...away) < 3) continue;
		path.forEach((v, t) => [0, 2].forEach((k, i) => (v[k] -= (away[i] * t) / length)));
		notes.push(`It walks ${Math.round(Math.hypot(...away))} px away in the file. Now it stays in place, the entity moves itself: ${(Math.hypot(...away) / 16 / length).toFixed(3)} blocks per tick fit the steps.`);
	}
	const tracks: Moved[] = [], sized: string[] = [];
	bones.forEach(({ ref, name }, b) => {
		const { rotation, position, scale } = rows[b];
		if (loop === 'loop') for (const row of [rotation, position, scale]) row[length] = [...row[0]];
		for (const [channel, values, near, zero] of [['rotation', rotation, off, 0], ['position', position, off * 0.15, 0], ['scale', scale, off * 0.025, 1]] as const) {
			if (values.every((v) => v.every((x) => Math.abs(x - zero) <= near * 1.2))) continue;
			if (channel === 'scale') sized.push(name);
			tracks.push({ bone: ref, channel, keys: compact(values, near).map((t) => ({ t, v: values[t].map((v) => Math.round(v * 100) / 100) as Vec3, interp: 'linear' })) });
		}
	});
	if (sized.length) notes.push(`${sized.join(', ')} also change size.`);
	return { length, loop, tracks, notes };
}
const minus = (a: Vec3, b: Vec3) => a.map((v, k) => v - b[k]) as Vec3;
const shift = ([x, y, z]: Vec3): Matrix => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
/** The far end of a part, seen from its joint: the sole of a foot, the tip of a tail. */
function tipOf({ parts, volume }: Opened, name: string, pivot: Vec3): Vec3 {
	const points = parts.find((part) => part.name === name)!.cells.map((i) => pointOf(volume, i)).map((p) => ({ p, d: long(minus(p, pivot)) })).sort((a, b) => b.d - a.d);
	const far = points.slice(0, Math.max(1, Math.round(points.length * 0.1)));
	return [0, 1, 2].map((k) => far.reduce((sum, { p }) => sum + p[k], 0) / far.length) as Vec3;
}
/** The same turn can be written in several ways. The one closest to the moment before keeps the way short. */
function nearestAngles(v: Vec3, last: Vec3, rest: Vec3): Vec3 {
	const near = (a: Vec3) => a.map((x, k) => x - 360 * Math.round((x - last[k]) / 360)) as Vec3;
	const far = (a: Vec3) => a.reduce((sum, x, k) => sum + Math.abs(x - last[k]), 0);
	const [x, y, z] = v.map((a, k) => a + rest[k]), other = near([x + 180, 180 - y, z + 180].map((a, k) => a - rest[k]) as Vec3), one = near(v);
	return far(other) < far(one) - 1e-6 ? other : one;
}

export async function motion(ctx: ToolContext, { opened }: Memory, { label, clips }: { label?: string; clips?: Record<string, string> }): Promise<ToolOutput> {
	const { mesh } = opened.stage;
	if (!mesh.clips.length) throw new ToolError('BAD_INPUT', 'The file holds no movements.', 'Make them with bb_animate: the bones have their joints already.');
	if (!opened.parts.some(({ joint }) => joint !== undefined)) throw new ToolError('BAD_INPUT', 'No part knows its joint any more.', 'Open the file again with bb_mesh and only rename or join parts.');
	const known = mesh.clips.map(({ name }) => name), unknown = Object.keys(clips ?? {}).filter((name) => !known.includes(name));
	if (unknown.length) throw new ToolError('NOT_FOUND', `The file has no movement "${unknown[0]}".`, `It has: ${known.join(', ')}.`);
	const snapshot = await ctx.snapshot(), vanilla = snapshot.project.format === 'modded_entity';
	if (!snapshot.bones.some(({ name }) => opened.parts.some((part) => part.name === name && part.joint !== undefined))) throw new ToolError('BAD_INPUT', 'The model has none of the bones of the file yet.', 'First bb_cast shape.');
	const wanted = mesh.clips.filter(({ name }) => !clips || clips[name]).slice(0, 12), lines: string[] = [], names = new Set<string>();
	const change = wanted.map((clip) => {
		const made = bring(clip, opened, snapshot), base = clips?.[clip.name] ?? clipName(clip.name, vanilla);
		let name = base;
		for (let k = 2; names.has(name); k++) name = `${base}_${k}`;
		names.add(name);
		const old: Animation | undefined = snapshot.animations.find((one) => one.name === name), keys = made.tracks.reduce((sum, track) => sum + track.keys.length, 0);
		lines.push(`- ${name}${old ? ' (written anew)' : ''}: "${clip.name}", ${made.length} ticks, ${made.loop}, ${keys} keys on ${new Set(made.tracks.map(({ bone }) => bone)).size} bones.${made.notes.map((note) => ` ${note}`).join('')}`);
		return { ...(old ? { ref: old.ref, clear: true } : { name }), length: made.length, loop: made.loop, tracks: made.tracks };
	});
	const without = opened.parts.filter((part) => part.joint === undefined && snapshot.bones.some(({ name }) => name === part.name)).map(({ name }) => name);
	await ctx.call('animation.write', { label: label ?? `Movements from ${basename(opened.path)}`, clips: change });
	return {
		text: [`${change.length} of ${mesh.clips.length} movements brought over:`, ...lines, ...(without.length ? [`These have no joint in the file and only go along with what they hang on: ${without.join(', ')}.`] : [])].join('\n'),
		next: 'Look at them (bb_motion for numbers, bb_look with an animation for frames). The file moved a soft skin, cubes are stiff: check that knees and neck do not come apart, and that the feet stand.',
	};
}
