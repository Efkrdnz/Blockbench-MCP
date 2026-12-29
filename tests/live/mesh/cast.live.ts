import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot } from '@bbmcp/contract';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { dog, meshOf, type Solid } from '../../../packages/server/features/mesh/test/make.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	writeFileSync(join(rig.folder, 'dog.ply'), ply(dog));
	writeFileSync(join(rig.folder, 'bird.ply'), ply(bird));
	writeFileSync(join(rig.folder, 'arm.gltf'), arm());
}, 60_000);
/** Blockbench 5.2.4 itself logs this whenever the last project is closed. */
afterAll(async () => {
	expect(rig.bb.errors.filter((text) => !/reading 'update'/.test(text))).toEqual([]);
	expect(rig.bb.dialogs).toEqual([]);
	await rig?.close();
});
beforeEach(() => rig.reset());

/** A small file of our own: corners with colours, y up. */
function ply(solids: Solid[]): string {
	const { position, color, index } = meshOf(solids), count = position.length / 3;
	const corners = Array.from({ length: count }, (_, i) => [...position.subarray(i * 3, i * 3 + 3), ...color!.subarray(i * 4, i * 4 + 3)].join(' '));
	const faces = Array.from({ length: index.length / 3 }, (_, t) => `3 ${index.subarray(t * 3, t * 3 + 3).join(' ')}`);
	return ['ply', 'format ascii 1.0', `element vertex ${count}`, 'property float x', 'property float y', 'property float z', 'property uchar red', 'property uchar green', 'property uchar blue', `element face ${faces.length}`, 'property list uchar int vertex_indices', 'end_header', ...corners, ...faces, ''].join('\n');
}
const bird: Solid[] = [
	{ from: [-3, 0, -6], to: [3, 6, 6], color: [150, 90, 40] },
	...[1, -1].map((side): Solid => ({ from: [0, 0, -4], to: [14, 0.08, 4], color: [60, 90, 200], bend: ([x, y, z]) => [side * (3 + x), 4 + y + x * 0.5, z] })),
];
/** A post and an arm that swings once, as glTF with its data inside. */
function arm(): string {
	const { position, index } = meshOf([{ from: [-2, 0, -2], to: [2, 16, 2] }, { from: [-1.5, 16, -14], to: [1.5, 19, 2] }]), count = position.length / 3;
	const joints = new Uint8Array(count * 4), weights = new Float32Array(count * 4);
	for (let i = 0; i < count; i++) (joints[i * 4] = i >= count / 2 && position[i * 3 + 1] >= 16 ? 1 : 0), (weights[i * 4] = 1);
	const inverse = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -16, 0, 1]);
	const s = Math.sin(0.4), c = Math.cos(0.4), times = Float32Array.from([0, 0.5, 1]), turns = Float32Array.from([0, 0, 0, 1, s, 0, 0, c, 0, 0, 0, 1]);
	const parts = [position, index, joints, weights, inverse, times, turns].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)), offsets = parts.map((_, i) => parts.slice(0, i).reduce((sum, p) => sum + p.length, 0));
	const view = (i: number, componentType: number, n: number, type: string, more = {}) => ({ bufferView: i, componentType, count: n, type, ...more });
	return JSON.stringify({
		asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }], skins: [{ joints: [1, 2], inverseBindMatrices: 4 }],
		nodes: [{ mesh: 0, skin: 0 }, { name: 'Post', children: [2] }, { name: 'Arm', translation: [0, 16, 0] }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 1 }] }],
		animations: [{ name: 'Wave', samplers: [{ input: 5, output: 6 }], channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }] }],
		buffers: [{ byteLength: parts.reduce((sum, p) => sum + p.length, 0), uri: `data:application/octet-stream;base64,${Buffer.concat(parts).toString('base64')}` }],
		bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: p.length })),
		accessors: [view(0, 5126, count, 'VEC3', { min: [-2, 0, -14], max: [2, 19, 2] }), view(1, 5125, index.length, 'SCALAR'), view(2, 5121, count, 'VEC4'), view(3, 5126, count, 'VEC4'), view(4, 5126, 2, 'MAT4'), view(5, 5126, 3, 'SCALAR', { min: [0], max: [1] }), view(6, 5126, 3, 'VEC4')],
	});
}

const start = async (target = 'geckolib4.entity', detail = 'standard') => {
	await rig.tool('bb_project', { action: 'new', name: 'copy', target });
	await rig.tool('bb_brief', { idea: 'copy of a file', detail });
};
const snapshot = async () => (await rig.plugin('core.snapshot', { pixels: true })).result.snapshot as Snapshot;
const steps = () => rig.bb.eval(() => Undo.index);
const undo = () => rig.bb.eval(() => Undo.undo());
const boxes = ({ cubes }: Snapshot) => cubes.map(({ from, to }) => to.map((v, k) => Math.round(v - from[k])).join('x')).sort();

test('a file becomes named bones and few cubes, one undo step for each call', async () => {
	await start();
	const opened = await rig.tool('bb_mesh', { action: 'open', path: 'dog.ply', size: 28, up: 'y', front: '-z' });
	expect(opened.text).toMatch(/PLY, \d+ triangles.*painted corners; the same left and right/);
	expect(opened.images).toHaveLength(1);
	expect((await snapshot()).cubes).toHaveLength(0);
	// The file calls nothing anything. Where the parts are gives them their first names, and it is said that those are guesses.
	expect(opened.text).toMatch(/names from where the parts are: body, .*front_leg.*\(correct them\)/);
	const legs = [...opened.text.matchAll(/^- (left_\w+_leg) on/gm)].map(([, name]) => name);
	expect(legs.sort()).toEqual(['left_front_leg', 'left_hind_leg']);
	const before = await steps();
	await rig.tool('bb_mesh', { action: 'parts', rename: { left_front_leg: 'left_foreleg' } });
	expect(await steps()).toBe(before);

	const { text, images } = await rig.tool('bb_cast', { what: 'shape' });
	expect(await steps()).toBe(before + 1);
	expect(images).toHaveLength(1);
	// From the front a little less than all: the legs stand half a pixel out of the body on purpose.
	const [front, left, top] = [...text.matchAll(/(front|left|top) (\d+)%/g)].map(([, , share]) => Number(share));
	expect(front).toBeGreaterThanOrEqual(80);
	expect(Math.min(left, top)).toBeGreaterThanOrEqual(90);
	const shaped = await snapshot();
	expect(shaped.bones.map(({ name }) => name)).toEqual(expect.arrayContaining(['left_foreleg', 'right_foreleg', 'left_hind_leg', 'right_hind_leg']));
	expect(boxes(shaped)).toContain('6x6x16');
	expect(shaped.cubes.length).toBeLessThanOrEqual(10);

	await rig.tool('bb_cast', { what: 'colour', ramp_names: ['fur', 'socks'] });
	expect(await steps()).toBe(before + 2);
	const painted = await snapshot();
	expect(painted.textures).toHaveLength(1);
	expect(painted.meta.palette!.ramps.map(({ name }) => name)).toEqual(['fur', 'socks']);
	const colours = new Set<string>(), data = await rig.bb.eval(() => { const [t] = Texture.all as any[]; return [...t.ctx.getImageData(0, 0, t.canvas.width, t.canvas.height).data] as number[]; });
	for (let i = 0; i < data.length; i += 4) if (data[i + 3]) colours.add(`#${data.slice(i, i + 3).map((v: number) => v.toString(16).padStart(2, '0')).join('')}`);
	expect([...colours].filter((hex) => !painted.meta.palette!.ramps.some(({ colors }) => colors.includes(hex)))).toEqual([]);

	await undo();
	expect((await snapshot()).textures).toHaveLength(0);
	await undo();
	expect((await snapshot()).cubes).toHaveLength(0);
});

test('called again it rebuilds in place: no second set of bones, and what the user added stays', async () => {
	await start();
	await rig.tool('bb_mesh', { action: 'open', path: 'dog.ply', size: 28, up: 'y', front: '-z' });
	await rig.tool('bb_cast', { what: 'shape' });
	const first = await snapshot();
	await rig.user('hat', () => void new Cube({ name: 'hat', from: [-2, 30, -2], to: [2, 32, 2] }).init().addTo(undefined as never));
	const [big] = first.bones;
	await rig.tool('bb_mesh', { action: 'parts', rename: { [big.name]: 'trunk' }, set: { trunk: { cubes: 1 } } });
	await rig.tool('bb_cast', { what: 'shape' });
	const second = await snapshot();
	expect(second.bones.filter(({ name }) => name === 'trunk')).toHaveLength(1);
	expect(second.bones.some(({ name }) => name === big.name)).toBe(false);
	expect(second.bones).toHaveLength(first.bones.length);
	// The same bone, so its animations stay.
	expect(second.bones.find(({ name }) => name === 'trunk')!.uuid).toBe(big.uuid);
	expect(second.cubes.some(({ name }) => name === 'hat')).toBe(true);
});

test('another session, or the same one after a restart, goes on where this one stopped', async () => {
	await start();
	await rig.tool('bb_mesh', { action: 'open', path: 'dog.ply', size: 28, up: 'y', front: '-z', rename: { body: 'trunk' } });
	const later = await rig.another('later');
	try {
		const { text } = await later.tool('bb_mesh', { action: 'parts' });
		expect(text).toMatch(/^- trunk \(root\)/m);
		await later.tool('bb_cast', { what: 'shape' });
		expect((await snapshot()).bones.some(({ name }) => name === 'trunk')).toBe(true);
	} finally {
		await later.close();
	}
});

test.each(['geckolib4.entity', 'vanilla_entity.1_21_1'])('%s: thin wings are planes with their picture, before and after the colours', async (target) => {
	await start(target);
	await rig.tool('bb_mesh', { action: 'open', path: 'bird.ply', size: 34, up: 'y', front: '-z' });
	await rig.tool('bb_cast', { what: 'shape' });
	const planes = (s: Snapshot) => s.cubes.filter(({ from, to }) => to.some((v, k) => v === from[k]));
	const shaped = await snapshot();
	expect(planes(shaped)).toHaveLength(2);
	expect(planes(shaped).every(({ rotation }) => Math.abs(Math.abs(rotation[2]) - 26.6) < 3)).toBe(true);
	const drawn = () => rig.bb.eval(() => Texture.all.reduce((sum: number, t: any) => sum + t.ctx.getImageData(0, 0, t.canvas.width, t.canvas.height).data.filter((v: number, i: number) => i % 4 === 3 && v > 0).length, 0));
	expect(await drawn()).toBeGreaterThan(80);
	const { text } = await rig.tool('bb_cast', { what: 'colour' });
	expect(text).toMatch(/blue \d+ px/);
	expect(planes(await snapshot())).toHaveLength(2);
	const check = await rig.tool('bb_review', {});
	expect(check.text).not.toMatch(/flicker|both sides/i);
});

test('blocks keep inside three blocks, with the angles they may have', async () => {
	await start('java_block.1_20_1', 'detailed');
	await rig.tool('bb_mesh', { action: 'open', path: 'bird.ply', size: 40, up: 'y', front: '-z' });
	await rig.tool('bb_cast', { what: 'shape' });
	await rig.tool('bb_cast', { what: 'colour' });
	for (const { from, to, rotation } of (await snapshot()).cubes) {
		expect(Math.min(...from)).toBeGreaterThanOrEqual(-16);
		expect(Math.max(...to)).toBeLessThanOrEqual(32);
		expect(rotation.filter((v) => v).length).toBeLessThanOrEqual(1);
		expect(rotation.every((v) => Math.abs(v) % 22.5 === 0)).toBe(true);
	}
	expect((await rig.attempt('bb_mesh', { action: 'open', path: 'bird.ply', size: 60 })).text).toMatch(/end at 48 px/);
});

test('movements come over as a clip, undone in one step, and a second time replace the first', async () => {
	await start();
	const { text } = await rig.tool('bb_mesh', { action: 'open', path: 'arm.gltf', size: 19, measure: 'height', front: '-z' });
	expect(text).toMatch(/skeleton of 2 joints; 1 movement: Wave 1 s/);
	await rig.tool('bb_cast', { what: 'shape' });
	const before = await steps();
	await rig.tool('bb_cast', { what: 'motion', clips: { Wave: 'misc.wave' } });
	expect(await steps()).toBe(before + 1);
	await rig.tool('bb_cast', { what: 'motion', clips: { Wave: 'misc.wave' } });
	const { animations, bones } = await snapshot();
	expect(animations.map(({ name, length, loop }) => [name, length, loop])).toEqual([['misc.wave', 20, 'loop']]);
	const [track] = animations[0].tracks;
	expect(bones.find(({ ref }) => ref === track.bone)!.name).toBe('arm');
	expect(Math.max(...track.keys.map(({ v }) => Math.abs(v[0] as number)))).toBeCloseTo(45.8, 0);
	expect(track.keys.length).toBeLessThanOrEqual(5);
	await undo();
	await undo();
	expect((await snapshot()).animations).toHaveLength(0);
	await rig.tool('bb_mesh', { action: 'open', path: 'dog.ply', size: 28 });
	expect((await rig.attempt('bb_cast', { what: 'motion' })).text).toMatch(/holds no movements.*bb_animate/s);
});

test('what is asked wrongly is said, and nothing changes', async () => {
	await start();
	expect((await rig.attempt('bb_cast', { what: 'shape' })).text).toMatch(/No 3D file is open/);
	expect((await rig.attempt('bb_mesh', { action: 'open', path: 'gone.glb' })).isError).toBe(true);
	await rig.tool('bb_mesh', { action: 'open', path: 'dog.ply', size: 28 });
	expect((await rig.attempt('bb_cast', { what: 'colour' })).text).toMatch(/no cubes to colour/);
	expect((await rig.attempt('bb_mesh', { action: 'parts', rename: { tusk: 'horn' } })).text).toMatch(/no part "tusk"/);
});
