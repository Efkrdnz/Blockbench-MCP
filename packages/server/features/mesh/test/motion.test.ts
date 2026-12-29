import { apply, boneTransforms, type Matrix, type MotionFrame, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { describe, expect, test } from 'vitest';
import { compact } from '../keys.ts';
import { bring, clipName } from '../motion.ts';
import { jointAt, openMesh } from '../open.ts';
import type { Clip, Mat4 } from '../source.ts';
import { bone, gecko } from '../../flat/test/help.ts';
import { free, meshOf, placed } from './make.ts';

const at = ([x, y, z]: Vec3, turn = 0): Mat4 => {
	const [c, s] = [Math.cos(turn), Math.sin(turn)];
	return Float64Array.from([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, x, y, z, 1]);
};
const times = (a: Mat4, b: Mat4): Mat4 => Float64Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k], 0));

/** A post with an arm on top, twice as large as the model will be. */
const HIP: Vec3 = [0, 0, 0], ELBOW: Vec3 = [0, 40, 0];
function arm(move: (seconds: number) => [Mat4, Mat4], length = 1) {
	const mesh = meshOf([{ from: [-4, 0, -4], to: [4, 40, 4] }, { from: [-3, 36, -40], to: [3, 42, 4] }]), count = mesh.position.length / 3;
	const joint = new Uint16Array(count * 4), weight = new Float32Array(count * 4), points = count / 2;
	for (let i = 0; i < count; i++) (joint[i * 4] = mesh.position[i * 3 + 1] >= 36 && (mesh.position[i * 3 + 2] < -4 || i >= points) ? 1 : 0), (weight[i * 4] = 1);
	const clip: Clip = { name: 'Arm_Walk', length, sample: move };
	Object.assign(mesh, { joints: [{ name: 'Post', parent: -1, rest: at(HIP) }, { name: 'Arm', parent: 0, rest: at(ELBOW) }], skin: { joint, weight }, clips: [clip] });
	const opened = openMesh('arm.glb', mesh, [], placed(21, { measure: 'height' }), { detail: 'standard', kind: 'entity', turning: free });
	const parts = opened.parts.map((part) => part.name);
	const model = gecko({ bones: [bone(1, 'post', { pivot: jointAt(opened.stage, 0) }), bone(2, 'arm', { pivot: jointAt(opened.stage, 1) })] });
	const snapshot: Snapshot = { ...model, bones: model.bones.map((b) => ({ ...b, parent: b.name === 'arm' ? model.bones[0].ref : null })) };
	return { opened, parts, snapshot, clip };
}
const valueAt = (keys: { t: number; v: unknown }[], t: number): Vec3 => {
	const after = keys.findIndex((key) => key.t >= t), b = keys[after < 0 ? keys.length - 1 : after], a = keys[Math.max(0, (after < 0 ? keys.length : after) - 1)], f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
	return (a.v as Vec3).map((v, k) => v + ((b.v as Vec3)[k] - v) * f) as Vec3;
};
/** Where the clip puts the bones, by the maths of the contract, not by ours. */
function pose(snapshot: Snapshot, made: ReturnType<typeof bring>, t: number): Map<string, Matrix> {
	const frame: MotionFrame = { t, bones: {} };
	for (const b of snapshot.bones) {
		const of = (channel: string, spare: Vec3) => { const track = made.tracks.find((one) => one.bone === b.ref && one.channel === channel); return track ? valueAt(track.keys, t) : spare; };
		const parent = snapshot.bones.find(({ ref }) => ref === b.parent)?.pivot ?? [0, 0, 0];
		frame.bones[b.ref] = { position: b.pivot.map((v, k) => v - parent[k] + of('position', [0, 0, 0])[k]) as Vec3, rotation: b.rotation.map((v, k) => v + of('rotation', [0, 0, 0])[k]) as Vec3, scale: [1, 1, 1] };
	}
	const bones = boneTransforms(snapshot, frame);
	return new Map(snapshot.bones.map((b) => [b.name, bones.get(b.ref)!]));
}

describe('movements', () => {
	test.each([[0.05, 0.25, 'as many keys as it takes'], [2, 2, 'few keys, two bones of 2 degrees at 28 px']])('the end of an arm goes where it goes in the file, %d degrees: within %d px', (off, near) => {
		const swing = (s: number) => Math.sin(s * 2 * Math.PI) * 0.7, lean = (s: number) => Math.sin(s * 2 * Math.PI) * 0.2;
		const { opened, parts, snapshot, clip } = arm((s) => { const post = at(HIP, lean(s)); return [post, times(post, at(ELBOW, swing(s)))]; });
		expect(parts.sort()).toEqual(['arm', 'post']);
		const made = bring(clip, opened, snapshot, off);
		expect([made.length, made.loop]).toEqual([20, 'loop']);
		for (const t of [0, 3, 5, 9, 15]) {
			const post = at(HIP, lean(t / 20)), now = times(times(post, at(ELBOW, swing(t / 20))), at([0, -40, 0]));
			const shift = opened.stage.matrix.subarray(12, 15), tip: Vec3 = [0, 19.5, -20], [x, y, z] = tip.map((v, k) => (v - shift[k]) * 2), wanted = [0, 1, 2].map((k) => (now[k] * x + now[4 + k] * y + now[8 + k] * z + now[12 + k]) / 2 + shift[k]);
			apply(pose(snapshot, made, t).get('arm')!, tip).forEach((v, k) => expect(Math.abs(v - wanted[k])).toBeLessThan(near));
		}
	});

	test('a walk that leaves the spot is kept on it, and the speed is told', () => {
		const { opened, snapshot, clip } = arm((s) => { const post = at([0, Math.sin(s * 12.566) * 2, -64 * s]); return [post, times(post, at(ELBOW))]; });
		const made = bring(clip, opened, snapshot);
		expect(made.notes.join()).toMatch(/32 px away.*0\.100 blocks per tick/);
		const track = made.tracks.find(({ channel }) => channel === 'position')!;
		expect(Math.max(...track.keys.map(({ v }) => Math.abs(v[2] as number)))).toBeLessThan(0.5);
		expect(Math.max(...track.keys.map(({ v }) => v[1] as number))).toBeGreaterThan(0.6);
	});

	test('what does not move gets no keys', () => {
		const { opened, snapshot, clip } = arm(() => [at(HIP), at(ELBOW)]);
		expect(bring(clip, opened, snapshot).tracks).toEqual([]);
	});
});

test('few keys: only where straight lines are not enough', () => {
	expect(compact(Array.from({ length: 21 }, (_, t): Vec3 => [t, 2 * t, 0]), 0.1)).toEqual([0, 20]);
	expect(compact(Array.from({ length: 21 }, (_, t): Vec3 => [t < 10 ? t : 20 - t, 0, 0]), 0.1)).toEqual([0, 10, 20]);
});
test('names as mods write them', () => {
	expect(['Armature|Walk', 'idleLoop', 'Bite Attack', '???'].map((name) => clipName(name, false))).toEqual(['move.walk', 'misc.idle_loop', 'attack.bite_attack', 'misc.clip']);
	expect(clipName('Take 001', true)).toBe('TAKE_001');
});
