import { expect, test } from 'vitest';
import { block, gecko } from '../../flat/test/help.ts';
import { cutOut } from '../cutout.ts';
import { accents, acrossOf, clusters, finish, type Surface } from '../finish.ts';
import { groups, toLab, type Lab, type Source } from '../picture.ts';
import { planTrace } from '../plan.ts';
import type { PartInput } from '../schema.ts';
import { read } from '../state.ts';
import { after } from './apply.ts';
import { AXE, AXE_COLORS, fromRows } from './pictures.ts';

/** Always the same noise. */
function noise(seed = 7) {
	let s = seed;
	return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}
function board(w: number, h: number, light: (x: number, y: number) => number, fine = 2): Surface {
	return { w, h, fine, on: new Uint8Array(w * h).fill(1), light: Float32Array.from({ length: w * h }, (_, k) => Math.max(0, Math.min(1, light(k % w, Math.floor(k / w))))) };
}
const mean = (out: Uint8Array, wanted: (k: number) => boolean) => {
	const own = [...out].filter((_, k) => wanted(k));
	return own.reduce((a, b) => a + b, 0) / own.length;
};

test('noise becomes a few patches, and a real step in the light stays where it is', () => {
	const random = noise(), surface = board(24, 24, (x) => (x < 12 ? 0.3 : 0.7) + (random() - 0.5) * 0.3);
	const raw = Uint8Array.from(surface.light, (v) => Math.round(v * 4)), out = finish('soft', surface, 5);
	const patches = (shades: Uint8Array) => [0, 1, 2, 3, 4].reduce((n, shade) => n + groups(24, 24, (k) => shades[k] === shade, false).length, 0);
	expect(patches(raw)).toBeGreaterThan(50);
	expect(patches(out)).toBeLessThan(14);
	expect(mean(out, (k) => k % 24 > 13) - mean(out, (k) => k % 24 < 10)).toBeGreaterThan(1);
	for (const shade of [0, 1, 2, 3, 4]) for (const list of groups(24, 24, (k) => out[k] === shade, false)) expect(list.length).toBeGreaterThan(5);
});

test('a claw is dark at its root, light at its tip, and lit along one side, whatever the picture has for noise', () => {
	const random = noise(3), [w, h] = [6, 30], surface = board(w, h, (x) => 0.5 + (x > 2 ? 0.1 : -0.1) + (random() - 0.5) * 0.2);
	const out = finish('horn', { ...surface, along: Float32Array.from({ length: w * h }, (_, k) => 1 - Math.floor(k / w) / (h - 1)), across: acrossOf(surface) }, 5);
	const row = (k: number) => Math.floor(k / w);
	expect(mean(out, (k) => row(k) < 15) - mean(out, (k) => row(k) > 25)).toBeGreaterThan(1.2);
	expect(mean(out, (k) => k % w > 3) - mean(out, (k) => k % w < 1)).toBeGreaterThan(0.8);
});

test('scales repeat down the grip and point down in the middle', () => {
	const surface = board(10, 60, () => 0.5), out = finish('scales', surface, 5), dark = (x: number) => [...Array(60).keys()].filter((y) => out[y * 10 + x] <= 1);
	const middle = dark(5), side = dark(1);
	expect(middle.length).toBeGreaterThan(6);
	const gaps = middle.slice(1).map((y, i) => y - middle[i]).filter((gap) => gap > 1);
	expect(new Set(gaps).size).toBeLessThanOrEqual(2);
	expect(side.some((y) => !middle.includes(y))).toBe(true);
});

test('a blade has a bright edge around a heart that stays as light as in the picture', () => {
	const inside = Float32Array.from({ length: 24 * 60 }, (_, k) => (Math.min(k % 24, 23 - (k % 24)) + 1) / 2);
	for (const heart of [0.15, 0.6]) {
		const out = finish('blade', { ...board(24, 60, () => heart), inside }, 6);
		expect(mean(out, (k) => k % 24 === 0)).toBeGreaterThanOrEqual(4);
		expect(mean(out, (k) => k % 24 === 12)).toBeCloseTo(Math.round(heart * 0.85 * 5), 0);
	}
});

test('patches below the limit go to a neighbour, larger ones stay', () => {
	const on = new Uint8Array(36).fill(1), shades = new Uint8Array(36).fill(2);
	shades[7] = 4;
	for (const k of [21, 22, 27, 28]) shades[k] = 0;
	const out = clusters({ w: 6, h: 6, on }, shades, 4);
	expect(out[7]).toBe(2);
	expect(out[21]).toBe(0);
});

test('a glowing crack in black armour takes the colours of the glow, a speck does not', () => {
	const armour = [toLab(20, 18, 28), toLab(60, 55, 70), toLab(110, 100, 120)], glow = [toLab(60, 20, 100), toLab(190, 90, 230), toLab(240, 200, 255)];
	const colors: Lab[] = Array.from({ length: 200 }, () => armour[1]);
	for (let i = 0; i < 9; i++) colors[i * 20 + 5 + (i % 2)] = toLab(150, 95, 175);
	colors[199] = toLab(150, 95, 175);
	const out = accents({ w: 20, h: 10, on: new Uint8Array(200).fill(1), fine: 2 }, colors, armour, [glow]);
	expect([...out].filter((v) => v === 0)).toHaveLength(9);
	expect(out[199]).toBe(-1);
});

/** A red pot on a wooden table whose grain has much of its red. */
function photo(): Source {
	const [w, h] = [160, 140], data = new Uint8Array(w * h * 4), random = noise(11);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const pot = Math.hypot((x - 80) / 40, (y - 70) / 50) < 1, grain = Math.sin(y * 0.7 + Math.sin(x * 0.05) * 3) * 25 + random() * 30;
		data.set(pot ? [150 + random() * 20 - Math.abs(x - 70) * 0.8, 25, 20, 255] : [150 + grain, 95 + grain * 0.7, 50 + grain * 0.4, 255], (y * w + x) * 4);
	}
	return { w, h, data };
}
test('in a photo a rough outline is enough: what the table shares is cut away, the pot stays whole', () => {
	const around = Array.from({ length: 16 }, (_, i) => [80 + Math.cos((i * Math.PI) / 8) * 45, 70 + Math.sin((i * Math.PI) / 8) * 55] as const);
	const { solid, background } = cutOut(photo(), { around }), inside = (k: number) => Math.hypot(((k % 160) - 80) / 40, (Math.floor(k / 160) - 70) / 50) < 1;
	expect(background).toBe('busy');
	const share = (wanted: (k: number) => boolean) => [...solid].filter((v, k) => v && wanted(k)).length / [...solid].filter((_, k) => wanted(k)).length;
	expect(share(inside)).toBeGreaterThan(0.97);
	expect([...solid].filter((v, k) => v && !inside(k)).length / solid.length).toBeLessThan(0.02);
	expect(groups(160, 140, (k) => solid[k] === 1)).toHaveLength(1);
});

const note = { picture: 'x.png', empty: [], solid: [], parts: [], built: {} };
/** An arm with a bent claw, drawn large on white. */
function claw(): Source {
	const [w, h] = [300, 300], data = new Uint8Array(w * h * 4).fill(255);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		const r = Math.hypot(x - 90, y - 250), a = Math.atan2(250 - y, x - 90);
		if (y > 235 && y < 285 && x > 60 && x < 290) data.set([40, 36, 48, 255], (y * w + x) * 4);
		else if (a > 0 && a < 1.5 && Math.abs(r - 170) < 17 * (1 - a / 1.6)) data.set([200, 190, 170, 255], (y * w + x) * 4);
	}
	return { w, h, data };
}
test('a claw that is too small for the model can be made larger, from its root', () => {
	const reading = read(claw(), note, { size: 24, up: 'as_is' }), top = (swell?: number) => {
		const parts: PartInput[] = [{ name: 'arm', area: 'rest', role: 'mass' }, { name: 'claw', area: [[-1, -1], [25, -1], [25, 19], [-1, 19]], role: 'spike', turn: 'follow', ...(swell ? { swell } : {}) }];
		const plan = planTrace(gecko(), reading, parts, { label: 'x', detail: 'standard', named: ['arm', 'claw'] }), own = after(gecko(), plan.sketch).cubes.filter(({ name }) => name.startsWith('claw'));
		expect(own.length).toBeGreaterThanOrEqual(2);
		expect(own.some(({ rotation }) => rotation[2] !== 0)).toBe(true);
		return own.reduce((sum, { from, to }) => sum + (to[1] - from[1]) * (to[0] - from[0]), 0);
	};
	expect(top(1.5)).toBeGreaterThan(top() * 1.5);
});

test('flat rests of neighbouring parts share one plane, so no slit opens between them', () => {
	const reading = read(fromRows(AXE, AXE_COLORS), note, {}), parts: PartInput[] = [{ name: 'head', area: [[4, 0], [16, 0], [16, 18], [4, 18]], role: 'blade' }, { name: 'shaft', area: 'rest', role: 'grip' }];
	const flat = after(block(), planTrace(block(), reading, parts, { label: 'x', detail: 'plain', named: ['head', 'shaft'] }).sketch).cubes.filter(({ from, to }) => from[2] === to[2]);
	expect(flat.length).toBeGreaterThan(1);
	expect(new Set(flat.map(({ from }) => from[2])).size).toBe(1);
});
