import { cubeCorners, cubeTransform, FACES, faceToUv, type CubeFaceData, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { fixture } from '@bbmcp/contract/fixtures';
import { review } from '@bbmcp/quality';
import { expect, test } from 'vitest';
import { bone, cube } from '../../../../contract/fixtures/build.ts';
import type { FaceFields } from '../../../../plugin/features/modeling/wire.ts';
import { fakeRunner, reply } from '../../../core/testing.ts';
import { TOPICS } from '../../guide/topics.ts';
import feature from '../index.ts';
import { contact, joints, proportions, separation, symmetry } from '../measure.ts';
import { acrossFace, mirrorFace } from '../mirror.ts';
import { plainName, sided } from '../names.ts';
import { RULER } from '../ruler.ts';
import { Snaps } from '../snap.ts';
import { z } from '../../../core/api.ts';
import { editInput } from '../schema.ts';
import { exportSpec } from '../spec.ts';
import { applied, block, build, edit, get, mob, shape } from './help.ts';

test('names know their side', () => {
	const twins: Record<string, string | null> = {
		left_arm: 'right_arm', right_front_leg: 'left_front_leg', LeftArm: 'RightArm', rightWing: 'leftWing', arm_l: 'arm_r', EYE_R: 'EYE_L', 'horn.left': 'horn.right', toe_left_2: 'toe_right_2',
		upperLeftArm: 'upperRightArm', body: null, tail: null, bright: null, collar: null, lid: null, cleft: null, leftover: null, wheel_rim: null,
	};
	for (const [name, twin] of Object.entries(twins)) expect(sided(name).twin, name).toBe(twin);
	expect(sided('left_arm').key).toBe(sided('right_arm').key);
	const snaps = new Snaps();
	const names = { 'two words': 'two_words', '3d': '_3d', 'a~b': 'a_b', 'sağ diş': 'sag_dis', box: 'box', left_ear: 'left_ear' };
	for (const [name, plain] of Object.entries(names)) expect(plainName('cube', name, snaps)).toBe(plain);
	expect(snaps.list).toHaveLength(4);
	expect(() => plainName('cube', ' ~ ', snaps)).toThrow(/cannot be the name/);
});

test('an odd name costs a rename at most, never the call', () => {
	const { after, snaps } = build(mob(), { label: 'x', bones: [{ name: 'box' }, { name: 'the lid', parent: 'box' }], cubes: [{ name: 'cube_1', bone: 'the lid', from: [0, 8, 0], size: [4, 1, 4] }, { name: 'box', bone: 'box', from: [0, 0, 0], size: [4, 8, 4] }] });
	expect(get(after, 'cubes', 'cube_1').parent).toBe(get(after, 'bones', 'the_lid').ref);
	expect(snaps.list).toMatchObject([{ field: 'name', asked: 'the lid', got: 'the_lid' }]);
	expect(review(after).findings.map((f) => f.message)).toEqual(['1 part without a real name: cube_1.']);
});

const zombie = {
	label: 'zombie',
	bones: [{ name: 'body' }, { name: 'head', parent: 'body' }, { name: 'left_arm', parent: 'body', mirror: true }, { name: 'left_leg', parent: 'body', mirror: true }],
	cubes: [
		{ name: 'torso', bone: 'body', from: [-4, 12, -2], size: [8, 12, 4] },
		{ name: 'skull', bone: 'head', on: { cube: 'torso', side: 'top' }, size: [8, 8, 8] },
		{ name: 'left_arm', bone: 'left_arm', from: [-8, 12, -2], size: [4, 12, 4] },
		{ name: 'left_leg', bone: 'left_leg', from: [-4, 0, -2], size: [4, 12, 4] },
	],
} as Parameters<typeof build>[1];

test('joints land where vanilla has them', () => {
	const { after, text } = build(mob(), zombie);
	const pivot = (name: string) => get(after, 'bones', name).pivot;
	expect(pivot('head')).toEqual([0, 24, 0]);
	expect(pivot('left_arm')).toEqual([-5, 22, 0]);
	expect(pivot('right_arm')).toEqual([5, 22, 0]);
	expect(pivot('left_leg')).toEqual([-2, 12, 0]);
	expect(text).toContain('upper end, where it meets torso');
	expect(joints(after, null)).toContain('Every pivot sits where');
	const broken = edit(after, { label: 'x', change: [{ ref: 'left_arm', pivot: [0, 0, 0] }].map((c) => ({ ...c, ref: get(after, 'bones', 'left_arm').ref })) as never }).after;
	expect(joints(broken, null)).toMatch(/left_arm~\w+: pivot 0,0,0 is [\d.]+ px away from where it meets torso. Suggested: -5,22,0/);
});

test('a jaw is a question, and naming the edge answers it', () => {
	const parts = (joint?: 'back') => ({
		label: 'head', bones: [{ name: 'head' }, { name: 'jaw', parent: 'head', joint }],
		cubes: [{ name: 'skull', bone: 'head', from: [-4, 7, -9], size: [8, 5, 6] }, { name: 'jaw', bone: 'jaw', from: [-4, 5, -9], size: [8, 2, 6] }],
	}) as Parameters<typeof build>[1];
	expect(build(mob(), parts()).text).toContain('jaw: it lies flat on skull');
	const { after, text } = build(mob(), parts('back'));
	expect(get(after, 'bones', 'jaw').pivot).toEqual([0, 7, -3]);
	expect(text).not.toContain('lies flat');
});

test('a leg inside the wrong bone turns where it touches, and the answer says where it belongs', () => {
	const { after, text } = build(mob(), {
		label: 'boar', bones: [{ name: 'body' }, { name: 'chest', parent: 'body' }, { name: 'left_front_leg', parent: 'body', mirror: true }, { name: 'left_hind_leg', parent: 'body', mirror: true }, { name: 'tail', parent: 'body' }],
		cubes: [
			{ name: 'rump', bone: 'body', size: [12, 12, 14], from: [-6, 8, 3], rotation: [7.5, 0, 0], pivot: [0, 14, 3] }, { name: 'chest', bone: 'chest', size: [16, 15, 13], from: [-8, 8, -9] },
			{ name: 'left_front_leg', bone: 'left_front_leg', size: [5, 8, 6], from: [-7, 4, -8] }, { name: 'left_hind_leg', bone: 'left_hind_leg', size: [4, 9, 7], from: [-6.5, 5, 8] }, { name: 'tail', bone: 'tail', size: [1, 6, 1], from: [-0.5, 12, 17] },
		],
	});
	expect(get(after, 'bones', 'left_front_leg').pivot).toEqual([-4.5, 10, -5]);
	expect(text).toContain('left_front_leg touches chest, not body');
	expect(text).toContain('parent: "chest"');
	expect(text).not.toContain('apart');
	// A tail hangs from its upper end.
	expect(get(after, 'bones', 'tail').pivot[1]).toBeGreaterThan(16);
	expect(joints(after, null)).toMatch(/Every pivot sits[^]*left_front_leg, right_front_leg touch chest, not body/);
	const home = edit(after, { label: 'x', change: ['left_front_leg', 'right_front_leg'].map((name) => ({ ref: get(after, 'bones', name).ref, parent: get(after, 'bones', 'chest').ref })) }).after;
	expect(joints(home, null)).not.toContain('touch chest');
});

test('a body does not hang on its arm, and parts in the air are called out', () => {
	const { after, text } = build(mob(), { ...zombie, bones: [{ name: 'root' }, ...zombie.bones!.map((b) => ({ ...b, parent: 'root' })), { name: 'wisp', parent: 'root' }], cubes: [...zombie.cubes!, { name: 'wisp', bone: 'wisp', from: [-1, 40, -1], size: [2, 2, 2] }] });
	expect(get(after, 'bones', 'root').pivot).toEqual([0, 0, 0]);
	expect(get(after, 'bones', 'body').pivot).toEqual([0, 12, 0]);
	expect(get(after, 'bones', 'left_arm').pivot).toEqual([-5, 22, 0]);
	expect(contact(after, [])).toMatch(/2 separate pieces[^]*wisp/);
	expect(text).toContain('wisp');
});

test('numbers are snapped and every snap is reported', () => {
	const { after, snaps } = build(mob(), { label: 'x', cubes: [{ name: 'snout', from: [-2.3, 1.02, 0], size: [4.6, 3, 0.4], rotation: [17.3, 0, 0] }, { name: 'fin', from: [0, 0, 0], size: [0, 4, 4] }] });
	const snout = get(after, 'cubes', 'snout');
	// 4.6 becomes 5 around the same middle. A turned cube lies between the pixels anyway, so its place counts to a tenth.
	expect([snout.from, snout.to]).toEqual([[-2.5, 1, -0.3], [2.5, 4, 0.7]]);
	expect(get(build(mob(), { label: 'x', cubes: [{ name: 'snout', from: [-2.3, 1.02, 0], size: [4.6, 3, 0.4] }] }).after, 'cubes', 'snout').from).toEqual([-2.5, 1, -0.5]);
	expect(snout.rotation).toEqual([17.5, 0, 0]);
	expect(snaps.list.map((s) => s.field).sort()).toEqual(['from', 'rotation', 'size']);
	expect(get(after, 'cubes', 'fin').to).toEqual([0, 4, 4]);
	expect(build(mob(), { label: 'x', cubes: [{ name: 'snout', from: [-2.5, 1, 0], size: [5, 3, 1] }] }).snaps.list).toEqual([]);
	const raw = build(mob(), { label: 'x', exact: true, cubes: [{ name: 'cube', from: [-2.3, 1.02, 0], size: [4.6, 3, 0.4], rotation: [17.3, 0, 0] }] });
	expect(raw.snaps.list).toEqual([]);
	raw.after.cubes[0].from.forEach((v, i) => expect(v).toBeCloseTo([-2.3, 1.02, 0][i], 3));
});

test('block models: angles, axes and the box are checked before anything happens', () => {
	const one = (extra: object) => () => build(block(), { label: 'x', cubes: [{ name: 'brace', from: [4, 0, 4], size: [2, 9, 2], ...extra }] });
	expect(one({ rotation: [0, 0, 20] })().after.cubes[0].rotation).toEqual([0, 0, 22.5]);
	expect(one({ rotation: [0, 0, 20] })().snaps.list[0]).toMatchObject({ field: 'rotation', got: [0, 0, 22.5] });
	expect(one({ rotation: [0, 0, 90] })).toThrow(/turned by 90/);
	expect(one({ rotation: [22.5, 0, 22.5] })).toThrow(/2 axes/);
	expect(one({ from: [-20, 0, 0] })).toThrow(/ends at -16 and 32/);
	expect(one({ size: [40, 9, 2] })).toThrow(/ends at/);
	expect(() => build(block(), { label: 'x', bones: [{ name: 'lid', rotation: [22.5, 0, 0] }] })).toThrow(/only folders/);
	// One texture pixel per model pixel from the start.
	expect(one({})().after.cubes[0].faces.north.uv).toEqual([0, 0, 2, 9]);
	expect(one({})().after.cubes[0].faces.up.uv).toEqual([0, 0, 2, 2]);
});

test('bad plans are refused as a whole', () => {
	const m = build(mob(), zombie).after;
	const torso = { name: 'torso', from: [0, 0, 0] as Vec3, size: [1, 1, 1] as Vec3 };
	expect(() => build(m, { label: 'x', cubes: [torso] })).toThrow(/already is a cube/);
	expect(() => build(m, { label: 'x', bones: [{ name: 'head' }] })).toThrow(/already is a bone/);
	expect(() => build(m, { label: 'x', cubes: [{ ...torso, name: 'a' }, { ...torso, name: 'a' }] })).toThrow(/already is a cube a/);
	expect(() => build(m, { label: 'x', cubes: [{ name: 'hat', size: [1, 1, 1] }] })).toThrow(/either/);
	expect(() => build(m, { label: 'x', cubes: [{ ...torso, name: 'line', size: [0, 0, 3] }] })).toThrow(/no area/);
	expect(() => build(m, { label: 'x', cubes: [{ ...torso, name: 'hat', size: [-1, 2, 3] }] })).toThrow(/negative/);
	expect(() => build(m, { label: 'x' })).toThrow(/Nothing to build/);
	expect(() => build(m, { label: 'x', cubes: [{ ...torso, name: 'hat', bone: 'neck' }] })).toThrow(/No bone matches/);
	expect(() => edit(m, { label: 'x', mirror: [{ ref: get(m, 'bones', 'body').ref }] })).toThrow(/sits in the middle[^]*/);
	expect(() => edit(m, { label: 'x', change: [{ ref: get(m, 'bones', 'body').ref, parent: get(m, 'bones', 'head').ref }] })).toThrow(/inside itself/);
	expect(() => edit(m, { label: 'x', change: [{ ref: get(m, 'bones', 'body').ref, size: [1, 1, 1] }] })).toThrow(/is a bone/);
	expect(() => edit(m, { label: 'x', change: [{ ref: 'torso', name: 'skull' }] })).toThrow(/already is/);
});

test('swapped sides are noticed', () => {
	expect(build(mob(), { label: 'x', cubes: [{ name: 'left_ear', from: [3, 0, 0], size: [1, 2, 1] }] }).text).toContain('left_ear is at +x');
	expect(build(mob(), zombie).text).not.toContain('swapped');
});

test('a mirrored face shows the mirrored picture, whatever its rotation', () => {
	for (const rotation of [0, 90, 180, 270] as const) {
		const face: FaceFields = { uv: [3, 5, 11, 9], texture: false, rotation, cullface: 'east', tint: -1 };
		const twin = mirrorFace(face);
		for (const [s, t] of [[0, 0], [0.25, 0.5], [1, 0], [0.75, 1]]) {
			const a = faceToUv(face as unknown as CubeFaceData, s, t), b = faceToUv(twin as unknown as CubeFaceData, 1 - s, t);
			expect(b, `rotation ${rotation} at ${s},${t}`).toEqual(a);
		}
		expect(twin.cullface).toBe('west');
	}
	expect(FACES.map(acrossFace)).toEqual(['north', 'west', 'south', 'east', 'up', 'down']);
});

test('mirroring moves every corner to the other side, turned bones and cubes included', () => {
	const { after } = build(mob(), {
		label: 'wing', bones: [{ name: 'body', rotation: [10, 0, 0] }, { name: 'left_wing', parent: 'body', mirror: true, rotation: [15, -30, 40] }, { name: 'left_tip', parent: 'left_wing', rotation: [0, 0, -20] }],
		cubes: [
			{ name: 'torso', bone: 'body', from: [-3, 0, -3], size: [6, 6, 6] },
			{ name: 'arm', bone: 'left_wing', from: [-9, 4, 0], size: [6, 1, 3], rotation: [0, 22.5, 10] },
			{ name: 'tip', bone: 'left_tip', from: [-14, 4, 0], size: [5, 1, 2], pivot: [-9, 4, 1], rotation: [5, 0, 30], inflate: 0.25 },
		],
	});
	const corners = (s: Snapshot, name: string) => cubeCorners(get(s, 'cubes', name), cubeTransform(s, get(s, 'cubes', name)));
	for (const part of ['arm', 'tip']) {
		const left = corners(after, `left_${part}`), right = corners(after, `right_${part}`);
		for (const [x, y, z] of left) expect(right.some((c) => Math.hypot(c[0] + x, c[1] - y, c[2] - z) < 1e-3), `${part} ${x},${y},${z}`).toBe(true);
	}
	expect(get(after, 'cubes', 'right_arm').mirrorUv).toBe(true);
	expect(get(after, 'bones', 'right_tip').parent).toBe(get(after, 'bones', 'right_wing').ref);
	expect(symmetry(after)).toContain('0 pairs that differ, 0 parts on one side only');
});

test('mirroring again keeps what only the other side has', () => {
	let m = build(mob(), zombie).after;
	const ref = (kind: 'bones' | 'cubes', name: string) => get(m, kind, name).ref;
	m = build(m, { label: 'pad', cubes: [{ name: 'shoulder_pad', bone: ref('bones', 'right_arm'), from: [4, 22, -3], size: [5, 3, 6] }] }).after;
	expect(symmetry(m)).toContain('On one side only: shoulder_pad');
	const uuid = get(m, 'cubes', 'right_arm').uuid;
	const { after, text } = edit(m, { label: 'thin arms', change: [{ ref: ref('cubes', 'left_arm'), size: [3, 14, 3], hold: 'top' }], mirror: [{ ref: ref('bones', 'left_arm') }] });
	expect(get(after, 'cubes', 'left_arm')).toMatchObject({ from: [-7.5, 10, -1.5], to: [-4.5, 24, 1.5] });
	expect(get(after, 'cubes', 'right_arm')).toMatchObject({ uuid, from: [4.5, 10, -1.5], to: [7.5, 24, 1.5] });
	expect(get(after, 'cubes', 'shoulder_pad').from).toEqual([4, 22, -3]);
	expect(text).toContain('left alone: shoulder_pad');
	const kept = edit(m, { label: 'x', change: [{ ref: ref('cubes', 'left_arm'), size: [3, 14, 3] }], mirror: [{ ref: ref('bones', 'left_arm'), keep: [ref('cubes', 'right_arm')] }] }).after;
	expect(get(kept, 'cubes', 'right_arm').to).toEqual([8, 24, 2]);
	expect(symmetry(kept)).toContain('1 pairs that differ');
});

test('edits: centred parts stay centred, bones take their contents along, copies get names', () => {
	const m = build(mob(), zombie).after;
	const ref = (kind: 'bones' | 'cubes', name: string) => get(m, kind, name).ref;
	const wide = edit(m, { label: 'x', change: [{ ref: ref('cubes', 'skull'), size: [10, 8, 8] }] }).after;
	expect(get(wide, 'cubes', 'skull').from).toEqual([-5, 24, -4]);
	const moved = edit(m, { label: 'x', change: [{ ref: ref('bones', 'body'), move: [0, 2, 0] }] }).after;
	expect(get(moved, 'bones', 'head').pivot).toEqual([0, 26, 0]);
	expect(get(moved, 'cubes', 'right_leg').from).toEqual([0, 2, -2]);
	const copied = edit(m, { label: 'x', copy: [{ ref: ref('bones', 'left_arm'), name: 'left_lower_arm', move: [0, -6, 0] }] }).after;
	expect(get(copied, 'cubes', 'left_lower_arm').from).toEqual([-8, 6, -2]);
	const gone = edit(m, { label: 'x', remove: [ref('bones', 'body')] });
	expect([gone.after.bones, gone.after.cubes, gone.change.remove.length]).toEqual([[], [], 1]);
	const lifted = edit(m, { label: 'x', change: [{ ref: ref('bones', 'head'), parent: null }], remove: [ref('bones', 'body')] }).after;
	expect(lifted.cubes.map((c) => c.name)).toEqual(['skull']);
});

test('a turned cube is moved by from and move alike, and grows without swinging', () => {
	const m = build(mob(), { label: 'x', cubes: [{ name: 'horn', from: [0, 0, 0], size: [2, 6, 2], rotation: [0, 0, 30] }, { name: 'claw', from: [0, 0, 0], size: [2, 6, 2], rotation: [0, 0, 30], pivot: [1, 0, 1] }] }).after;
	const of = (s: Snapshot, name: string) => cubeCorners(get(s, 'cubes', name), cubeTransform(s, get(s, 'cubes', name)));
	for (const name of ['horn', 'claw']) {
		const ref = get(m, 'cubes', name).ref, before = of(m, name);
		const moved = of(edit(m, { label: 'x', change: [{ ref, move: [3, 1, -2] }] }).after, name), placed = of(edit(m, { label: 'x', change: [{ ref, from: [3, 1, -2] }] }).after, name);
		expect(placed).toEqual(moved);
		moved.forEach((p, i) => p.forEach((v, k) => expect(v - before[i][k]).toBeCloseTo([3, 1, -2][k], 3)));
		// Corner 0 is a lower one: holding the bottom keeps it where it was.
		const grown = of(edit(m, { label: 'x', change: [{ ref, size: [2, 9, 2], hold: 'bottom' }] }).after, name);
		grown[0].forEach((v, k) => expect(v).toBeCloseTo(before[0][k], 3));
	}
	// from and size together give what bb_build gives.
	const both = get(edit(m, { label: 'x', change: [{ ref: get(m, 'cubes', 'horn').ref, from: [1, 2, 3], size: [2, 8, 2] }] }).after, 'cubes', 'horn');
	expect(both).toMatchObject({ from: [1, 2, 3], to: [3, 10, 5], origin: [2, 6, 4] });
});

test('folders of a block model are called folders, and pivots are not mentioned', () => {
	const box = { label: 'x', bones: [{ name: 'box' }], cubes: [{ name: 'left_wall', bone: 'box', from: [1, 0, 1] as Vec3, size: [1, 8, 14] as Vec3 }, { name: 'right_wall', bone: 'box', from: [14, 0, 1] as Vec3, size: [1, 8, 14] as Vec3 }] };
	const plan = build(block(), box);
	expect(plan.text).toBe('');
	expect(plan.once).toEqual(['Bones are only folders in this format: they group cubes in the outliner and never turn.', 'Outer faces: west on left parts, east on right parts. The other one looks inwards.']);
	// Many call the viewer's left side left on a block. The faces follow the place, not the word.
	box.cubes[0].from = [14, 0, 1], box.cubes[1].from = [1, 0, 1];
	expect(build(block(), box).once[1]).toContain('east on left parts');
});

test('resizing a painted block cube shows more texture instead of stretching it', () => {
	const m = fixture('block');
	const cage = get(m, 'cubes', 'cage');
	const { after, text } = edit(m, { label: 'x', change: [{ ref: cage.ref, size: [8, 11, 8] }] });
	const [x, y, x2, y2] = cage.faces.north.uv;
	expect(get(after, 'cubes', 'cage').faces.north.uv).toEqual([x, y, x2, y2 + 2]);
	expect(get(after, 'cubes', 'cage').faces.up.uv).toEqual(cage.faces.up.uv);
	expect(text).toMatch(/new texture areas: cage\. They overlap nothing/);
	expect(edit(m, { label: 'x', change: [{ ref: cage.ref, size: [8, 14, 8] }] }).text).toMatch(/cage over roof[^]*bb_uv pack with parts \["cage~/);
	expect(edit(m, { label: 'x', change: [{ ref: cage.ref, size: [8, 9, 14] }] }).text).toMatch(/cage over its own other faces/);
	// New parts wear what the others wear.
	expect(build(m, { label: 'x', cubes: [{ name: 'chain', from: [7, 16, 7], size: [2, 3, 2] }] }).after.cubes.at(-1)!.faces.north.texture).toBe(m.textures[0].ref);
});

test('replace reshapes in place: same identities, unlisted cubes go, other bones stay', () => {
	const m = build(mob(), zombie).after;
	const { after } = build(m, { label: 'x', replace: true, bones: [{ name: 'head' }], cubes: [{ name: 'skull', bone: 'head', from: [-3, 24, -3], size: [6, 6, 6] }, { name: 'beak', bone: 'head', from: [-1, 25, -5], size: [2, 2, 2] }] });
	expect(get(after, 'bones', 'head')).toMatchObject({ uuid: get(m, 'bones', 'head').uuid, parent: get(m, 'bones', 'body').ref });
	expect(get(after, 'cubes', 'skull')).toMatchObject({ uuid: get(m, 'cubes', 'skull').uuid, to: [3, 30, 3] });
	const next = build(after, { label: 'x', replace: true, bones: [{ name: 'head' }], cubes: [{ name: 'skull', bone: 'head', from: [-3, 24, -3], size: [6, 6, 6] }] }).after;
	expect(next.cubes.map((c) => c.name).sort()).toEqual(['left_arm', 'left_leg', 'right_arm', 'right_leg', 'skull', 'torso']);
});

test.each(['creature', 'block', 'item'] as const)('%s: spec and back is the same model', (name) => {
	const m = fixture(name);
	for (const room of [6000, 500]) {
		const first = exportSpec(m, { room });
		let empty: Snapshot = { ...m, bones: [], cubes: [], animations: [] };
		for (let part = 1; part <= first.parts; part++) empty = build(empty, exportSpec(m, { room, part }).spec as never).after;
		expect(shape(empty)).toEqual(shape(m));
		if (room === 500) expect(first.parts).toBeGreaterThan(1);
	}
	// Onto itself it changes nothing at all.
	const again = build(m, { ...(exportSpec(m).spec as object), replace: true } as never).change;
	expect([again.create, again.update, again.remove, again.order]).toEqual([[], [], [], []]);
});

test('spec keeps odd orders, hidden parts and strange numbers', () => {
	const root = bone(1, 'root'), arm = bone(3, 'arm', { parent: root.ref, index: 1, rotation: [1.234, 0, 0], visible: false });
	const m = mob({
		bones: [root, arm],
		cubes: [
			cube(2, 'cube', { parent: root.ref, index: 0, from: [0.13, 0, 0], to: [1.5, 2, 3], origin: [9, 9, 9], boxUv: true, mirrorUv: true, uvOffset: [3, 4], inflate: -0.1 }),
			cube(4, 'cube', { parent: root.ref, index: 2, boxUv: true, export: false, shade: false }),
			cube(5, 'cube', { parent: arm.ref, index: 0, boxUv: true }),
		],
	});
	m.cubes[1].faces.up = { ...m.cubes[1].faces.up, enabled: false };
	const clean = applied(m, { label: '', basis: { epoch: '', rev: 0 }, create: [], update: [], shift: [], remove: [], order: [] });
	const back = build({ ...clean, bones: [], cubes: [] }, exportSpec(clean).spec as never).after;
	expect(shape(back)).toEqual(shape(clean));
});

test('measuring', () => {
	const m = build(mob(), zombie).after;
	const text = proportions(m);
	expect(text).toContain('16x32x8 px');
	expect(text).toContain('100% of a player');
	expect(text).toMatch(/player: 16x32x8, head 8x8x8 \(25%\)/);
	expect(proportions(m, 'cow')).toContain('cow: 12x25x24');
	expect(() => proportions(m, 'dragon')).toThrow(/ruler has no/);
	expect(contact(m, [get(m, 'bones', 'left_arm').ref, get(m, 'bones', 'right_arm').ref])).toContain('8 px apart');
	expect(contact(m, [get(m, 'bones', 'head').ref])).toContain('torso: touching');
	// A cube turned by 45 degrees reaches 0.41 px less than its bounding box suggests at the corner.
	const box = (from: Vec3, to: Vec3, turn = 0) => { const c = cube(1, 'a', { from, to, origin: [0, 0, 0], rotation: [0, turn, 0] }); return cubeCorners(c, cubeTransform(mob({ cubes: [c] }), c)); };
	expect(separation(box([-1, -1, -1], [1, 1, 1]), box([3, -1, -1], [5, 1, 1]))).toBeCloseTo(2);
	expect(separation(box([-1, -1, -1], [1, 1, 1], 45), box([3, -1, -1], [5, 1, 1]))).toBeCloseTo(3 - Math.SQRT2);
	expect(separation(box([-1, -1, -1], [1, 1, 1]), box([0.5, -1, -1], [5, 1, 1]))).toBeCloseTo(-0.5);
	for (const v of RULER) for (const i of [0, 1, 2]) expect(v.size[i], v.name).toBeGreaterThan(0);
});

test('the tool sends one change, works it out again when the model moved on, and stays quiet when nothing differs', async () => {
	let busy = 2;
	const m = fixture('creature');
	const { run, bridge } = fakeRunner(feature, m, { 'modeling.apply': () => (busy-- > 0 ? { stale: true } : reply({ stale: false }, { sync: { rev: 1 } })) });
	const envelope = await run('bb_edit', { label: 'x', change: [{ ref: 'torso', move: [0, 1, 0] }] });
	expect(envelope.ok).toBe(true);
	expect(bridge.calls.filter((c) => c.method === 'modeling.apply')).toHaveLength(3);
	bridge.calls.length = 0;
	expect((await run('bb_build', { ...(exportSpec(m).spec as object), replace: true })).text).toContain('nothing was changed');
	expect(bridge.calls.filter((c) => c.method === 'modeling.apply')).toEqual([]);
	// Two bones that share a plane at rest, told to whoever just made them, once.
	const leg = build(mob(), zombie).after;
	const again = fakeRunner(feature, leg, { 'modeling.apply': () => reply({ stale: false }, { sync: { rev: 1 } }) });
	const move = () => again.run('bb_edit', { label: 'x', change: [{ ref: get(leg, 'cubes', 'torso').ref, move: [0, 1, 0] }] });
	expect((await move()).text ?? '').not.toContain('flicker');
	const shin = build(leg, { label: 'x', bones: [{ name: 'left_shin', parent: get(leg, 'bones', 'left_leg').ref }], cubes: [{ name: 'left_shin', bone: 'left_shin', from: [-4, 0, -2], size: [4, 6, 3] }] }).after;
	const last = fakeRunner(feature, shin, { 'modeling.apply': () => reply({ stale: false }, { sync: { rev: 1 } }) });
	const touch = () => last.run('bb_edit', { label: 'x', change: [{ ref: get(shin, 'cubes', 'left_shin').ref, move: [0, 1, 0] }] });
	expect((await touch()).text).toContain('while both bones are at rest: left_shin and left_leg');
	expect((await touch()).text ?? '').not.toContain('flicker');
	for (const what of ['proportions', 'joints', 'contact', 'symmetry', 'spec']) expect((await run('bb_measure', { what })).ok, what).toBe(true);
});

test('200 cubes are planned in well under a second', () => {
	const cubes = Array.from({ length: 200 }, (_, i) => ({ name: `scale_${i}`, from: [i % 10, Math.floor(i / 100), Math.floor(i / 10) % 10].map((v) => v * 2) as Vec3, size: [2, 2, 2] as Vec3 }));
	const start = performance.now();
	const { after, text } = build(mob(), { label: 'x', cubes });
	contact(after, []);
	expect(performance.now() - start).toBeLessThan(1500);
	expect(proportions(after)).toMatch(/200 cubes[^]*limits.cubes/);
	expect(text).toBe('');
});

test('faces keep their texture when none is named, and names work with and without .png', () => {
	const m = fixture('block'), body = m.cubes[0], worn = body.faces.north.texture!, { name } = m.textures.find((t) => t.ref === worn)!;
	const size = body.to.map((v, i) => v - body.from[i]) as Vec3;
	const again = (face: object, more: object = {}) => build(m, { label: 'x', replace: true, cubes: [{ name: body.name, from: body.from, size, rotation: body.rotation, faces: { north: { uv: [0, 0, 4, 4], ...face } } }], ...more });
	const wears = (s: Snapshot) => get(s, 'cubes', body.name).faces.north;
	expect(wears(again({ cullface: 'north' }).after)).toMatchObject({ texture: worn, uv: [0, 0, 4, 4], cullface: 'north' });
	for (const known of [name, name.replace(/\.png$/, ''), worn]) expect(wears(again({ texture: known }).after).texture, known).toBe(worn);
	expect(() => again({ texture: 'nowhere' })).toThrow(/no texture is called "nowhere"/);
	const spec = again({ texture: 'nowhere~123456' }, { exact: true });
	expect(spec.text).toContain('No texture is called "nowhere~123456"');
	expect(wears(spec.after).texture).toBe(worn);
	// A new cube with one face spelled out wears the same as its neighbours on all sides.
	const { after } = build(m, { label: 'x', cubes: [{ name: 'knob', from: [0, 0, 0], size: [1, 1, 1], faces: { up: { uv: [0, 0, 1, 1] } } }] });
	expect(Object.values(get(after, 'cubes', 'knob').faces).every((face) => face.texture)).toBe(true);
});

test('bb_edit takes a bare name as long as only one part has it', () => {
	const { after } = build(mob(), zombie);
	expect(get(edit(after, { label: 'x', change: [{ ref: 'torso', size: [8, 11, 4] }], remove: ['skull'] }).after, 'cubes', 'torso').to[1]).toBe(23);
	expect(() => edit(after, { label: 'x', change: [{ ref: 'left_leg', move: [0, 1, 0] }] })).toThrow(/left_leg/);
});

test('a long label is cut, not refused', () => {
	expect(z.object(editInput).parse({ label: 'x'.repeat(90) }).label).toHaveLength(60);
});
test('mane_* names all pieces of a drawing', () => {
	const m = mob({ bones: [bone(1, 'head')], cubes: [1, 2, 3].map((i) => cube(10 + i, `mane_${i}`, { parent: 'head~000001', from: [0, i, 0], to: [4, i + 4, 0] })).concat(cube(20, 'mantle', { parent: 'head~000001' })) });
	expect(edit(m, { label: 'x', remove: ['mane_*'] }).after.cubes.map((c) => c.name)).toEqual(['mantle']);
	expect(edit(m, { label: 'x', change: [{ ref: 'MANE_*', move: [0, 1, 0] }] }).after.cubes.filter((c) => c.name.startsWith('mane')).map((c) => c.from[1])).toEqual([2, 3, 4]);
	expect(edit(m, { label: 'x', change: [{ ref: '*', move: [0, 1, 0] }] }).after.cubes.map((c) => c.from[1])).toEqual(m.cubes.map((c) => c.from[1] + 1));
	expect(() => edit(m, { label: 'x', change: [{ ref: 'mane_*', name: 'x' }] })).toThrow('3 parts');
	expect(() => edit(m, { label: 'x', remove: ['tuft_*'] })).toThrow('No part matches');
});
test('a hair to the side is no mistake, and stays when the size changes', () => {
	const { after } = build(block(), { label: 'x', exact: true, cubes: [{ name: 'fang', from: [7.05, 0, 7], size: [2, 4, 2] }] });
	expect(symmetry(after)).not.toContain('Nearly in the middle');
	expect(get(edit(after, { label: 'x', change: [{ ref: 'fang', size: [4, 4, 2] }] }).after, 'cubes', 'fang').from[0]).toBeCloseTo(6.05);
	expect(get(edit(after, { label: 'x', exact: true, change: [{ ref: 'fang', size: [1.9, 4, 2], hold: 'center' }] }).after, 'cubes', 'fang').from[0]).toBeCloseTo(7.1);
});

test('a row: named, centred on what it stands on, uneven, with a gap, and made again without leftovers', () => {
	const jaw = { label: 'x', bones: [{ name: 'jaw' }], cubes: [{ name: 'jaw', bone: 'jaw', from: [-4, 0, -8], size: [8, 2, 8] }, { name: 'tooth', bone: 'jaw', on: { cube: 'jaw', side: 'top' as const, shift: [0, 0, -3.5] as Vec3 }, size: [1, 1, 1] as Vec3, repeat: { count: 4, step: [2, 0, 0] as Vec3, longer: [1, 0], skip: [2] } }] } as Parameters<typeof build>[1];
	const { after } = build(mob(), jaw);
	const teeth = after.cubes.filter((c) => c.name.startsWith('tooth')).map((c) => [c.name, c.from, c.to]);
	expect(teeth).toEqual([['tooth_1', [-3.5, 2, -8], [-2.5, 4, -7]], ['tooth_3', [0.5, 2, -8], [1.5, 4, -7]], ['tooth_4', [2.5, 2, -8], [3.5, 3, -7]]]);
	const fewer = structuredClone(jaw) as any;
	fewer.cubes[1].repeat = { count: 2, step: [3, 0, 0] };
	expect(build(after, { ...fewer, bones: [], replace: true }).after.cubes.map((c) => c.name).sort()).toEqual(['jaw', 'tooth_1', 'tooth_2']);
	expect(() => build(mob(), { label: 'x', cubes: [{ name: 'a', from: [0, 0, 0], size: [1, 1, 1], repeat: { count: 2 } }] })).toThrow(/step/);
});

test('tilted copies that overlap do not flicker', () => {
	const { after } = build(mob(), { label: 'x', cubes: [{ name: 'back', from: [-3, 0, -8], size: [6, 4, 16] }, { name: 'spine', on: { cube: 'back', side: 'top', shift: [0, -1, 0] }, size: [2, 5, 3], rotation: [-30, 0, 0], repeat: { count: 4, step: [0, 0, 2.5] } }] });
	expect(review(after, { stage: 'final', rules: ['geo.zfight'] }).findings).toEqual([]);
});

test('a ring and an arch turn around their centre', () => {
	const { after } = build(mob(), { label: 'x', cubes: [{ name: 'spoke', from: [-1, 13, -1], size: [2, 3, 2], repeat: { count: 8, around: { center: [0, 8, 0], axis: 'z' } } }, { name: 'stone', from: [5, 7, 4], size: [3, 2, 2], repeat: { count: 5, around: { center: [0, 8, 5], axis: 'z', degrees: 180 } } }] });
	const middle = (name: string) => { const c = get(after, 'cubes', name), points = cubeCorners(c, cubeTransform(after, c)); return [0, 1].map((i) => Math.round(points.reduce((sum, p) => sum + p[i], 0) / 8 * 10) / 10 + 0); };
	expect([middle('spoke_1'), middle('spoke_3'), middle('spoke_5')]).toEqual([[0, 14.5], [-6.5, 8], [0, 1.5]]);
	expect([middle('stone_1'), middle('stone_3'), middle('stone_5')]).toEqual([[6.5, 8], [0, 14.5], [-6.5, 8]]);
	// Tilted by itself, the first one stays where it was asked for as well: rivets on a rim, blades of a fan.
	const tilted = build(mob(), { label: 'x', cubes: [{ name: 'spoke', from: [-1, 13, -1], size: [2, 3, 2], rotation: [0, 0, 30], repeat: { count: 8, around: { center: [0, 8, 0], axis: 'z' } } }, { name: 'hub', from: [-2, 6, 2], size: [4, 4, 2] }, { name: 'rivet', on: { cube: 'hub', side: 'front', shift: [5, 0, 0] }, size: [2, 2, 1], rotation: [0, 0, 45], repeat: { count: 4, around: { center: [0, 8, 0], axis: 'z' } } }] }).after;
	const spot = (name: string) => { const c = get(tilted, 'cubes', name), points = cubeCorners(c, cubeTransform(tilted, c)); return [...[0, 1].map((i) => Math.round(points.reduce((sum, p) => sum + p[i], 0) / 8 * 10) / 10 + 0), c.rotation[2]]; };
	expect(['spoke_1', 'spoke_3', 'spoke_5'].map(spot)).toEqual([[0, 14.5, 30], [-6.5, 8, 120], [0, 1.5, -150]]);
	expect(['rivet_1', 'rivet_2', 'rivet_3', 'rivet_4'].map(spot).map(([x, y]) => [x, y])).toEqual([[5, 8], [0, 13], [-5, 8], [0, 3]]);
});

test('a border follows its plate, angle and all', () => {
	const { after } = build(mob(), { label: 'x', bones: [{ name: 'left_arm' }], cubes: [{ name: 'left_plate', bone: 'left_arm', from: [-8, 4, -3], size: [2, 6, 6], rotation: [0, 0, 15] }], trim: [{ name: 'left_rim', cube: 'left_plate', side: 'left' }] });
	const plate = get(after, 'cubes', 'left_plate'), rim = after.cubes.filter((c) => c.name.startsWith('left_rim'));
	expect(rim).toHaveLength(4);
	for (const piece of rim) expect([piece.rotation, piece.origin, piece.parent, piece.from[0], piece.to[0]]).toEqual([plate.rotation, plate.origin, plate.parent, -9, -8]);
	// Six by six with one pixel around: twenty of them, no overlap.
	expect(rim.reduce((sum, { from, to }) => sum + (to[1] - from[1]) * (to[2] - from[2]), 0)).toBe(20);
	expect(review(after, { stage: 'final', rules: ['geo.zfight', 'geo.floating'] }).findings).toEqual([]);
	expect(() => build(after, { label: 'x', trim: [{ name: 'r', cube: 'left_plate', side: 'left', edges: ['right'] }] })).toThrow(/no edge/);
	expect(() => build(after, { label: 'x', trim: [{ name: 'r', cube: 'left_plate', side: 'left', width: 3 }] })).toThrow(/leaves nothing open/);
});

test('a cube may stand on a part of a chain from the same call', () => {
	const { after, text } = build(mob(), { label: 'x', cubes: [{ name: 'hip', from: [-6, 14, -3], size: [12, 6, 6] }, { name: 'left_toe', bone: 'left_foot', on: { cube: 'left_foot', side: 'front' }, size: [2, 2, 2] }], chain: [{ name: 'left_leg', at: [-3, 15, 0], direction: 'bottom', toward: 'back', bones: true, segments: [{ length: 8, width: 4 }, { length: 7, width: 4, name: 'left_foot' }] }] });
	expect(get(after, 'cubes', 'left_toe').to[2]).toBeCloseTo(get(after, 'cubes', 'left_foot').from[2]);
	// Thorns around a club, one after the other further up. By quarter turns also where only one axis may turn.
	const thorn = (count: number, step?: Vec3) => ({ label: 'x', chain: [{ name: 'thorn', at: [0, 4, -5] as Vec3, direction: 'front' as const, toward: 'top' as const, segments: [{ length: 3, width: 2 }], repeat: { count, ...(step ? { step } : {}), around: { center: [0, 0, 0] as Vec3, axis: 'y' as const, degrees: 360 } } }] });
	const ring = build(mob(), thorn(4, [0, 3, 0])).after.cubes.filter((c) => c.name.startsWith('thorn')), middles = ring.map((c) => c.from.map((v, i) => Math.round((v + c.to[i]) / 2)));
	expect(middles.map(([, y]) => y)).toEqual([4, 7, 10, 13]);
	expect(new Set(middles.map(([x, , z]) => `${Math.sign(x)},${Math.sign(z)}`)).size).toBe(4);
	expect(build(mob(), thorn(5)).after.cubes.filter((c) => c.name.startsWith('thorn'))).toHaveLength(5);
	const row = build(after, { label: 'x', chain: [{ name: 'claw', at: [-3, 2, -4], direction: 'front', toward: 'bottom', taper: 1, repeat: { count: 3, step: [2, 0, 0] }, segments: [{ length: 2, width: 2 }, { length: 2, bend: 10 }] }] });
	expect(row.after.cubes.filter((c) => /^claw_\d_\d$/.test(c.name))).toHaveLength(6);
	expect([text, row.text].join().match(/segments, tip/g)).toHaveLength(2);
});

test('the leg the guide shows is no slab, and the chain in it builds', () => {
	const example = /\{"direction":"bottom".*?\]\}/.exec(TOPICS.creature)![0];
	const flank = { name: 'torso', bone: 'body', from: [-6, 8, -8] as Vec3, size: [12, 12, 18] as Vec3 };
	const { after } = build(mob(), { label: 'x', bones: [{ name: 'body' }], cubes: [flank], chain: [{ name: 'left_leg', bone: 'body', at: [-6, 16, -3], bones: true, mirror: true, ...JSON.parse(example) }] });
	expect(review(after, { stage: 'form', rules: ['geo.slab_limb', 'geo.floating', 'geo.zfight'] }).findings.filter((f) => f.severity !== 'note')).toEqual([]);
	const slab = build(mob(), { label: 'x', bones: [{ name: 'body' }, { name: 'left_leg', parent: 'body', mirror: true }], cubes: [flank, { name: 'left_leg', bone: 'left_leg', from: [-7, 5, -7], size: [5, 12, 8] }] }).after;
	expect(review(slab, { stage: 'form', rules: ['geo.slab_limb'] }).findings).toHaveLength(2);
});

test('a bone and a cube of the same name: the fields say which, or the answer names both', () => {
	const { after } = build(mob(), { label: 'x', bones: [{ name: 'left_leg' }], cubes: [{ name: 'left_leg', bone: 'left_leg', from: [-4, 0, -2], size: [3, 8, 4] }] });
	const { after: longer } = edit(after, { label: 'x', change: [{ ref: 'left_leg', size: [3, 10, 4] }, { ref: 'left_leg', pivot: [-2, 9, 0] }] });
	expect((get(longer, 'cubes', 'left_leg') as Snapshot['cubes'][number]).to).toEqual([-1, 10, 2]);
	expect((get(longer, 'bones', 'left_leg') as Snapshot['bones'][number]).pivot).toEqual([-2, 9, 0]);
	const failed = (() => { try { edit(after, { label: 'x', change: [{ ref: 'left_leg', move: [0, 1, 0] }] }); } catch (error) { return error as { code: string; next: string }; } })();
	expect(failed).toMatchObject({ code: 'AMBIGUOUS', next: expect.stringMatching(/left_leg~\w{6} for the bone[^]*left_leg~\w{6} for the cube/) });
});

test('what mirror makes at the end cannot be used in the same call, and the answer says so', () => {
	const arm = { bones: [{ name: 'left_hand', mirror: true }], cubes: [{ name: 'left_palm', bone: 'left_hand', from: [-6, 8, -1] as Vec3, size: [2, 3, 2] as Vec3 }, { name: 'hook', bone: 'right_hand', from: [4, 6, -1] as Vec3, size: [1, 2, 1] as Vec3 }] };
	expect(() => build(mob(), { label: 'x', ...arm })).toThrow(/right_hand does not exist yet: `mirror` makes it at the end/);
	expect(() => build(mob(), { label: 'x', ...arm, cubes: [{ ...arm.cubes[1], bone: 'tail' }] })).toThrow(/No bone matches "tail"/);
});
