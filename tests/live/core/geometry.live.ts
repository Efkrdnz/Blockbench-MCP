import { boneTransforms, cubeCorners, cubeTransform, faceCorners, FACES, faceToUv, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { snapshotSchema } from '@bbmcp/contract/schemas';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { openRig, type Rig } from '../harness/rig.ts';

/** The contract does geometry, UV and motion maths without Blockbench. Here Blockbench checks the results. */
let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

const snapshot = () => rig.bb.eval(() => { const s = { ...(window as any).__bbmcp.journal.current().shadow }; delete s.pixels; return s; }) as Promise<Snapshot>;
/** World position and UV of every vertex, per face, straight from the 3D view. */
const vertices = () =>
	rig.bb.eval(() => {
		(Project as any).model_3d.updateMatrixWorld(true);
		return Object.fromEntries(
			Cube.all.map((cube) => {
				const { position, uv } = cube.mesh.geometry.attributes;
				const { x, y, z } = (Canvas as any).scene.position;
				// three.js box order: +x, -x, +y, -y, +z, -z with four vertices each
				const faces = ['east', 'west', 'up', 'down', 'south', 'north'].map((face, f) => [
					face,
					[0, 1, 2, 3].map((i) => {
						const v = new THREE.Vector3().fromBufferAttribute(position, f * 4 + i).applyMatrix4(cube.mesh.matrixWorld);
						return { at: [v.x - x, v.y - y, v.z - z], uv: [uv.getX(f * 4 + i), uv.getY(f * 4 + i)] };
					}),
				]);
				return [cube.uuid, Object.fromEntries(faces)];
			}),
		);
	}) as Promise<Record<string, Record<string, { at: Vec3; uv: [number, number] }[]>>>;

async function compare() {
	const model = await snapshot();
	expect(snapshotSchema.safeParse(model).error).toBeUndefined();
	const real = await vertices();
	const bones = boneTransforms(model);
	for (const cube of model.cubes) {
		const transform = cubeTransform(model, cube, bones);
		const corners = cubeCorners(cube, transform);
		for (const face of FACES) {
			const seen = real[cube.uuid][face];
			const ours = faceCorners(cube, face, transform);
			for (const { at, uv } of seen) {
				const index = ours.findIndex((corner) => corner.every((v, i) => Math.abs(v - at[i]) < 1e-3));
				expect(index, `${cube.name} ${face}: Blockbench has a corner at ${at}, we have ${JSON.stringify(ours)} of ${JSON.stringify(corners)}`).toBeGreaterThanOrEqual(0);
				const [s, t] = [[0, 0], [1, 0], [1, 1], [0, 1]][index];
				const [u, v] = faceToUv(cube.faces[face], s, t);
				const expected = [u / model.project.uvWidth, 1 - v / model.project.uvHeight];
				expect(Math.abs(expected[0] - uv[0]) + Math.abs(expected[1] - uv[1]), `${cube.name} ${face} corner ${index}: uv ${uv}, ours ${expected}`).toBeLessThan(1e-3);
			}
		}
	}
}

test('bones, rotated cubes, inflate and box UV', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'geo', target: 'geckolib4.entity', texture_size: [64, 64] });
	await rig.tool('bb_build', {
		label: 'rig',
		bones: [
			{ name: 'a', pivot: [1, 6, 2], rotation: [20, -35, 10] },
			{ name: 'b', parent: 'a', pivot: [3, 12, -1], rotation: [-15, 40, 65] },
		],
		cubes: [
			{ name: 'plain', from: [-4, 0, -3], size: [8, 5, 6], uv: [3, 7] },
			{ name: 'in_a', bone: 'a', from: [-1, 6, 0], size: [3, 4, 5], uv: [20, 2], inflate: 0.25 },
			{ name: 'in_b', bone: 'b', from: [2, 12, -2], size: [2, 7, 3], rotation: [22.5, 30, -50], pivot: [2, 13, 1], uv: [0, 30] },
		],
	});
	await rig.user('Mirror', () => {
		Cube.all.find((c) => c.name === 'in_a')!.mirror_uv = true;
	});
	await rig.tool('bb_context');
	await compare();
});

test('java block: per-face UV with every rotation', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'block', target: 'java_block.1_21_1', texture_size: [16, 16] });
	await rig.tool('bb_build', { label: 'cubes', cubes: [0, 1, 2, 3].map((i) => ({ name: `turn${i}`, from: [i * 4, 0, 2], size: [3, 5, 7], rotation: [0, 0, i ? 22.5 : 0] as Vec3 })) });
	await rig.user('Faces', () => {
		Cube.all.forEach((cube, i) => {
			Object.values(cube.faces).forEach((face, f) => {
				face.uv = [1 + f, 2, 6 + f, 9 + i] as any;
				face.rotation = i * 90;
			});
		});
	});
	await rig.tool('bb_context');
	await compare();
});

test('sampled motion matches the keys, and leaves the timeline alone', async () => {
	await rig.tool('bb_project', { action: 'new', name: 'move', target: 'geckolib4.entity' });
	await rig.tool('bb_build', { label: 'rig', bones: [{ name: 'arm', pivot: [2, 10, 0], rotation: [0, 0, 5] }], cubes: [{ name: 'arm', bone: 'arm', from: [1, 2, -1], size: [2, 8, 2] }] });
	await rig.user('Clip', () => {
		const clip = new (window as any).Animation({ name: 'wave', length: 1, loop: 'loop' }).add(false);
		const arm = clip.getBoneAnimator(Group.all[0]);
		arm.addKeyframe({ channel: 'rotation', time: 0, data_points: [{ x: 0, y: 0, z: 0 }] });
		arm.addKeyframe({ channel: 'rotation', time: 0.5, data_points: [{ x: 40, y: 0, z: 0 }], easing: 'easeInQuad' });
		arm.addKeyframe({ channel: 'position', time: 0, data_points: [{ x: 0, y: 'query.anim_time * 2', z: 0 }] });
	});
	const context = await rig.tool('bb_context');
	expect(context.envelope.userEdits!.added[0]).toMatchObject({ kind: 'animation', note: '20 ticks, loop' });
	const motion = await rig.bb.eval(() => {
		const { journal } = (window as any).__bbmcp;
		return { clip: journal.current().shadow.animations[0], time: (Timeline as any).time };
	});
	expect(motion.clip.tracks.find((t: any) => t.channel === 'rotation').keys[1]).toMatchObject({ t: 10, v: [40, 0, 0], easing: 'easeInQuad' });
	expect(motion.clip.tracks.find((t: any) => t.channel === 'position').keys[0].v).toEqual([0, 'query.anim_time * 2', 0]);

	const before = await rig.bb.eval(() => [(Timeline as any).time, Group.all[0].mesh.rotation.x]);
	const { result } = await rig.plugin('core.motion', { animations: ['wave'] });
	const frames = result.motion[0].frames;
	expect(frames).toHaveLength(21);
	const arm = (t: number) => Object.values(frames[t].bones)[0] as any;
	// Bones at rest are left out. The rest pose of 5 degrees around z is part of every other frame.
	expect(frames[0].bones).toEqual({});
	// Half way in time, easeInQuad has done a quarter of the turn.
	expect(arm(5).rotation[0]).toBeCloseTo(10, 1);
	expect(arm(10).rotation).toEqual([40, 0, 5]);
	expect(arm(10).position[1]).toBeCloseTo(11, 2);
	expect(await rig.bb.eval(() => [(Timeline as any).time, Group.all[0].mesh.rotation.x])).toEqual(before);

	// The posed model from our maths against Blockbench's own posed mesh.
	const real = await rig.bb.eval(() => {
		const { Animation } = window as any;
		(Timeline as any).time = 0.35;
		(Animator as any).showDefaultPose(true);
		(Animator as any).stackAnimations([Animation.all[0]], false);
		(Project as any).model_3d.updateMatrixWorld(true);
		const point = new THREE.Vector3(-2 + 1, 2 - 10, -1).applyMatrix4(Group.all[0].mesh.matrixWorld).sub((Canvas as any).scene.position);
		(Animator as any).showDefaultPose();
		return point.toArray() as number[];
	});
	const model = await snapshot();
	const posed = boneTransforms(model, frames[7]).get(model.bones[0].ref)!;
	const ours = [0, 1, 2].map((r) => posed[r * 4] * 1 + posed[r * 4 + 1] * 2 + posed[r * 4 + 2] * -1 + posed[r * 4 + 3]);
	ours.forEach((v, i) => expect(v).toBeCloseTo(real[i], 2));
});
