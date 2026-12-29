import { FACES, type Snapshot } from '@bbmcp/contract';
import { expect, test } from 'vitest';
import { block, everything, gecko, painted } from '../../flat/test/help.ts';
import { cube } from '../../../../contract/fixtures/build.ts';
import { cutOut } from '../cutout.ts';
import { layGrid, longAxis, toGrid, toPicture } from '../grid.ts';
import { match } from '../match.ts';
import { planTrace } from '../plan.ts';
import { groups } from '../picture.ts';
import type { PartInput } from '../schema.ts';
import { thickness, type Body } from '../relief.ts';
import { planSkin, straighten } from '../skin.ts';
import { segments, spine } from '../spine.ts';
import { asSprite } from '../sprite.ts';
import { read, type Reading } from '../state.ts';
import { after } from './apply.ts';
import { AXE, AXE_COLORS, fromRows, lantern } from './pictures.ts';

const note = { picture: 'x.png', empty: [], solid: [], parts: [], built: {} };
const axe = () => read(fromRows(AXE, AXE_COLORS), note, {});
const PARTS: PartInput[] = [
	{ name: 'head', area: [[4, 0], [16, 0], [16, 18], [4, 18]], role: 'blade', sharp: ['left'], depth: 3 },
	{ name: 'stone', area: [[19, 5], [23, 5], [23, 9], [19, 9]], role: 'gem', over: 1 },
	{ name: 'shaft', area: 'rest', role: 'grip' },
];
/** `stone` has to win over the rest. */
const trace = (snapshot: Snapshot, reading: Reading, parts: PartInput[], more: object = {}) => {
	const plan = planTrace(snapshot, reading, parts, { label: 'test', detail: 'standard', named: parts.map(({ name }) => name), ...more });
	return { plan, model: after(snapshot, plan.sketch) };
};
const hex = (color: string) => `#${color.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;

test('pixel art is told from a picture, and brought back to its own size', () => {
	const big = asSprite(fromRows(AXE, AXE_COLORS, 7))!;
	expect(big.by).toBe(7);
	expect([...big.source.data]).toEqual([...fromRows(AXE, AXE_COLORS).data]);
	expect(asSprite(lantern())).toBeNull();
});

test('a sprite keeps every pixel, from the front and mirrored from behind, on a block grid', () => {
	const reading = axe(), { model } = trace(block(), reading, PARTS);
	const wanted = AXE.flatMap((row, y) => [...row].flatMap((c, x) => (c === '.' ? [] : [`${x},${y} ${AXE_COLORS[c]}`]))).sort();
	for (const [face, z] of [['north', -1], ['south', 1]] as const) {
		// What is in front hides what is behind, as for somebody who looks at it.
		const front = new Map<string, { z: number; color: string }>();
		for (const part of everything(model)) if (part.face === face) for (const { at, color } of part.pixels) {
			const key = `${16 + 8 - at[0] - 0.5},${32 - at[1] - 0.5}`, old = front.get(key);
			if (!old || at[2] * z > old.z * z) front.set(key, { z: at[2], color: hex(color) });
		}
		expect([...front].map(([key, { color }]) => `${key} ${color}`).sort()).toEqual(wanted);
	}
});

test('thickness follows the part: thin edge, thicker behind it, the stone proud, the shaft round', () => {
	const { model } = trace(block(), axe(), PARTS);
	const deep = (x: number, y: number) => Math.max(0, ...model.cubes.filter((c) => c.from[0] <= 24 - x - 0.5 && c.to[0] >= 24 - x - 0.5 && c.from[1] <= 32 - y - 0.5 && c.to[1] >= 32 - y - 0.5).map((c) => c.to[2] - c.from[2]));
	expect(deep(4, 9)).toBeLessThanOrEqual(1);
	expect(deep(12, 9)).toBe(3);
	expect(deep(21, 7)).toBeGreaterThan(deep(17, 7));
	expect(deep(19, 18)).toBeGreaterThan(deep(18, 18) - 1);
	expect(deep(19, 18)).toBeGreaterThanOrEqual(3);
});

test('no hole: every side of a box that is not covered by its own part is painted', () => {
	for (const make of [block, gecko]) {
		const { model } = trace(make(), axe(), PARTS);
		for (const c of model.cubes) for (const face of FACES) {
			const [x, y, z] = c.to.map((v, i) => v - c.from[i]);
			if (!(face === 'up' || face === 'down' ? x * z : face === 'north' || face === 'south' ? x * y : z * y)) continue;
			if (c.faces[face].enabled) expect(painted(model, c, face).length, `${c.name}.${face}`).toBeGreaterThan(0);
		}
		// The outermost boxes are closed on their outer side.
		const top = model.cubes.filter((c) => c.to[2] > c.from[2]).reduce((a, b) => (b.to[1] > a.to[1] ? b : a));
		expect(top.faces.up.enabled).toBe(true);
	}
});

test('twice as fine: same boxes, more drawing, every face as large on the texture as before', () => {
	const reading = read(lantern(), note, { size: 40 }), parts: PartInput[] = [{ name: 'blade', area: 'rest', role: 'blade', ramp: 'glass' }];
	const coarse = trace(gecko(), reading, parts), fine = trace(gecko(), reading, parts, { pixels: 2 });
	const shape = ({ model }: typeof fine) => model.cubes.map(({ from, to, faces }) => [from, to, FACES.map((face) => faces[face].uv)]);
	expect(shape(fine).map(([from, to]) => [from, to])).toEqual(shape(coarse).map(([from, to]) => [from, to]));
	const [texture] = fine.model.textures;
	expect(texture.width).toBe(2 * fine.model.project.uvWidth);
	for (const c of fine.model.cubes) for (const face of ['north', 'south'] as const) {
		const [a, b, x, y] = c.faces[face].uv;
		expect([Math.abs(x - a), Math.abs(y - b)]).toEqual([c.to[0] - c.from[0], c.to[1] - c.from[1]]);
	}
	const { picture } = fine.plan.drawings[0], small = coarse.plan.drawings[0].picture, at = (p: typeof picture, x: number, y: number) => p.data.subarray((y * p.w + x) * 4, (y * p.w + x) * 4 + 4).join();
	expect([picture.w, picture.h]).toEqual([small.w * 2, small.h * 2]);
	let differ = 0;
	for (let y = 0; y < small.h; y++) for (let x = 0; x < small.w; x++) {
		const own = [0, 1, 2, 3].map((i) => at(picture, x * 2 + (i & 1), y * 2 + (i >> 1)));
		// Nothing of a filled pixel is empty, and nothing beside the outline is filled.
		expect(own.every((c) => c.endsWith(',255'))).toBe(at(small, x, y).endsWith(',255'));
		if (new Set(own).size > 1) differ++;
	}
	expect(differ).toBeGreaterThan(10);
});

test('a second call touches only the parts it names', () => {
	const reading = axe(), { plan, model } = trace(block(), reading, PARTS);
	reading.note = plan.note;
	const again = planTrace(model, reading, plan.note.parts, { label: 'x', detail: 'showpiece', named: ['stone'] });
	const names = new Map(model.cubes.map((c) => [c.uuid, c.name]));
	for (const uuid of again.sketch.remove) expect(names.get(uuid)).toMatch(/^stone/);
	// Taking pixels from a neighbour builds that one again, and says so.
	const taken = planTrace(model, reading, [...plan.note.parts, { name: 'knob', area: [[16, 29], [24, 29], [24, 32], [16, 32]], role: 'mass' }], { label: 'x', detail: 'standard', named: ['knob'] });
	expect(taken.lines.join('\n')).toMatch(/shaft was built again too/);
	expect(taken.lines.join('\n')).not.toMatch(/head was built again/);
});

test('rows repaint, empty and fill at their place in the grid, and stay there', () => {
	const reading = read(lantern(), note, { size: 40 }), blade: PartInput = { name: 'blade', area: 'rest', role: 'blade', ramp: 'glass' };
	const first = trace(gecko(), reading, [blade]).plan, { x, y, rows } = first.drawings[0];
	const second = trace(gecko(), reading, [{ ...blade, rows: ['_'.repeat(rows[0].length), '1'.repeat(3)] }]).plan;
	expect(second.note.parts[0].rows_at).toEqual([x, y]);
	const d = second.drawings[0];
	expect(d.y).toBe(y + 1);
	expect(d.rows[0].slice(x - d.x < 0 ? 0 : x - d.x)).toMatch(/^111/);
	expect(() => trace(gecko(), reading, [{ ...blade, rows: ['z'] }])).toThrow(/stands for no colour|not a colour/);
});

test('the thing is cut out of its background, its shine is not part of it, and it stands upright', () => {
	const cut = cutOut(lantern()), axis = longAxis(cut);
	expect(cut.background).toBe('plain');
	expect(groups(420, 420, (i) => cut.solid[i] === 1)).toHaveLength(1);
	expect(cut.solid[0]).toBe(0);
	expect(cut.glowColor).toBeDefined();
	expect(axis.angle).toBeGreaterThan(40);
	expect(axis.angle).toBeLessThan(50);
	const reading = read(lantern(), note, { size: 40 });
	expect([reading.frame.h, reading.frame.w < 14]).toEqual([40, true]);
});

test('grid and picture positions are the same thing seen from two sides', () => {
	const frame = layGrid(cutOut(lantern()), 31, { height: 33 });
	for (const p of [[0, 0], [3.5, 20], [7, 1]] as const) toGrid(frame, toPicture(frame, p)).forEach((v, i) => expect(v).toBeCloseTo(p[i], 6));
});

test('traced from a picture: turned upright, few boxes, and close to the picture', () => {
	const reading = read(lantern(), note, { size: 40 });
	const { plan, model } = trace(gecko(), reading, [{ name: 'blade', area: 'rest', role: 'blade', ramp: 'glass' }, { name: 'grip', area: [[0, 27], [16, 27], [16, 41], [0, 41]], role: 'grip', ramp: 'wood' }]);
	reading.note = plan.note;
	expect(model.cubes.length).toBeLessThan(30);
	const { outline, colour } = match(model, [], reading, 'front');
	expect(outline).toBeGreaterThan(0.8);
	// The default redraws in clear shapes with a bright edge. As close to the picture as it gets is finish picture.
	expect(colour).toBeGreaterThan(0.4);
	const plain = trace(gecko(), reading, plan.note.parts.map((part) => ({ ...part, finish: 'picture' as const })));
	// The drawn outline is not painted, so its pixels differ.
	expect(match(plain.model, [], reading, 'front').colour).toBeGreaterThan(0.68);
	expect(plan.palette.ramps.map(({ name }) => name).sort()).toEqual(['glass', 'wood']);
	// A model that is not like it gets no good mark.
	expect(match({ ...model, cubes: model.cubes.slice(0, 2) }, [], reading, 'front').outline).toBeLessThan(0.6);
});

test('a long blade is thinner at its free end than at the guard, whichever way up it is drawn', () => {
	const w = 9, h = 50, on = new Uint8Array(w * h), joined = new Uint8Array(w * h);
	for (let y = 0; y < h; y++) for (let x = 1; x < 8; x++) (y < 40 ? on : joined)[y * w + x] = 1;
	const body: Body = { form: 'sharp', depth: 4, edge: 1, bevel: 1, sides: ['left'], steps: 4 }, up = thickness({ w, h, on, joined }, body);
	const middle = [2, 14, 35].map((y) => up[y * w + 5]);
	expect(middle).toEqual([2, 3, 4]);
	const down = thickness({ w, h, on: on.slice().reverse(), joined: joined.slice().reverse() }, { ...body, sides: ['right'] });
	expect([...down].reverse()).toEqual([...up]);
});

test('a weapon is as thin as hand-made ones, however broad the picture is, and half pixels keep the colours of their part', () => {
	// 11 x 48: a red blade, a green guard as wide as everything, a blue grip.
	const rows = Array.from({ length: 48 }, (_, y) => (y < 28 ? '..rrrrrrr..' : y < 36 ? 'ggggggggggg' : '....bbb....')), colors = { r: '#c03030', g: '#30a040', b: '#3050c0' };
	const parts: PartInput[] = [{ name: 'blade', area: [[0, 0], [11, 0], [11, 28], [0, 28]], role: 'blade' }, { name: 'guard', area: [[0, 28], [11, 28], [11, 36], [0, 36]], role: 'mass' }, { name: 'grip', area: 'rest', role: 'grip' }];
	const reading = read(fromRows(rows, colors), note, { size: 48 });
	for (const pixels of [1, 2]) {
		const { plan, model } = trace(gecko(), reading, parts, { detail: 'detailed', pixels }), deep = (name: string) => Math.max(...model.cubes.filter((c) => c.name.startsWith(name)).map((c) => c.to[2] - c.from[2]));
		expect([deep('blade'), deep('guard'), deep('grip')]).toEqual([2, 3, 2.5]);
		expect(plan.lines.join()).not.toContain('Thicker than');
		for (const [name, i] of [['blade', 0], ['guard', 1], ['grip', 2]] as const) for (const cube of model.cubes.filter((c) => c.name.startsWith(name))) for (const face of FACES) for (const { color } of painted(model, cube, face)) {
			const rgb = color.split(',').slice(0, 3).map(Number);
			expect(rgb.indexOf(Math.max(...rgb)), `${cube.name} ${face} ${color}`).toBe(i);
		}
	}
	const thick = trace(gecko(), reading, [{ ...parts[0], depth: 5 }, ...parts.slice(1)]);
	expect(thick.plan.lines.join()).toContain('Thicker than on hand-made weapons of this length: blade 5 (usual 2, at most 2)');
});

test('a body is as deep as it is wide, round or square, also next to a blade', () => {
	const rows = Array.from({ length: 48 }, (_, y) => (y < 28 ? '.rrrrrrrrrr' : '....bbb....')), reading = read(fromRows(rows, { r: '#c03030', b: '#3050c0' }), note, { size: 48 });
	const parts = (cross: 'round' | 'square'): PartInput[] => [{ name: 'body', area: [[0, 0], [11, 0], [11, 28], [0, 28]], role: 'body', cross }, { name: 'grip', area: 'rest', role: 'grip' }];
	const deep = (cross: 'round' | 'square') => trace(gecko(), reading, parts(cross), { detail: 'detailed' }).model.cubes.filter((c) => c.name.startsWith('body')).map((c) => c.to[2] - c.from[2]);
	expect(Math.max(...deep('round'))).toBeGreaterThanOrEqual(9);
	expect(Math.min(...deep('round'))).toBeLessThan(8);
	// A ferrule on a shaft is wider than tall. It is a ring, not a stick that lies there.
	const ring = trace(gecko(), read(fromRows(Array.from({ length: 48 }, (_, y) => (y > 20 && y < 24 ? '.rrrrrrrrr.' : '....bbb....')), { r: '#c03030', b: '#3050c0' }), note, { size: 48 }), [{ name: 'ring', area: [[0, 21], [11, 21], [11, 24], [0, 24]], role: 'body', cross: 'square' }, { name: 'grip', area: 'rest', role: 'grip' }], { detail: 'detailed' });
	expect(Math.max(...ring.model.cubes.filter((c) => c.name.startsWith('ring')).map((c) => c.to[2] - c.from[2]))).toBeGreaterThan(7);
	expect(deep('square')).toEqual([10]);
});

test('a bent claw becomes a few straight pieces that get thinner and end at its tip', () => {
	const w = 200, pixels: number[] = [], roots: number[] = [];
	for (let i = 0; i < w * 200; i++) {
		const [x, y] = [(i % w) - 20, Math.floor(i / w) - 180], r = Math.hypot(x, y), a = Math.atan2(-y, x);
		if (a < 0 || a > Math.PI / 2 || Math.abs(r - 130) > 16 * (1 - a / 1.7)) continue;
		pixels.push(i);
		if (a < 0.02) roots.push(i);
	}
	const line = spine(pixels, w, roots)!, list = segments({ points: line.points.map(([x, y]) => [x / 10, y / 10]), widths: line.widths.map((v) => v / 10) }, 4);
	expect(line.length).toBeGreaterThan(150);
	expect(list.length).toBeGreaterThanOrEqual(3);
	expect(list.every(({ direction }) => direction % 22.5 === 0)).toBe(true);
	for (let i = 1; i < list.length; i++) expect(list[i].width).toBeLessThanOrEqual(list[i - 1].width);
	const last = list[list.length - 1], a = (last.direction * Math.PI) / 180, tip = [last.at[0] + Math.sin(a) * last.length, last.at[1] - Math.cos(a) * last.length];
	expect(Math.hypot(tip[0] - 2, tip[1] - 5)).toBeLessThan(2.5);
});

test('a side seen at an angle is straightened, corner on corner', () => {
	const corners: [number, number][] = [[10, 12], [50, 4], [54, 60], [8, 44]], place = straighten(corners);
	([[0, 0], [1, 0], [1, 1], [0, 1]] as const).forEach(([s, t], i) => place(s, t).forEach((v, k) => expect(v).toBeCloseTo(corners[i][k], 6)));
});

const laid = (): Snapshot => {
	const model = block({ cubes: [cube(9, 'body', { from: [2, 0, 4], to: [14, 8, 12] })] }), [body] = model.cubes;
	const texture = { kind: 'texture' as const, ref: 'skin~000001', uuid: 'skin', name: 'skin', width: 64, height: 64, uvWidth: 64, uvHeight: 64, renderMode: 'default', hash: '' };
	const place: Record<string, [number, number, number, number]> = { north: [0, 0, 12, 8], south: [12, 0, 24, 8], west: [24, 0, 32, 8], east: [32, 0, 40, 8], up: [0, 10, 12, 18], down: [12, 10, 24, 18] };
	for (const face of FACES) body.faces[face] = { ...body.faces[face], uv: place[face], texture: texture.ref, enabled: true, rotation: 0 };
	return { ...model, project: { ...model.project, uvWidth: 64, uvHeight: 64 }, textures: [texture], pixels: { [texture.ref]: new Uint8Array(64 * 64 * 4) } };
};
test('a sprite laid on a side by its corners keeps its pixels, mirrored where asked', () => {
	const rows = ['aabbccddeeff', 'abcdefabcdef', 'ffeeddccbbaa', 'aaaaaabbbbbb', 'abababababab', 'cccccccccccc', 'defdefdefdef', 'fedcbafedcba'], legend = Object.fromEntries([...'abcdef'].map((c, i) => [c, `#${(0x204060 + i * 0x181410).toString(16)}`]));
	const reading = read(fromRows(rows, legend), { ...note, kind: 'sprite' }, {}), snapshot = laid();
	const { sketch } = planSkin(snapshot, reading, [{ face: 'body.north', corners: [[0, 0], [12, 0], [12, 8], [0, 8]], mirror: ['body.south'], ramp: 'x' }], { label: 'x' });
	const model = after(snapshot, sketch), read_ = (face: 'north' | 'south') => {
		const spots = new Map(painted(model, model.cubes[0], face).map(({ at, color }) => [`${face === 'north' ? 14 - at[0] - 0.5 : at[0] - 2 - 0.5},${8 - at[1] - 0.5}`, hex(color)]));
		return rows.map((row, y) => [...row].map((_, x) => Object.keys(legend).find((c) => legend[c] === spots.get(`${x},${y}`))).join(''));
	};
	expect(read_('north')).toEqual(rows);
	expect(read_('south')).toEqual(rows.map((row) => [...row].reverse().join('')));
});
test('a straight view paints all sides, and carries its bands around the corner', () => {
	const w = 240, h = 160, data = new Uint8Array(w * h * 4).fill(255);
	// Blue above, darker below, on white: a box of 12 to 8.
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x >= 30 && x < 210 && y >= 20 && y < 140) data.set(y < 80 ? [90, 150, 220, 255] : [30, 70, 130, 255], (y * w + x) * 4);
	const snapshot = laid(), { sketch } = planSkin(snapshot, read({ w, h, data }, note, { size: 12 }), [], { label: 'x', wrap: { view: 'front' } }), model = after(snapshot, sketch);
	const light = (face: (typeof FACES)[number], up: boolean) => painted(model, model.cubes[0], face).filter(({ at }) => at[1] > 4 === up).reduce((sum, { color }) => sum + Number(color.split(',')[2]), 0);
	for (const face of ['north', 'south', 'east', 'west'] as const) expect(light(face, true), face).toBeGreaterThan(light(face, false) * 1.2);
	for (const face of FACES) expect(painted(model, model.cubes[0], face)).toHaveLength(face === 'up' || face === 'down' ? 96 : face === 'north' || face === 'south' ? 96 : 64);
});
