import type { Cube, Snapshot } from '@bbmcp/contract';
import { review } from '@bbmcp/quality';
import { expect, test } from 'vitest';
import { block, gecko } from '../../flat/test/help.ts';
import { cutOut } from '../cutout.ts';
import { richness, stairs } from '../edges.ts';
import { describe, match } from '../match.ts';
import { planTrace } from '../plan.ts';
import type { PartInput } from '../schema.ts';
import { cover, distance, fill, loopsOf, runsOf } from '../smooth.ts';
import { read, type Reading } from '../state.ts';
import type { Source } from '../picture.ts';
import { after } from './apply.ts';
import { drawn, fromRows, sickle } from './pictures.ts';

const note = { picture: 'x.png', empty: [], solid: [], parts: [], built: {} };
const look = (source: Source, size: number) => read(source, note, { size, up: 'as_is' });
const trace = (snapshot: Snapshot, reading: Reading, parts: PartInput[], more: object = {}) => {
	const plan = planTrace(snapshot, reading, parts, { label: 'test', detail: 'detailed', style: 'smooth', named: parts.map(({ name }) => name), ...more });
	reading.note = { ...plan.note, style: 'smooth' };
	const model = after(snapshot, plan.sketch);
	model.meta.ext = { reference: reading.note };
	return { plan, model, seen: match(model, [], reading, 'front') };
};
const deep = (cube: Cube) => cube.to[2] - cube.from[2], sizes = (cube: Cube) => [cube.to[0] - cube.from[0], cube.to[1] - cube.from[1]].sort((a, b) => a - b);

/** A plank that leans by 11 degrees. */
const leaning = () => { const a = (11 * Math.PI) / 180, [c, s] = [Math.cos(a), Math.sin(a)]; return drawn(300, 640, [{ color: '#7a5230', points: ([[-40, -280], [40, -280], [40, 280], [-40, 280]] as const).map(([x, y]) => [150 + x * c - y * s, 320 + x * s + y * c]) }]); };

test('a straight slanted edge is one box turned like it, not a staircase', () => {
	const smooth = trace(gecko(), look(leaning(), 48), [{ name: 'plank', area: 'rest', role: 'plate' }]), pixel = trace(gecko(), look(leaning(), 48), [{ name: 'plank', area: 'rest', role: 'plate' }], { style: 'pixel' });
	expect(smooth.model.cubes.length).toBeLessThan(3);
	expect(Math.abs(smooth.model.cubes[0].rotation[2])).toBeCloseTo(11, 0);
	expect(smooth.seen.stairs).toEqual([]);
	expect(smooth.seen.outline).toBeGreaterThan(0.95);
	expect(pixel.seen.stairs.length).toBeGreaterThan(1);
	expect(pixel.seen.shape).toBeLessThan(smooth.seen.shape - 20);
});

test('a claw gets narrower and thinner to a point, in one piece', () => {
	const { model, seen } = trace(gecko(), look(drawn(500, 500, [{ color: '#6b4f2a', points: sickle([60, 440], 340, 110, 0, -88) }]), 40), [{ name: 'claw', area: 'rest', role: 'spike', depth: 3 }]);
	expect(model.cubes.length).toBeGreaterThanOrEqual(3);
	expect(model.cubes.length).toBeLessThan(25);
	expect([seen.loose, seen.stairs]).toEqual([[], []]);
	expect(seen.outline).toBeGreaterThan(0.86);
	const list = [...model.cubes].sort((a, b) => sizes(b)[0] - sizes(a)[0]);
	expect(sizes(list[0])[0]).toBeGreaterThan(2 * sizes(list[list.length - 1])[0]);
	expect(Math.max(...model.cubes.map(deep))).toBeGreaterThan(1.5 * Math.min(...model.cubes.map(deep)));
});

test('a blade has a thin edge around a thick heart, and no two faces fight', () => {
	const blade = drawn(260, 760, [{ color: '#5a6f86', points: [[60, 700], [40, 240], [130, 30], [215, 250], [190, 700]] }, { color: '#3c2a1c', points: [[100, 690], [150, 690], [152, 755], [98, 755]] }]);
	for (const make of [gecko, block]) {
		const { model } = trace(make(), look(blade, 46), [{ name: 'blade', area: 'rest', role: 'blade' }, { name: 'grip', area: [[4, 42], [10, 42], [10, 47], [4, 47]], role: 'grip' }]);
		const own = model.cubes.filter(({ name }) => name.startsWith('blade')), depths = own.map(deep);
		expect(Math.min(...depths)).toBeLessThan(0.7 * Math.max(...depths));
		// The outermost boxes are the thin ones.
		const lowest = own.reduce((a, b) => (Math.min(...a.from) < Math.min(...b.from) ? a : b));
		expect(deep(lowest)).toBeLessThan(Math.max(...depths));
		expect(review(model, { stage: 'form', rules: ['geo.zfight', 'geo.odd_angle', 'geo.subpixel', 'geo.budget'] }).findings).toEqual([]);
		if (make === block) for (const { rotation } of model.cubes) expect(Math.abs(rotation[2] / 22.5 - Math.round(rotation[2] / 22.5))).toBeLessThan(1e-6);
	}
});

test('a hand with two claws keeps both, each with its tip', () => {
	const hand = drawn(500, 500, [{ color: '#6b4f2a', points: [[210, 60], [290, 60], [280, 260], [220, 260]] }, { color: '#6b4f2a', points: sickle([90, 240], 160, 70, 0, 75) }, { color: '#6b4f2a', points: sickle([410, 240], 160, 70, 180, 105) }]);
	const { model, seen } = trace(gecko(), look(hand, 40), [{ name: 'hand', area: 'rest', role: 'spike' }]), middle = (cube: Cube) => (cube.from[0] + cube.to[0]) / 2;
	expect(seen.outline).toBeGreaterThan(0.8);
	expect(seen.loose).toEqual([]);
	const low = model.cubes.filter((cube) => cube.from[1] < 14).map(middle), centre = (Math.min(...low) + Math.max(...low)) / 2;
	expect([low.some((x) => x < centre - 5), low.some((x) => x > centre + 5)]).toEqual([true, true]);
});

test('a rim and a boss come out round, with a board between them', () => {
	const ring = (r: number) => Array.from({ length: 60 }, (_, i): [number, number] => [300 + r * Math.cos((i * Math.PI) / 30), 300 + r * Math.sin((i * Math.PI) / 30)]), area = (r: number) => ring(r).filter((_, i) => i % 3 === 0).map(([x, y]) => [((x - 20) / 560) * 30, ((y - 20) / 560) * 30] as [number, number]);
	for (const make of [gecko, block]) {
		const { model, seen } = trace(make(), look(drawn(600, 600, [{ color: '#56606c', points: ring(280) }, { color: '#7a5230', points: ring(225) }, { color: '#8792a0', points: ring(80) }]), 30), [{ name: 'rim', area: 'rest', role: 'plate', depth: 3 }, { name: 'board', area: area(225), role: 'plate', depth: 2 }, { name: 'boss', area: area(80), role: 'gem', depth: 5 }], { detail: 'standard' });
		const rim = model.cubes.filter(({ name }) => name.startsWith('rim'));
		expect(rim).toHaveLength(16);
		expect(new Set(rim.map((cube) => sizes(cube).map((v) => Math.round(v * 10) / 10).join())).size).toBe(1);
		expect(seen.outline).toBeGreaterThan(0.95);
		expect(model.cubes.every(({ rotation }) => Math.abs(rotation[2]) <= 45)).toBe(true);
	}
});

test('an area drawn too tight still gets the whole claw', () => {
	const claw = drawn(400, 500, [{ color: '#4a3b2a', points: [[60, 460], [120, 40], [330, 470]] }]), tight: PartInput[] = [{ name: 'claw', area: [[6, 5], [21, 37], [3, 37]], role: 'spike' }];
	expect(trace(gecko(), look(claw, 40), tight).seen.outline).toBeGreaterThan(0.85);
});

test('what is alike on both sides stays alike', () => {
	const ring = Array.from({ length: 60 }, (_, i): [number, number] => [300 + 260 * Math.cos((i * Math.PI) / 30), 300 + 260 * Math.sin((i * Math.PI) / 30)]);
	const { model, seen } = trace(gecko(), look(drawn(600, 600, [{ color: '#8792a0', points: ring }]), 30), [{ name: 'disc', area: 'rest', role: 'plate' }], { detail: 'standard' });
	const middle = (cube: Cube) => (cube.from[0] + cube.to[0]) / 2, line = model.cubes.reduce((sum, cube) => sum + middle(cube), 0) / model.cubes.length;
	const off = model.cubes.map((cube) => middle(cube) - line).sort((a, b) => a - b);
	off.forEach((v, i) => expect(v + off[off.length - 1 - i]).toBeCloseTo(0, 0));
	expect(seen.outline).toBeGreaterThan(0.93);
	expect(model.cubes.length).toBeLessThan(26);
});

test('a strong shine around a dark thing is no part of its outline', () => {
	const w = 300, h = 500, data = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const off = Math.max(Math.abs(x - 150) - 60, Math.abs(y - 250) - 180), t = Math.max(0, 1 - off / 22), c = off <= 0 ? [24, 6, 8] : [255 - 25 * t, 255 - 215 * t, 255 - 205 * t];
		data.set([...c.map(Math.round), 255], (y * w + x) * 4);
	}
	const { solid } = cutOut({ w, h, data }), rows = [...solid.keys()].filter((i) => solid[i]).map((i) => i % w);
	expect(Math.min(...rows)).toBeGreaterThanOrEqual(87);
	expect(Math.max(...rows)).toBeLessThanOrEqual(213);
	// A thing that is red itself keeps its rim.
	const red = cutOut(drawn(300, 300, [{ color: '#d03030', points: [[80, 60], [220, 60], [220, 240], [80, 240]] }]));
	expect(red.solid.reduce((a, b) => a + b, 0)).toBeGreaterThan(140 * 180 * 0.97);
});

test('stairs are found in any direction, and a clean edge or a single notch is none', () => {
	const mask = (points: [number, number][]) => fill([points], { w: 480, h: 480, s: 12, x0: 0, y0: 0 }), turn = (points: [number, number][], by: number): [number, number][] => points.map(([x, y]) => [20 + (x - 20) * Math.cos(by) - (y - 20) * Math.sin(by), 20 + (x - 20) * Math.sin(by) + (y - 20) * Math.cos(by)]);
	const steps: [number, number][] = [[6, 32], [6, 26]];
	for (let i = 0; i < 6; i++) steps.push([8 + i * 2, 26 - i * 2], [8 + i * 2, 24 - i * 2]);
	const stair: [number, number][] = [...steps, [30, 14], [30, 32]];
	expect(stairs(mask(stair))[0].steps).toBeGreaterThanOrEqual(5);
	expect(stairs(mask(turn(stair, 0.4)))[0].steps).toBeGreaterThanOrEqual(5);
	expect(stairs(mask([[6, 32], [6, 26], [20, 12], [30, 14], [30, 32]]))).toEqual([]);
	expect(stairs(mask([[6, 32], [6, 10], [14, 10], [14, 12], [18, 12], [18, 10], [30, 10], [30, 32]]))).toEqual([]);
});

test('boxes stay inside the outline and fill nearly all of it', () => {
	const like = { w: 200, h: 200, s: 4, x0: 0, y0: 0 }, shape = fill([[[5, 40], [18, 4], [30, 9], [44, 38], [25, 30]]], like), loops = loopsOf(shape).map((loop) => runsOf(loop, 0.4)), inside = fill(loops, like);
	expect(loops[0].length).toBeLessThan(9);
	const slabs = cover({ loops, worth: { ...like, v: Float32Array.from(inside.v) }, least: 1, most: 30 }), filled = new Uint8Array(200 * 200), away = distance(like, (k) => inside.v[k] > 0);
	for (const { x, y, w, h, angle } of slabs) for (let u = -w / 2; u <= w / 2; u += 0.2) for (let v = -h / 2; v <= h / 2; v += 0.2) { const a = (angle * Math.PI) / 180; filled[Math.floor((y + v * Math.cos(a) + u * Math.sin(a)) * 4) * 200 + Math.floor((x + u * Math.cos(a) - v * Math.sin(a)) * 4)] = 1; }
	expect(Math.max(...away.filter((_, k) => filled[k]))).toBeLessThan(0.55);
	expect(filled.reduce((sum, v, k) => sum + (v & inside.v[k]), 0) / inside.v.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.93);
	expect(slabs.every((slab, i) => i === 0 || slab.gain <= slabs[i - 1].gain + 1e-6)).toBe(true);
});

test('a rich drawing asks for more detail than a plank', () => {
	expect(richness(look(leaning(), 48))).toBeLessThan(8);
	const star = Array.from({ length: 40 }, (_, i): [number, number] => { const r = i % 2 ? 150 : 270, a = (i * Math.PI) / 20; return [300 + r * Math.cos(a), 300 + r * Math.sin(a)]; });
	expect(richness(look(drawn(600, 600, [{ color: '#334455', points: star }]), 48))).toBeGreaterThan(30);
});

test('a sprite stays on its pixels, whatever the style', () => {
	const reading = read(fromRows(['..aa', '.aba', 'aba.', 'aa..'], { a: '#223344', b: '#88aacc' }), note, {});
	const { model } = trace(gecko(), reading, [{ name: 'gem', area: 'rest', role: 'plate' }]);
	expect(model.cubes.every(({ rotation }) => rotation.every((v) => v === 0))).toBe(true);
});

/** A shield as somebody draws it: dark outlines, a rim, a board of planks, a boss, a brass rivet. */
const shield = () => {
	const ring = (r: number, [x, y] = [350, 350]) => Array.from({ length: 72 }, (_, i): [number, number] => [x + r * Math.cos((i * Math.PI) / 36), y + r * Math.sin((i * Math.PI) / 36)]), ink = '#17130f', bar = (x: number): [number, number][] => [[x - 3, 100], [x + 3, 100], [x + 3, 600], [x - 3, 600]];
	return drawn(700, 700, [{ color: ink, points: ring(306) }, { color: '#7d8691', points: ring(300) }, { color: ink, points: ring(262) }, { color: '#7a4a26', points: ring(256) }, ...[206, 278, 350, 422, 494].map((x) => ({ color: '#4c2a15', points: bar(x) })), { color: ink, points: ring(98) }, { color: '#8e99a6', points: ring(92) }, { color: ink, points: ring(14, [457, 92]) }, { color: '#d8b45a', points: ring(11, [457, 92]) }]);
};
const round = (r: number): [number, number][] => Array.from({ length: 24 }, (_, i) => [21 + r * Math.cos((i * Math.PI) / 12), 21 + r * Math.sin((i * Math.PI) / 12)]);
const SHIELD: PartInput[] = [{ name: 'rim', area: 'rest', role: 'plate', depth: 3, ramp: 'steel' }, { name: 'planks', area: round(18), role: 'plate', depth: 2, ramp: 'wood', finish: 'picture' }, { name: 'boss', area: round(6.7), role: 'gem', ramp: 'steel' }, { name: 'rivet', area: [[27.4, 2.3], [29.4, 2.3], [29.4, 4.3], [27.4, 4.3]], role: 'gem', over: 0.5, ramp: 'brass' }];

test('planks in a rim stand upright, their corners lie under the rim, and nothing stays open', { timeout: 120_000 }, () => {
	for (const make of [gecko, block]) {
		const { model, seen } = trace(make(), look(shield(), 42), SHIELD, { detail: 'standard' }), planks = model.cubes.filter(({ name }) => name.startsWith('planks'));
		expect(planks.length).toBeGreaterThan(2);
		expect(planks.every(({ rotation }) => rotation[2] === 0)).toBe(true);
		const middle = (Math.min(...model.cubes.map((cube) => cube.from[0])) + Math.max(...model.cubes.map((cube) => cube.to[0]))) / 2, high = (Math.min(...planks.map((cube) => cube.from[1])) + Math.max(...planks.map((cube) => cube.to[1]))) / 2;
		const corner = Math.max(...planks.flatMap(({ from, to }) => [from[0], to[0]].flatMap((x) => [from[1], to[1]].map((y) => Math.hypot(x - middle, y - high)))));
		expect(corner).toBeLessThan(21);
		expect([seen.loose, seen.stairs]).toEqual([[], []]);
		expect(seen.outline).toBeGreaterThan(0.95);
	}
});

test('the drawn outline between two parts belongs to neither, and a rivet keeps its colour', () => {
	const { plan } = trace(gecko(), look(shield(), 42), SHIELD, { detail: 'standard' }), of = (name: string) => plan.drawings.find((drawing) => drawing.name === name)!.picture, colors = (name: string) => { const { data } = of(name), out: number[][] = []; for (let k = 0; k < data.length; k += 4) if (data[k + 3]) out.push([data[k], data[k + 1], data[k + 2]]); return out; };
	for (const name of ['rim', 'planks', 'boss']) expect(colors(name).filter(([r, g, b]) => r + g + b < 110)).toEqual([]);
	expect(colors('rivet').every(([r, , b]) => r > b + 40)).toBe(true);
	// The seams of the planks are lines of the thing itself.
	expect(new Set(colors('planks').map(String)).size).toBeGreaterThan(1);
});

test('a board drawn too small gets the wood that is left on its rim', () => {
	const { plan } = trace(gecko(), look(shield(), 42), SHIELD.map((part) => (part.name === 'planks' ? { ...part, area: round(16.6) } : part)), { detail: 'standard' }), { data } = plan.drawings.find(({ name }) => name === 'rim')!.picture;
	let brown = 0;
	for (let k = 0; k < data.length; k += 4) if (data[k + 3] && data[k] > data[k + 2] + 30) brown++;
	expect(brown).toBe(0);
});

test('a crescent has sharp tips, two clean edges and two arms alike, as one part or as two', () => {
	const arc = (high: number) => Array.from({ length: 41 }, (_, i): [number, number] => { const a = (i / 40) * Math.PI; return [300 - 262 * Math.cos(a), 330 - high * Math.sin(a)]; });
	const head = drawn(600, 420, [{ color: '#2f8f8c', points: [...arc(262), ...arc(150).reverse()] }]), arms: PartInput[] = [{ name: 'left', area: [[-1, -1], [22, -1], [22, 40], [-1, 40]], role: 'spike' }, { name: 'right', area: [[22, -1], [46, -1], [46, 40], [22, 40]], role: 'spike' }];
	for (const make of [gecko, block]) for (const parts of [arms, [{ name: 'head', area: 'rest', role: 'blade' }] as PartInput[]]) {
		const { model, seen } = trace(make(), look(head, 44), parts), boxes = model.cubes.map((cube) => ({ x: (cube.from[0] + cube.to[0]) / 2, y: (cube.from[1] + cube.to[1]) / 2, thin: sizes(cube)[0] }));
		expect([seen.loose, seen.stairs]).toEqual([[], []]);
		expect(seen.outline).toBeGreaterThan(0.88);
		expect(model.cubes.length).toBeLessThan(44);
		const middle = (Math.min(...boxes.map(({ x }) => x)) + Math.max(...boxes.map(({ x }) => x))) / 2;
		// The boxes along the edges are mirror images. Only what fills a slit behind them may differ.
		if (parts === arms) expect(boxes.filter(({ x, y }) => boxes.some((other) => Math.hypot(other.x - (2 * middle - x), other.y - y) < 0.6)).length / boxes.length).toBeGreaterThan(0.75);
		if (make === block) for (const { rotation } of model.cubes) expect(Math.abs(rotation[2] / 22.5 - Math.round(rotation[2] / 22.5))).toBeLessThan(1e-6);
	}
});

test('nobody is told to trace smooth what is smooth already', () => {
	const { seen } = trace(gecko(), look(leaning(), 48), [{ name: 'plank', area: 'rest', role: 'plate' }], { style: 'pixel' }), text = (smooth: boolean) => describe({ ...seen, smooth }).join(' ');
	expect(seen.stairs.length).toBeGreaterThan(1);
	expect(text(false)).toContain('bb_trace with style smooth');
	expect(text(true)).not.toContain('bb_trace with style smooth');
});

test('sides that share one drawing, mirrored, show it and not what lies beside it', () => {
	const { model } = trace(gecko(), look(shield(), 42), SHIELD, { detail: 'standard' }), { width, ref } = model.textures[0], data = model.pixels![ref], scale = width / model.project.uvWidth;
	for (const { name, faces } of model.cubes) for (const { uv, texture } of [faces.north, faces.south]) {
		if (texture === null) continue;
		const [x, y] = [((uv[0] + uv[2]) / 2) * scale, ((uv[1] + uv[3]) / 2) * scale], solid = [0.1, 0.5, 0.9].every((t) => data[(Math.floor(y) * width + Math.floor((uv[0] + (uv[2] - uv[0]) * t) * scale)) * 4 + 3] === 255);
		expect([name, solid, x > 0]).toEqual([name, true, true]);
	}
});
