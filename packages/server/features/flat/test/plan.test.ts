import { FACES, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { review } from '@bbmcp/quality';
import { describe, expect, test } from 'vitest';
import { add, FRAMES, HOLDS, lean, scale, turnVector, type Hold } from '../place.ts';
import { block, bone, cube, drawn, everything, gecko, painted, vanilla } from './help.ts';

/** Reads one way only. Every colour appears once per row pattern, so any mirroring or turn shows. */
const F = ['abcde', 'f....', 'ghi..', 'j....', 'k....', 'l....', 'm....'];
const legend = Object.fromEntries([...'abcdefghijklm'].map((c, i) => [c, `#${(0x102030 + i * 0x070503).toString(16).padStart(6, '0')}`]));
const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(legend[c].slice(i, i + 2), 16)).join();
const near = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]) < 0.02);

/** Where each pixel has to be, worked out from the words in the tool's description and nothing else. */
function wanted(facing: FaceName, hold: Hold, at: Vec3, angles = { turn: 0, tilt: 0, roll: 0 }) {
	const frame = FRAMES[facing], turned = lean(frame, hold, angles), [w, h] = [5, 7];
	const [ax, ay] = { bottom: [w / 2, h], top: [w / 2, 0], left: [0, h / 2], right: [w, h / 2], center: [w / 2, h / 2] }[hold];
	return F.flatMap((row, y) => [...row].flatMap((c, x) => (c === '.' ? [] : [{ color: rgb(c), at: add(at, turnVector(turned, add(scale(frame.right, x + 0.5 - ax), scale(frame.up, ay - y - 0.5)))) }])));
}
const same = (got: { at: Vec3; color: string }[], want: { at: Vec3; color: string }[]) => got.length === want.length && want.every((w) => got.some((g) => g.color === w.color && near(g.at, w.at)));

describe.each([['per-face UV', gecko], ['block', block]] as const)('%s', (_name, make) => {
	test.each(FACES.flatMap((facing) => HOLDS.map((hold) => [facing, hold] as const)))('facing %s, held at %s: every pixel is where it was drawn, seen from both sides', (facing, hold) => {
		const at: Vec3 = [8, 6, 8];
		const { after } = drawn(make(), { legend, planes: [{ name: 'sign', rows: F, at, facing, hold }] });
		const shown = everything(after);
		expect(shown.map((s) => s.face).sort()).toHaveLength(2);
		for (const { pixels } of shown) expect(same(pixels, wanted(facing, hold, at))).toBe(true);
		// One drawing, one place on the texture.
		expect(after.pixels![after.textures[0].ref].filter((v, i) => i % 4 === 3 && v)).toHaveLength(F.join('').replaceAll('.', '').length);
	});
});

test.each(FACES.flatMap((facing) => HOLDS.map((hold) => [facing, hold] as const)))('box UV, facing %s, held at %s: painted on the side it faces, the other one stays empty', (facing, hold) => {
	const at: Vec3 = [1, 6, 2];
	const { after } = drawn(vanilla(), { legend, planes: [{ name: 'sign', rows: F, at, facing, hold }] });
	const shown = everything(after);
	expect(shown.map((s) => s.face)).toEqual([facing]);
	expect(same(shown[0].pixels, wanted(facing, hold, at))).toBe(true);
	expect(after.cubes[0].boxUv).toBe(true);
});

test('free angles: turn, tilt and roll together', () => {
	let seed = 7;
	const dice = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
	for (let i = 0; i < 60; i++) {
		// Whole angles in all, because angles are rounded to halves: one at a time leaves nothing to round.
		const angles = { turn: 0, tilt: 0, roll: 0, [(['turn', 'tilt', 'roll'] as const)[i % 3]]: Math.round(dice() * 170) };
		const facing = FACES[i % 6], hold = HOLDS[i % 5];
		const { after } = drawn(gecko(), { legend, planes: [{ name: 'sign', rows: F, at: [1, 2, 3], facing, hold, ...angles }] });
		expect(same(everything(after)[0].pixels, wanted(facing, hold, [1, 2, 3], angles)), JSON.stringify({ facing, hold, angles })).toBe(true);
	}
});
test('positive tilt leans away from the viewer, positive roll goes clockwise, both around the held edge', () => {
	const tip = (extra: object) => everything(drawn(gecko(), { legend: { x: '#112233' }, planes: [{ name: 'stick', rows: ['x', 'x', 'x', 'x', 'x', 'x', 'x', 'x'], at: [0, 0, 0], ...extra }] }).after)[0].pixels.reduce((best, p) => (Math.hypot(...p.at) > Math.hypot(...best.at) ? p : best)).at;
	expect(tip({ tilt: 30 })[2]).toBeGreaterThan(3);
	expect(tip({ facing: 'west', tilt: 30 })[0]).toBeGreaterThan(3);
	// Seen from the front, the model's left is on the right-hand side of the picture.
	expect(tip({ roll: 30 })[0]).toBeLessThan(-3);
	expect(tip({ hold: 'top', roll: 30 })[0]).toBeGreaterThan(3);
	expect(tip({ hold: 'top', tilt: 30 })[2]).toBeGreaterThan(3);
});

test('root puts the stem on the point, also when the drawing is mirrored', () => {
	const rows = ['aaaa', 'b...', 'b...'];
	for (const flip of [false, true]) {
		const { after } = drawn(gecko(), { legend, planes: [{ name: 'flag', rows, at: [0, 0, 0], root: 0, flip }] });
		expect(painted(after, after.cubes[0], 'north').filter((p) => p.color === rgb('b')).every((p) => Math.abs(p.at[0]) < 0.01)).toBe(true);
	}
});

test('empty rims are cut off without moving the drawing', () => {
	const { after } = drawn(gecko(), { legend, planes: [{ name: 'dot', rows: ['.......', '...a...', '.......', '.......'], at: [0, 0, 0] }] });
	expect(after.cubes[0].from).toEqual([-0.5, 2, 0]);
	expect(after.cubes[0].to).toEqual([0.5, 3, 0]);
	const { text } = drawn(gecko(), { legend, planes: [{ name: 'dot', rows: ['.......', '...a...', '.......', '.......'], at: [0, 0, 0] }] });
	expect(text).toMatch(/starts 2 px away from the edge/);
});

describe('forms', () => {
	const plant = (extra: object, make = block) => drawn(make(), { legend, planes: [{ name: 'plant', rows: F, at: [8, 0, 8], ...extra }] });
	test('cross: two planes on the diagonals, one drawing, legal in a block model', () => {
		const { after, snaps } = plant({ form: 'cross' });
		expect(after.cubes.map((c) => c.rotation[1]).sort()).toEqual([-45, 45]);
		expect(snaps.list).toEqual([]);
		expect(after.cubes.every((c) => !c.shade)).toBe(true);
		expect(after.pixels![after.textures[0].ref].filter((v, i) => i % 4 === 3 && v)).toHaveLength(13);
	});
	test('hash: four straight planes around the point', () => {
		const { after } = plant({ form: 'hash', gap: 8 });
		expect(after.cubes.every((c) => c.rotation.every((v) => v === 0))).toBe(true);
		const flatAt = (axis: 0 | 2) => after.cubes.filter((c) => c.from[axis] === c.to[axis]).map((c) => c.from[axis]).sort((a, b) => a - b);
		expect([flatAt(0), flatAt(2)]).toEqual([[4, 12], [4, 12]]);
	});
	test('fan by roll keeps feathers out of one plane, a full circle has no double', () => {
		const { after } = plant({ form: 'fan', by: 'roll', count: 5, spread: 80 }, gecko);
		expect(new Set(after.cubes.map((c) => c.from[2])).size).toBe(5);
		const rosette = plant({ form: 'fan', by: 'turn', count: 3, spread: 360 }, gecko).after.cubes;
		const ways = rosette.map((c) => painted({ ...plant({ form: 'fan', by: 'turn', count: 3, spread: 360 }, gecko).after }, c, 'north').length + c.rotation[1]);
		expect(new Set(ways).size).toBe(3);
	});
	test('row: step, alternating lean, every second copy mirrored', () => {
		const { after } = plant({ form: 'row', count: 4, step: [0, 0, 2], spread: 20 }, gecko);
		expect(after.cubes.map((c) => c.origin[2])).toEqual([8, 10, 12, 14]);
		expect(after.cubes.map((c) => Math.sign(c.rotation[0]))).toEqual([-1, 1, -1, 1]);
	});
	test('angles a block model cannot have are rounded and reported', () => {
		const { after, snaps } = plant({ tilt: 30 });
		expect(Math.abs(after.cubes[0].rotation[0])).toBe(22.5);
		expect(snaps.list).toHaveLength(1);
		expect(() => plant({ tilt: 22.5, turn: 22.5 })).toThrow(/allows one/);
	});
});

describe('thick', () => {
	const blade = ['..a..', '.abc.', '.abc.', '..b..', '..b..'];
	test('boxes show the drawing in front, mirrored behind, and the rim on their sides', () => {
		const { after } = drawn(block(), { legend, planes: [{ name: 'key', rows: blade, at: [8, 0, 8], form: 'thick', depth: 2 }] });
		expect(after.cubes.length).toBeLessThanOrEqual(3);
		const front = after.cubes.flatMap((c) => painted(after, c, 'north')), behind = after.cubes.flatMap((c) => painted(after, c, 'south'));
		expect(front).toHaveLength(9);
		for (const p of front) expect(behind.some((q) => q.color === p.color && Math.abs(q.at[0] - p.at[0]) < 0.01 && Math.abs(q.at[1] - p.at[1]) < 0.01 && Math.abs(q.at[2] - p.at[2] - 2) < 0.01)).toBe(true);
		// The outer side of the widest box is the colour of the pixel beside it.
		const west = after.cubes.flatMap((c) => painted(after, c, 'west')).filter((p) => p.at[0] < 7 && p.at[1] > 2 && p.at[1] < 4);
		expect(new Set(west.map((p) => p.color))).toEqual(new Set([rgb('c'), rgb('b')]));
	});
	test('covers exactly the drawn pixels, once', () => {
		const { after } = drawn(gecko(), { legend, planes: [{ name: 'f', rows: F, at: [0, 0, 0], form: 'thick' }] });
		expect(after.cubes.flatMap((c) => painted(after, c, 'north'))).toHaveLength(13);
	});
	test('not for box UV formats', () => expect(() => drawn(vanilla(), { legend, planes: [{ name: 'f', rows: F, at: [0, 0, 0], form: 'thick' }] })).toThrow(/whole boxes/));
});

describe('joints', () => {
	const wing = { name: 'left_wing', rows: ['aabbccdd', 'aabbccdd', '..bbccd.'], at: [-4, 12, 0] as Vec3, facing: 'north' as const, hold: 'left' as const, joints: [{ at: 3 }, { at: 6, angle: 20 }] };
	test('one drawing in three pieces, each in its own bone with the pivot on the hinge', () => {
		const { after } = drawn(gecko(), { legend, planes: [wing] });
		expect(after.bones.map((b) => [b.name, b.pivot[0]])).toEqual([['left_wing_1', -4], ['left_wing_2', -7], ['left_wing_3', -10]]);
		expect(after.bones[2].parent).toBe(after.bones[1].ref);
		expect(after.cubes.map((c) => c.to[0] - c.from[0])).toEqual([3, 3, 2]);
		expect(everything(after).filter((e) => e.face === 'north').reduce((n, e) => n + e.pixels.length, 0)).toBe(21);
	});
	test('without bones the pieces still meet at the hinge', () => {
		const flat = drawn(gecko(), { legend, planes: [{ ...wing, bones: false }] }).after, rigged = drawn(gecko(), { legend, planes: [wing] }).after;
		expect(flat.bones).toHaveLength(0);
		const spots = (s: typeof flat) => everything(s).filter((e) => e.face === 'north').flatMap((e) => e.pixels);
		expect(same(spots(flat), spots(rigged))).toBe(true);
	});
	test('a drooping leaf in a block model', () => {
		const { after } = drawn(block(), { legend, planes: [{ name: 'leaf', rows: ['aa', 'aa', 'bb', 'bb', 'cc', 'cc'], at: [8, 2, 8], joints: [{ at: 2, angle: 22.5 }, { at: 4, angle: 22.5 }] }] });
		expect(after.cubes.map((c) => Math.abs(c.rotation[0]))).toEqual([0, 22.5, 45]);
	});
	test('a joint beyond the tip is refused', () => expect(() => drawn(gecko(), { legend, planes: [{ ...wing, joints: [{ at: 9 }] }] })).toThrow(/reaches only 8 px/));
});

describe('mirror', () => {
	test.each([['per-face UV', gecko], ['box UV', vanilla]] as const)('%s: the twin is the exact mirror image, on the same pixels', (_name, make) => {
		for (const facing of ['north', 'west', 'up'] as const) for (const hold of ['bottom', 'left', 'top'] as const) {
			const { after } = drawn(make({ bones: [bone(1, 'left_arm'), bone(2, 'right_arm')] }), { legend, planes: [{ name: 'left_fin', bone: 'left_arm', rows: F, at: [-9, 5, 1], facing, hold, turn: 20, mirror: true, root: 1 }] });
			const [left, right] = ['left_fin', 'right_fin'].map((name) => after.cubes.find((c) => c.name === name)!);
			const of = (c: typeof left) => FACES.map((f) => painted(after, c, f)).find((p) => p.length)!;
			expect(same(of(right), of(left).map((p) => ({ ...p, at: [-p.at[0], p.at[1], p.at[2]] as Vec3 }))), `${facing} ${hold}`).toBe(true);
			expect(right.parent).toBe(after.bones[1].ref);
			expect(after.pixels![after.textures[0].ref].filter((v, i) => i % 4 === 3 && v)).toHaveLength(13);
		}
	});
	test('a left part that lies on the right is named', () => {
		const text = (more: object) => drawn(gecko(), { legend, planes: [{ name: 'left_fin', rows: F, at: [-1, 5, 1], ...more }] }).text;
		// Seen from the front, the creature's left is on the right.
		expect(text({ hold: 'right', mirror: true })).toMatch(/left_fin, right_fin: most of it lies on the other side/);
		expect(text({ hold: 'left', mirror: true })).not.toMatch(/other side/);
		expect(text({ hold: 'bottom' })).not.toMatch(/other side/);
	});
	test('a wing that is a line from the front is named, unless it is turned', () => {
		const rows = Array.from({ length: 8 }, () => 'aaaaaaaaaaaa');
		const text = (turn: number) => drawn(gecko(), { legend, planes: [{ name: 'left_wing', rows, at: [-4, 9, 0], facing: 'up', hold: 'right', tilt: -20, turn, mirror: true }] }).text;
		expect(text(0)).toMatch(/left_wing, right_wing: only a line when seen from the front/);
		expect(text(12)).not.toMatch(/only a line/);
	});
	test('with joints and bones', () => {
		const { after } = drawn(gecko(), { legend, planes: [{ name: 'left_wing', rows: ['aabbccdd', '..bbccd.'], at: [-4, 12, 0], hold: 'left', joints: [{ at: 4, angle: 15 }], mirror: true }] });
		const spots = (side: string) => after.cubes.filter((c) => c.name.startsWith(side)).flatMap((c) => painted(after, c, 'north'));
		expect(same(spots('right'), spots('left').map((p) => ({ ...p, at: [-p.at[0], p.at[1], p.at[2]] as Vec3 })))).toBe(true);
	});
});

describe('where it sits', () => {
	const head = cube(5, 'head', { from: [-4, 10, -4], to: [4, 18, 4], origin: [0, 10, 0] });
	test('on a side, following the angle of the cube', () => {
		const tilted = { ...head, rotation: [30, 0, 0] as Vec3 };
		const { after } = drawn(gecko({ cubes: [tilted] }), { legend, planes: [{ name: 'crest', rows: ['a', 'a', 'a', 'a'], on: { cube: 'head', side: 'top' } }] });
		const crest = after.cubes.find((c) => c.name === 'crest')!;
		expect(crest.rotation).toEqual([30, 0, 0]);
		expect(near(crest.origin, [0, 10 + 8 * Math.cos(Math.PI / 6), 8 * Math.sin(Math.PI / 6)])).toBe(true);
	});
	test('a drawing exactly on a surface stands off by a hair, and says so', () => {
		const { after, snaps, text } = drawn(gecko({ cubes: [head] }), { legend, planes: [{ name: 'mark', rows: F, at: [0, 11, -4] }] });
		expect(after.cubes[1].from[2]).toBeCloseTo(-4.1);
		expect(snaps.list).toHaveLength(1);
		expect(text).toMatch(/flicker/);
	});
});

describe('texture', () => {
	const painted16 = () => {
		const first = drawn(block(), { legend, planes: [{ name: 'a', rows: F, at: [8, 0, 8] }] }).after;
		return first;
	};
	test('grows when it is full, and leaves everything in place', () => {
		const before = painted16(), big = Array.from({ length: 14 }, () => 'aaaaaaaaaaaaaa');
		const { after, text } = drawn(before, { legend, planes: [{ name: 'b', rows: big, at: [8, 0, 4] }] });
		expect(after.project.uvWidth).toBe(32);
		expect(text).toMatch(/grew from 16x16 to 32x32/);
		expect(same(painted(after, after.cubes[0], 'north'), painted(before, before.cubes[0], 'north'))).toBe(true);
	});
	test('drawing again under the same name replaces shape and pixels and frees the old place', () => {
		const before = painted16();
		const { after } = drawn(before, { legend, replace: true, planes: [{ name: 'a', rows: ['kk', 'kk'], at: [8, 0, 8] }] });
		expect(after.cubes).toHaveLength(1);
		expect(after.cubes[0].uuid).toBe(before.cubes[0].uuid);
		expect(after.pixels![after.textures[0].ref].filter((v, i) => i % 4 === 3 && v)).toHaveLength(4);
		expect(() => drawn(before, { legend, planes: [{ name: 'a', rows: ['k'], at: [8, 0, 8] }] })).toThrow(/already is/);
	});
	test('a cube is flattened in place', () => {
		const { after } = drawn(gecko({ cubes: [cube(5, 'ear', { from: [0, 0, 0], to: [3, 4, 2], boxUv: true })] }), { legend, replace: true, planes: [{ name: 'ear', rows: ['.a.', 'aba', 'aba'], at: [0, 10, 0] }] });
		expect(after.cubes).toHaveLength(1);
		expect(after.cubes[0].to[2] - after.cubes[0].from[2]).toBe(0);
		expect(after.cubes[0].uuid).toBe(cube(5, 'ear').uuid);
	});
	test('a shorter row removes the copies that are left over', () => {
		const row = (count: number) => ({ legend, replace: true, planes: [{ name: 'tuft', rows: F, at: [0, 0, 0] as Vec3, form: 'row' as const, count, step: [0, 0, 3] as Vec3 }] });
		expect(drawn(drawn(gecko(), row(5)).after, row(2)).after.cubes.map((c) => c.name)).toEqual(['tuft_1', 'tuft_2']);
	});
	test('like uses the drawing of a plane that is already there', () => {
		const { after } = drawn(painted16(), { planes: [{ name: 'again', like: 'a', at: [3, 0, 3] }] });
		expect(painted(after, after.cubes[1], 'north').map((p) => p.color).sort()).toEqual(painted(after, after.cubes[0], 'north').map((p) => p.color).sort());
	});
	test('fine textures: one drawn pixel is still one model pixel', () => {
		const before = painted16(), [t] = before.textures, fat = new Uint8Array(32 * 32 * 4);
		const fine = { ...before, cubes: [], textures: [{ ...t, width: 32, height: 32 }], pixels: { [t.ref]: fat } };
		const { after } = drawn(fine, { legend, planes: [{ name: 'b', rows: F, at: [8, 0, 4] }] });
		expect(painted(after, after.cubes[0], 'north')).toHaveLength(13);
		expect(after.pixels![t.ref].filter((v, i) => i % 4 === 3 && v)).toHaveLength(52);
	});
});

describe('shells', () => {
	const body = cube(5, 'body', { from: [-2, 6, -1], to: [2, 10, 1], origin: [0, 8, 0], boxUv: true });
	test.each([['per-face UV', gecko], ['box UV', vanilla]] as const)('%s: rows lie on their sides, the rest is open', (_name, make) => {
		const { after } = drawn(make({ cubes: [body] }), { legend, shells: [{ name: 'cloak', over: 'body', hang: 2, north: ['abcd', 'a..d'], up: ['ef'] }] });
		const cloak = after.cubes[1];
		expect(cloak.from[1]).toBe(4);
		expect(cloak.inflate).toBe(0.25);
		expect(FACES.filter((f) => painted(after, cloak, f).length)).toEqual(['north', 'up']);
		// a is the top left pixel of the front as seen from outside: on the model's right, +x.
		const a = painted(after, cloak, 'north').filter((p) => p.color === rgb('a'));
		expect(a.every((p) => p.at[0] > 1) && a.some((p) => p.at[1] > 9)).toBe(true);
	});
	test('around runs over the corners', () => {
		const { after } = drawn(gecko({ cubes: [body] }), { legend, shells: [{ name: 'belt', over: 'body', around: ['aabbbbccdddd'] }] });
		expect(Object.fromEntries((['east', 'north', 'west', 'south'] as const).map((f) => [f, new Set(painted(after, after.cubes[1], f).map((p) => p.color)).size]))).toEqual({ east: 1, north: 1, west: 1, south: 1 });
	});
	test('a second shell stands further off than the first', () => {
		const one = drawn(gecko({ cubes: [body] }), { legend, shells: [{ name: 'a', over: 'body', north: ['a.'] }] }).after;
		expect(drawn(one, { legend, shells: [{ name: 'b', over: 'body', north: ['a.'] }] }).after.cubes[2].inflate).toBe(0.5);
	});
});

describe('refusals', () => {
	const plane = { name: 'x', rows: ['a'], at: [0, 0, 0] as Vec3 };
	test.each([
		[{ planes: [{ name: 'x', at: [0, 0, 0] as Vec3 }] }, /no drawing/],
		[{ planes: [{ name: 'x', rows: ['a'] }] }, /at` or `on/],
		[{ planes: [{ ...plane, rows: ['?'] }] }, /stands for no colour/],
		[{ planes: [{ ...plane, rows: ['...'] }] }, /is empty/],
		[{ planes: [plane, plane] }, /Two parts/],
		[{ planes: [{ ...plane, mirror: true }] }, /in the middle/],
		[{ planes: [{ ...plane, form: 'row' as const }] }, /needs `step`/],
	])('%#', (input, message) => expect(() => drawn(gecko(), { legend, ...input })).toThrow(message));
});

describe('drawings that share a plane', () => {
	const fights = (snapshot: Snapshot) => review(snapshot, { rules: ['geo.zfight'] }).findings;
	const leaf = ['..a..', 'aaaaa', '..a..', '..a..'];
	test.each([['per-face UV', gecko], ['block', block], ['box UV', vanilla]] as const)('%s: a stalk through the leaves stands off, and says so', (_name, make) => {
		const planes = [{ name: 'leaves', rows: F, at: [8, 0, 8] as Vec3, form: 'cross' as const }, { name: 'stalk', rows: leaf, at: [8, 0, 8] as Vec3, form: 'cross' as const }];
		const { after, text } = drawn(make(), { legend, planes });
		expect(fights(after)).toEqual([]);
		expect(text).toMatch(/stalk_1 0.1 px in front of leaves_1, stalk_2 0.1 px in front of leaves_2: in the same plane/);
		// The next call sees what is already there.
		const third = drawn(after, { legend, planes: [{ name: 'bud', rows: leaf, at: [8, 0, 8], form: 'cross' }] });
		expect(fights(third.after)).toEqual([]);
		expect(third.text).toMatch(/bud_1/);
	});
	test('drawings that only cross with their empty pixels stay where they are', () => {
		const { after, text } = drawn(gecko(), { legend, planes: [{ name: 'one', rows: ['a..'], at: [0, 0, 0] }, { name: 'two', rows: ['..a'], at: [0, 0, 0] }] });
		expect(after.cubes.map((c) => c.from[2])).toEqual([0, 0]);
		expect(text).not.toMatch(/flicker/);
	});
});

test('parts that wait for their paint keep the texture size and their place on it', () => {
	const model = gecko({ cubes: [cube(1, 'body', { from: [-4, 0, -4], to: [4, 8, 4] })] });
	model.textures = [];
	model.pixels = {};
	Object.assign(model.project, { uvWidth: 128, uvHeight: 128 });
	const { after, sketch } = drawn(model, { legend, planes: [{ name: 'fin', rows: F, at: [0, 8, 0] }] });
	expect(sketch.size).toBeUndefined();
	expect(after.project.uvWidth).toBe(128);
	const body = after.cubes.find((c) => c.name === 'body')!;
	expect(FACES.flatMap((face) => painted(after, body, face))).toEqual([]);
});
test('a plate on the side of a cube lies on it', () => {
	const model = block({ cubes: [cube(1, 'post', { from: [6, 0, 6], to: [10, 16, 10] })] });
	const { after } = drawn(model, { legend, planes: [{ name: 'badge', rows: ['aaa', 'aaa'], on: { cube: 'post', side: 'front' }, hold: 'center', form: 'thick', depth: 2 }] });
	const badge = after.cubes.find((c) => c.name === 'badge')!;
	expect([badge.from[2], badge.to[2]]).toEqual([4, 6]);
});
