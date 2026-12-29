import { mkdirSync, writeFileSync } from 'node:fs';
import type { Snapshot, Vec3 } from '@bbmcp/contract';
import type { FixtureName } from '@bbmcp/contract/fixtures';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { shape } from '../../../packages/server/features/modeling/test/help.ts';
import { openRig, type Rig } from '../harness/rig.ts';

let rig: Rig;
beforeAll(async () => {
	rig = await openRig();
	mkdirSync('.cache/modeling', { recursive: true });
});
afterAll(async () => {
	await rig?.close();
});
beforeEach(() => rig.reset());

const snapshot = () => rig.bb.eval(() => { const s = { ...(window as any).__bbmcp.journal.current().shadow }; delete s.pixels; return s; }) as Promise<Snapshot>;
/**
 * Blockbench's own save file plus history: what must be untouched after a refusal. The flat lists are sorted, because
 * undo puts restored parts at their end. The outliner holds the order that people see.
 */
const state = () => rig.bb.eval(() => ({ model: (({ elements, groups, ...rest }) => { const sorted = (list: any[]) => list?.sort((a, b) => (a.uuid < b.uuid ? -1 : 1)); return { ...rest, elements: sorted(elements), groups: sorted(groups) }; })(JSON.parse((Codecs as any).project.compile())), steps: (Undo as any).history.length, index: (Undo as any).index, open: !!(Undo as any).current_save }));
const model = async () => (await state()).model;
const ref = async (name: string, kind: 'bones' | 'cubes' = 'bones') => (await snapshot())[kind].find((n) => n.name === name)!.ref;
const fresh = (target = 'geckolib4.entity', name = 'model') => rig.tool('bb_project', { action: 'new', name, target, texture_size: [64, 64] });
const picture = async (name: string, args: Record<string, unknown>) => {
	const { data } = (await rig.tool('bb_look', args)).images[0];
	writeFileSync(`.cache/modeling/${name}.png`, data);
	return data;
};

const BOAR = {
	label: 'boar',
	bones: [
		{ name: 'root' }, { name: 'body', parent: 'root' }, { name: 'head', parent: 'body' }, { name: 'jaw', parent: 'head', joint: 'back' },
		{ name: 'left_ear', parent: 'head', mirror: true, rotation: [0, 0, 20] }, { name: 'left_front_leg', parent: 'body', mirror: true },
		{ name: 'left_back_leg', parent: 'body', mirror: true }, { name: 'tail', parent: 'body', rotation: [-30, 0, 0] },
	],
	cubes: [
		{ name: 'shoulders', bone: 'body', from: [-6, 7, -8], size: [12, 12, 9] },
		{ name: 'rump', bone: 'body', from: [-5, 7, 1], size: [10, 9, 9] },
		{ name: 'mane', bone: 'body', on: { cube: 'shoulders', side: 'top' }, size: [4, 3, 8] },
		{ name: 'skull', bone: 'head', on: { cube: 'shoulders', side: 'front', shift: [0, -1, 0] }, size: [8.4, 8, 7] },
		{ name: 'snout', bone: 'head', on: { cube: 'skull', side: 'front', shift: [0, -1.5, 0] }, size: [5, 4, 4] },
		{ name: 'jaw', bone: 'jaw', from: [-2, 6, -18], size: [4, 2, 8] },
		{ name: 'left_tusk', bone: 'jaw', from: [-3, 7, -18], size: [1, 4, 1], mirror: true },
		{ name: 'left_ear', bone: 'left_ear', from: [-6, 15, -10], size: [3, 1, 2] },
		{ name: 'left_front_leg', bone: 'left_front_leg', from: [-6, 0, -7], size: [4, 8, 4] },
		{ name: 'left_back_leg', bone: 'left_back_leg', from: [-5, 0, 5], size: [3, 8, 4] },
		{ name: 'tail', bone: 'tail', on: { cube: 'rump', side: 'back', shift: [0, 2, 0] }, size: [1, 1, 5] },
	],
};

test('a creature from one call: joints found, other side made, one undo step', async () => {
	await fresh();
	const empty = await model();
	const built = await rig.tool('bb_build', BOAR);
	expect(built.envelope.snapped).toMatchObject([{ field: 'size', asked: [8.4, 8, 7], got: [8, 8, 7] }]);
	const s = await snapshot();
	const pivots = Object.fromEntries(s.bones.map((b) => [b.name, b.pivot]));
	expect(pivots).toMatchObject({ root: [0, 0, 0], head: [0, 12, -8], jaw: [0, 8, -10], left_front_leg: [-4, 7.5, -5], right_front_leg: [4, 7.5, -5], tail: [0, 13.5, 10] });
	expect((await rig.tool('bb_measure', { what: 'joints' })).text).toContain('Every pivot sits where');
	expect((await rig.tool('bb_measure', { what: 'contact' })).text).toContain('hang together');
	expect((await rig.tool('bb_measure', { what: 'symmetry' })).text).toContain('0 pairs that differ, 0 parts on one side only');
	await picture('boar-front', { yaw: 35 });
	await picture('boar-side', { yaw: 90, pitch: 5 });
	const after = await model();
	expect((await state()).steps).toBe(1);
	await rig.tool('bb_undo');
	expect((await model()).outliner).toEqual(empty.outliner);
	expect((await snapshot()).cubes).toEqual([]);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(await model()).toEqual(after);
});

test('a fang, tusks and a tail are curves without gaps or flicker', async () => {
	await fresh('java_block.1_20_1', 'dagger');
	await rig.tool('bb_build', {
		label: 'dagger', cubes: [{ name: 'grip', from: [6.5, 0, 7], size: [3, 7, 2] }, { name: 'jaw', from: [4.5, 7, 5.5], size: [7, 3, 5] }],
		chain: [{ name: 'fang', at: [7.5, 9.5, 8], direction: 'top', toward: 'right', taper: 1, segments: [{ length: 5, width: 4, depth: 5 }, { length: 5, bend: 22.5 }, { length: 5, bend: 22.5, width: 2, depth: 3 }, { length: 5, bend: 22.5, width: 1, depth: 2 }] }],
	});
	const block = await snapshot();
	expect(block.cubes.map((c) => c.rotation[2])).toEqual([0, 0, 0, -22.5, -45, 22.5]);
	await picture('fang', { show: 'clay', views: ['back', 'back_left', 'front_right', 'left'] });

	await rig.reset();
	await fresh('geckolib4.entity', 'boar');
	const built = await rig.tool('bb_build', {
		...BOAR, cubes: BOAR.cubes.filter((c) => !/tusk|tail/.test(c.name)), bones: BOAR.bones.filter((b) => b.name !== 'tail'),
		chain: [
			{ name: 'left_tusk', bone: 'jaw', at: [-1.5, 7.2, -16], direction: [-2, 0.5, -1], toward: 'top', mirror: true, segments: [{ length: 3, width: 2 }, { length: 3, bend: 35 }, { length: 4, width: 1, bend: 35 }] },
			{ name: 'tail', bone: 'body', at: [0, 14, 9.5], direction: 'back', toward: 'bottom', bones: true, segments: [{ length: 5, width: 3, bend: -20 }, { length: 5, bend: 25 }, { length: 5, width: 2, bend: 25 }, { length: 4, bend: -30 }, { length: 4, width: 1, bend: -30 }] },
		],
	});
	expect(built.text).toContain('tail: 5 segments');
	expect(built.envelope.findings ?? []).toEqual([]);
	const s = await snapshot();
	expect(s.bones.filter((b) => /^tail/.test(b.name))).toHaveLength(5);
	expect(s.cubes.filter((c) => /tusk/.test(c.name))).toHaveLength(6);
	const chains = s.cubes.filter((c) => /tusk|tail/.test(c.name)).map((c) => c.ref);
	const seen = await rig.tool('bb_look', { show: 'clay', only: chains, views: ['left', 'front', 'top', 'back_left'] });
	expect(seen.text).not.toContain('same place');
	await picture('boar-chains', { show: 'clay', views: ['front_left', 'left', 'back_left', 'front'] });
	await picture('boar-tusk', { show: 'clay', focus: chains.filter((ref) => /left_tusk/.test(ref)), views: ['front', 'front_left', 'left', '45/50'] });
	await picture('boar-tail', { show: 'clay', focus: chains.filter((ref) => /tail/.test(ref)), views: ['left', 'back_left', 'back_right', 'top'] });
	const spec = JSON.parse((await rig.tool('bb_measure', { what: 'spec' })).text.split('\n').find((line) => line.startsWith('{'))!);
	await rig.tool('bb_undo');
	expect((await snapshot()).cubes).toEqual([]);
	await rig.tool('bb_build', spec);
	expect(shape(await snapshot())).toEqual(shape(s));
});

test('a blade is smooth on both sides, and Blockbench reads its sizes as whole', async () => {
	const whole = () => rig.bb.eval(() => Cube.all.every((cube) => (cube as any).size().every((side: number) => Math.floor(side) === Math.round(side)))) as Promise<boolean>;
	await fresh('java_block.1_20_1', 'dagger');
	const dagger = await rig.tool('bb_build', {
		label: 'dagger', cubes: [{ name: 'grip', from: [7, 2, 7], size: [2, 5, 3] }, { name: 'binding', from: [6.5, 7, 5], size: [3, 3, 6] }],
		chain: [{ name: 'fang', at: [8, 9, 8], direction: 'top', toward: 'front', blade: { length: 15, width: 5, bend: 67.5, lean: -22.5 } }],
	});
	expect(dagger.text).toContain('fang: 8 cubes');
	expect(dagger.envelope.findings ?? []).toEqual([]);
	await picture('blade-dagger', { show: 'silhouette', views: ['left', 'front_left'] });

	await rig.reset();
	await fresh('geckolib4.entity', 'boar');
	const tusks = { label: 'tusks', bones: [{ name: 'head' }], cubes: [{ name: 'snout', bone: 'head', from: [-4, 4, -6], size: [8, 6, 10] }], chain: [{ name: 'left_tusk', bone: 'head', at: [-3, 6, -4], direction: [-2, 0, -1], toward: 'top', mirror: true, blade: { length: 12, width: 3, thickness: 3, bend: 75 } }] };
	const built = await rig.tool('bb_build', tusks);
	expect(built.envelope.findings ?? []).toEqual([]);
	expect(await whole()).toBe(true);
	const before = await snapshot();
	const again = await rig.tool('bb_build', { ...tusks, replace: true, chain: [{ ...tusks.chain[0], blade: { ...tusks.chain[0].blade, length: 14 } }] });
	expect(again.text).toMatch(/Rebuilt in place: \d+ \([^)]*right_tusk_1[^]*New: none\. Removed, because this call does not list them: none\./);
	expect(again.envelope.changed!.removed).toEqual([]);
	expect((await snapshot()).cubes.map((c) => c.uuid).sort()).toEqual(before.cubes.map((c) => c.uuid).sort());
	expect(await whole()).toBe(true);
	await picture('blade-tusks', { show: 'clay', views: ['front', 'front_left'] });
});

test('both sides really look the same in Blockbench', async () => {
	await fresh();
	await rig.tool('bb_build', BOAR);
	// Every corner on screen has a partner on the other side.
	const corners = await rig.bb.eval(() => {
		(Project as any).model_3d.updateMatrixWorld(true);
		const { x, y, z } = (Canvas as any).scene.position;
		return Cube.all.flatMap((cube) => {
			const { position } = cube.mesh.geometry.attributes;
			return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(cube.mesh.matrixWorld).toArray().map((v: number, a: number) => v - [x, y, z][a]));
		});
	}) as Vec3[];
	const key = (v: number[]) => v.map((n) => (Math.round(n * 100) / 100 || 0).toFixed(2)).join();
	const all = new Set(corners.map(key));
	for (const [x, y, z] of corners) expect(all.has(key([-x, y, z])), `${x},${y},${z}`).toBe(true);
});

test('a mirrored leg wears the same picture, flipped', async () => {
	await rig.open('creature');
	const leg = await ref('left_back_leg');
	await rig.tool('bb_edit', { label: 'one leg', remove: [await ref('right_back_leg')] });
	const made = await rig.tool('bb_edit', { label: 'both legs', mirror: [{ ref: leg }] });
	expect(made.envelope.changed!.added.map((a) => a.ref.split('~')[0])).toEqual(['right_back_leg', 'right_back_leg']);
	// Only the two legs, seen from both sides and compared pixel by pixel.
	await rig.bb.eval(() => { for (const c of Cube.all) c.visibility = /back_leg/.test(c.name); (Canvas as any).updateVisibility(); });
	const flat = async (yaw: number) => {
		const { data } = (await rig.tool('bb_look', { yaw, pitch: 0, size: 128 })).images[0];
		return rig.bb.eval(async (source: string) => {
			const img = new Image();
			img.src = source;
			await img.decode();
			const c = document.createElement('canvas');
			[c.width, c.height] = [128, 128];
			const g = c.getContext('2d')!;
			g.drawImage(img, 0, 0);
			return [...g.getImageData(0, 0, 128, 128).data];
		}, `data:image/png;base64,${data.toString('base64')}`) as Promise<number[]>;
	};
	const left = await flat(90), right = await flat(-90);
	let seen = 0, wrong = 0;
	for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
		const a = (y * 128 + x) * 4, b = (y * 128 + 127 - x) * 4;
		if (left[a + 3] > 200) seen++;
		// Blockbench lights the two sides slightly differently, so colours get some room.
		if (Math.abs(left[a + 3] - right[b + 3]) > 60 || (left[a + 3] > 200 && [0, 1, 2].some((i) => Math.abs(left[a + i] - right[b + i]) > 24))) wrong++;
	}
	expect(seen).toBeGreaterThan(500);
	expect(wrong / seen).toBeLessThan(0.03);
	await picture('mirrored-legs', { yaw: 90, pitch: 0 });
});

test.each(['creature', 'block', 'item'] as FixtureName[])('%s: exported spec rebuilds the same model', async (name) => {
	await rig.open(name);
	const before = await snapshot();
	const text = (await rig.tool('bb_measure', { what: 'spec' })).text;
	const spec = JSON.parse(text.split('\n').find((line) => line.startsWith('{'))!);
	// Onto itself: nothing to do, no undo step.
	const again = await rig.tool('bb_build', { ...spec, replace: true });
	expect(again.text).toContain('nothing was changed');
	expect((await state()).steps).toBe(0);
	// Everything gone, then built again in the same project, textures still there.
	const tops = [...before.bones, ...before.cubes].filter((n) => !n.parent).map((n) => n.ref);
	await rig.tool('bb_edit', { label: 'clear', remove: tops });
	expect((await snapshot()).cubes).toEqual([]);
	await rig.tool('bb_build', spec);
	expect(shape(await snapshot())).toEqual(shape(before));
	// And in an empty project, where only the textures are missing.
	await fresh(before.meta.target);
	await rig.tool('bb_build', { ...spec, project: 'model' });
	expect(shape(await snapshot(), { textures: false })).toEqual(shape(before, { textures: false }));
});

test('refused calls leave no trace', async () => {
	await rig.open('creature');
	const before = await state();
	const leg = await ref('left_back_leg'), head = await ref('head'), torso = await ref('torso', 'cubes');
	const cube = { name: 'fang', from: [0, 0, 0], size: [1, 1, 1] };
	const bad: [string, object, string][] = [
		['bb_build', { cubes: [cube, { ...cube, name: 'torso' }] }, 'BAD_INPUT'],
		['bb_build', { cubes: [cube, { ...cube, name: 'claw', bone: 'nowhere' }] }, 'NOT_FOUND'],
		['bb_build', { cubes: [cube, { ...cube, name: 'claw', size: [0, 0, 1] }] }, 'BAD_INPUT'],
		['bb_build', { bones: [{ name: 'neck', parent: 'later' }, { name: 'later' }] }, 'NOT_FOUND'],
		['bb_edit', { change: [{ ref: torso, move: [0, 1, 0] }, { ref: head, size: [1, 1, 1] }] }, 'BAD_INPUT'],
		['bb_edit', { change: [{ ref: torso, move: [0, 1, 0] }], mirror: [{ ref: head }] }, 'BAD_INPUT'],
		['bb_edit', { remove: [leg], mirror: [{ ref: leg }] }, 'BAD_INPUT'],
		['bb_edit', { change: [{ ref: 'jaw', move: [0, 1, 0] }] }, 'AMBIGUOUS'],
	];
	for (const [tool, args, code] of bad) {
		const answer = await rig.attempt(tool, { label: 'x', ...args });
		expect(answer.envelope.error?.code, `${tool} ${JSON.stringify(args)}\n${answer.text}`).toBe(code);
		expect(answer.envelope.changed).toBeUndefined();
		expect(await state()).toEqual(before);
	}
	// Refused inside Blockbench, after the edit was already carried out there.
	await rig.bb.eval(() => (window as any).__bbmcp.setLocks([Group.all.find((g) => g.name === 'left_back_leg')!.uuid]));
	const locked = await state();
	for (const args of [{ change: [{ ref: torso, move: [0, 1, 0] }, { ref: leg, move: [0, 1, 0] }] }, { change: [{ ref: head, move: [0, 1, 0] }], remove: [leg] }, { mirror: [{ ref: await ref('right_back_leg') }], change: [{ ref: await ref('right_back_leg'), move: [0, 1, 0] }] }]) {
		const answer = await rig.attempt('bb_edit', { label: 'x', ...args });
		expect(answer.envelope.error?.code, answer.text).toBe('LOCKED');
		expect(await state()).toEqual(locked);
	}
});

test('a part the user moved is not overwritten, and the second try builds on it', async () => {
	await rig.open('creature');
	const head = await ref('head'), skull = await ref('skull', 'cubes');
	await rig.tool('bb_context');
	await rig.user('Move skull', () => { const c = Cube.all.find((c) => c.name === 'skull')!; c.from[1] += 1; c.to[1] += 1; });
	const before = await state();
	const refused = await rig.attempt('bb_edit', { label: 'x', change: [{ ref: head, move: [0, 0, -1] }] });
	expect(refused.envelope.error!.code).toBe('CONFLICT');
	expect(refused.envelope.userEdits!.changed[0].ref).toBe(skull);
	expect(await state()).toEqual(before);
	await rig.tool('bb_edit', { label: 'x', change: [{ ref: head, move: [0, 0, -1] }] });
	expect((await snapshot()).cubes.find((c) => c.name === 'skull')!.from).toEqual([-4, 8, -10]);
	// Something the user did elsewhere is reported and does not stand in the way.
	await rig.user('Move tail', () => { const c = Cube.all.find((c) => c.name === 'tail')!; c.from[1] += 1; c.to[1] += 1; });
	const fine = await rig.tool('bb_edit', { label: 'x', change: [{ ref: skull, inflate: 0.25 }] });
	expect(fine.envelope.userEdits!.changed).toHaveLength(1);
});

test('every kind of edit is one step, and undo and redo restore the file exactly', async () => {
	await rig.open('creature');
	const handles = async () => ({ leg: await ref('left_front_leg'), other: await ref('right_front_leg'), tail: await ref('tail'), body: await ref('body'), torso: await ref('torso', 'cubes'), eye: await ref('left_eye', 'cubes'), skull: await ref('skull', 'cubes') });
	const h = await handles();
	const calls: object[] = [
		{ change: [{ ref: h.torso, size: [12, 6, 11] }, { ref: h.eye, rotation: [0, 10, 0], name: 'left_eyeball' }] },
		{ change: [{ ref: h.leg, move: [0, 0, -1], joint: 'auto' }], mirror: [{ ref: h.leg }] },
		{ copy: [{ ref: h.tail, name: 'tail_tip', parent: h.tail, move: [0, 0, 5] }] },
		{ change: [{ ref: h.tail, parent: null, index: 0 }, { ref: h.skull, index: 0 }] },
		{ remove: [h.other], mirror: [{ ref: h.leg }] },
		{ remove: [h.body] },
	];
	for (const call of calls) {
		const before = await state();
		const animations = (await snapshot()).animations;
		const done = await rig.attempt('bb_edit', { label: 'step', ...call });
		expect(done.isError, done.text).toBe(false);
		const after = await state();
		expect(after.index).toBe(before.index + 1);
		await rig.tool('bb_undo');
		expect((await model()).elements, JSON.stringify(call)).toEqual(before.model.elements);
		expect((await model()).outliner, JSON.stringify(call)).toEqual(before.model.outliner);
		expect((await snapshot()).animations, JSON.stringify(call)).toEqual(animations);
		await rig.tool('bb_undo', { direction: 'redo' });
		expect((await model()).elements).toEqual(after.model.elements);
		expect((await model()).outliner).toEqual(after.model.outliner);
		await rig.tool('bb_undo');
	}
});

test('rebuilding a part keeps its animation and its texture', async () => {
	await rig.open('creature');
	const before = await snapshot();
	await rig.tool('bb_build', { label: 'new head', replace: true, bones: [{ name: 'head', pivot: [0, 9, -4] }], cubes: [{ name: 'skull', bone: 'head', from: [-3, 7, -9], size: [6, 6, 6], uv: [0, 17] }] });
	const after = await snapshot();
	expect(after.animations).toEqual(before.animations);
	expect(after.bones.find((b) => b.name === 'head')!.uuid).toBe(before.bones.find((b) => b.name === 'head')!.uuid);
	expect(after.cubes.map((c) => c.name)).not.toContain('left_eye');
	expect(after.cubes.find((c) => c.name === 'skull')!.faces.north.texture).toBe(before.textures[0].ref);
	expect(after.bones.map((b) => b.name)).toContain('jaw');
});

test('locators travel with their bone', async () => {
	await fresh();
	await rig.tool('bb_build', { label: 'arm', bones: [{ name: 'left_arm' }], cubes: [{ name: 'left_arm', bone: 'left_arm', from: [-3, 0, 0], size: [2, 8, 2] }] });
	await rig.user('Locator', () => void new (window as any).Locator({ name: 'hand', position: [-2, 0, 1] }).addTo(Group.all[0]).init());
	await rig.tool('bb_context');
	await rig.tool('bb_edit', { label: 'up', change: [{ ref: await ref('left_arm'), move: [0, 3, 0] }] });
	expect((await snapshot()).others[0].position).toEqual([-2, 3, 1]);
	const mirrored = await rig.tool('bb_edit', { label: 'other', mirror: [{ ref: await ref('left_arm') }] });
	expect(mirrored.text).toContain('hand (locator, not mirrored)');
	expect((await rig.tool('bb_measure', { what: 'spec' })).text).toContain('Not included');
	await rig.tool('bb_undo');
	await rig.tool('bb_undo');
	expect((await snapshot()).others[0].position).toEqual([-2, 0, 1]);
});

test('block models stay inside what 1.20.1 can load', async () => {
	await fresh('java_block.1_20_1');
	const built = await rig.tool('bb_build', { label: 'lamp', cubes: [{ name: 'foot', from: [4, 0, 4], size: [8, 2, 8] }, { name: 'post', on: { cube: 'foot', side: 'top' }, size: [2, 9, 2] }, { name: 'brace', from: [9, 2, 7], size: [1, 6, 2], rotation: [0, 0, 20] }] });
	expect(built.envelope.snapped).toMatchObject([{ field: 'rotation', got: [0, 0, 22.5] }]);
	const before = await state();
	for (const cube of [{ name: 'a_beam', from: [30, 0, 0], size: [8, 1, 1] }, { name: 'a_beam', from: [0, 0, 0], size: [8, 1, 1], rotation: [0, 45, 45] }]) {
		expect((await rig.attempt('bb_build', { label: 'x', cubes: [cube] })).envelope.error!.code).toBe('TARGET_LIMIT');
	}
	expect((await rig.attempt('bb_edit', { label: 'x', change: [{ ref: 'post', move: [0, 30, 0] }] })).envelope.error!.code).toBe('TARGET_LIMIT');
	expect(await state()).toEqual(before);
	await picture('lamp', { yaw: 30 });
});

test.each(['vanilla_entity.1_20_1', 'vanilla_entity.1_21_1', 'geckolib4.block', 'geckolib4.item', 'geckolib4.armor'])('the same call works for %s', async (target) => {
	await fresh(target);
	await rig.tool('bb_build', BOAR);
	const before = await snapshot();
	expect(before.cubes).toHaveLength(15);
	expect(before.bones.find((b) => b.name === 'right_front_leg')!.pivot).toEqual([4, 7.5, -5]);
	const spec = JSON.parse((await rig.tool('bb_measure', { what: 'spec' })).text.split('\n').find((line) => line.startsWith('{'))!);
	await rig.tool('bb_undo');
	await rig.tool('bb_build', spec);
	expect(shape(await snapshot())).toEqual(shape(before));
});

test('detail: rows, borders and rings arrive as planned, and the level in the brief moves the checks', async () => {
	await fresh();
	const brief = await rig.tool('bb_brief', { idea: 'An old boar in plates', detail: 'showpiece', stage: 'form' });
	expect(brief.text).toMatch(/Detail showpiece[^]*above 220/);
	const empty = await model();
	const built = await rig.tool('bb_build', {
		label: 'plated leg',
		bones: [{ name: 'body' }],
		cubes: [
			{ name: 'torso', bone: 'body', from: [-6, 12, -8], size: [12, 10, 16] },
			{ name: 'spine', bone: 'body', on: { cube: 'torso', side: 'top', shift: [0, -1, 0] }, size: [2, 4, 3], rotation: [-30, 0, 0], repeat: { count: 4, step: [0, 0, 2.5], longer: [1, 3, 2, 0] } },
			{ name: 'left_plate', bone: 'left_shoulder', on: { cube: 'left_shoulder', side: 'left', shift: [1, 2, 0] }, size: [3, 5, 9], mirror: true },
			{ name: 'halo', bone: 'body', from: [-2.5, 23, 7], size: [5, 2, 2], repeat: { count: 8, around: { center: [0, 18, 8], axis: 'z' } } },
		],
		chain: [{ name: 'left_leg', bone: 'body', at: [-5, 17, -4], direction: 'bottom', toward: 'back', edge: 'center', bones: true, mirror: true, segments: [{ name: 'left_shoulder', length: 9, width: 5, depth: 7, bend: 15 }, { name: 'left_shin', length: 9, width: 4, depth: 4, bend: -20 }] }],
		trim: [{ name: 'left_rim', cube: 'left_plate', side: 'left', edges: ['bottom', 'front', 'back'], mirror: true }],
	});
	expect(built.envelope.ok).toBe(true);
	const s = await snapshot(), all = (word: RegExp) => s.cubes.filter((c) => word.test(c.name));
	expect([all(/^spine_/), all(/^halo_/), all(/_rim_/), all(/_plate$/)].map((list) => list.length)).toEqual([4, 8, 6, 2]);
	expect((await rig.tool('bb_review', { rules: ['geo.zfight', 'geo.floating', 'geo.thin_limb', 'geo.slab_limb'], notes: false })).text).toContain('0 errors, 0 tells');
	await picture('detail', { yaw: 40, show: 'clay' });
	const after = await model();
	await rig.tool('bb_undo');
	expect(await model()).toEqual(empty);
	await rig.tool('bb_undo', { direction: 'redo' });
	expect(await model()).toEqual(after);
	// Sixty small plates: nothing to say for a showpiece, a question for a model without such a wish.
	const scales = { label: 'scales', cubes: Array.from({ length: 60 }, (_, i) => ({ name: `scale_${i}`, bone: 'body', from: [-6 + (i % 6) * 2, 22, -8 + Math.floor(i / 6) * 1.5], size: [2, 1 + (i % 3), 1] })) };
	expect((await rig.tool('bb_build', scales)).text).not.toContain('geo.budget');
	await rig.tool('bb_brief', { detail: 'standard' });
	expect((await rig.tool('bb_review', { rules: ['geo.budget'] })).text).toMatch(/geo.budget[^]*detail: "detailed"/);
});

test('200 cubes: building, editing, mirroring and measuring stay quick', async () => {
	await fresh();
	const cubes = Array.from({ length: 100 }, (_, i) => ({ name: `left_scale_${i}`, bone: 'left_side', from: [-2 * (1 + (i % 5)), 2 * Math.floor(i / 25), 2 * (Math.floor(i / 5) % 5)], size: [2, 2, 2] }));
	const times: Record<string, number> = {};
	const timed = async (name: string, tool: string, args: object) => {
		const start = performance.now();
		const answer = await rig.tool(tool, args as Record<string, unknown>);
		times[name] = Math.round(performance.now() - start);
		return answer;
	};
	await timed('build', 'bb_build', { label: 'scales', bones: [{ name: 'left_side', mirror: true }], cubes });
	expect((await snapshot()).cubes).toHaveLength(200);
	const side = await ref('left_side');
	await timed('edit one', 'bb_edit', { label: 'x', change: [{ ref: await ref('left_scale_7', 'cubes'), size: [2, 3, 2] }] });
	await timed('mirror 100', 'bb_edit', { label: 'x', change: [{ ref: side, move: [0, 1, 0] }], mirror: [{ ref: side }] });
	for (const what of ['proportions', 'joints', 'contact', 'symmetry', 'spec']) await timed(what, 'bb_measure', { what });
	await timed('undo', 'bb_undo', {});
	writeFileSync('.cache/modeling/200-cubes-ms.json', JSON.stringify(times));
	expect(times.build).toBeLessThan(5000);
	for (const [name, ms] of Object.entries(times)) if (name !== 'build') expect(ms, name).toBeLessThan(2500);
	// Long specs come in parts; built in order they give the model again.
	const before = await snapshot();
	const parts: object[] = [];
	for (let part = 1; ; part++) {
		const { text } = await rig.tool('bb_measure', { what: 'spec', part });
		parts.push(JSON.parse(text.split('\n').find((line) => line.startsWith('{'))!));
		if (!text.includes('Next: bb_measure')) break;
	}
	expect(parts.length).toBeGreaterThan(2);
	await fresh('geckolib4.entity', 'copy');
	for (const part of parts) await rig.tool('bb_build', { ...part, project: 'copy' });
	expect(shape(await snapshot())).toEqual(shape(before));
});

test('nothing opened a dialog or threw behind our back', () => {
	expect(rig.bb.dialogs).toEqual([]);
	// Closing the last tab, as `rig.reset` does, makes Blockbench's own start screen complain.
	expect(rig.bb.errors.filter((e: string) => !/reading 'update'|failed to get about/.test(e))).toEqual([]);
});
