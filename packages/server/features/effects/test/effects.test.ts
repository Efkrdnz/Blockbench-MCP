import { FACES, type Cube, type FaceName, type Snapshot, type Vec3 } from '@bbmcp/contract';
import { expect, test } from 'vitest';
import { bone, cube } from '../../../../contract/fixtures/build.ts';
import { block, gecko, painted, vanilla } from '../../flat/test/help.ts';
import { applied } from '../../modeling/test/help.ts';
import { limitsOf } from '../../modeling/snap.ts';
import { z } from '../../../core/api.ts';
import { inside, measure } from '../body.ts';
import { SPREAD } from '../gas.ts';
import { animate, type Style } from '../kinds.ts';
import { planEffects } from '../plan.ts';
import { input, KINDS } from '../schema.ts';
import { around, normalOf, pointAt, type Plane } from '../sheets.ts';

type Ask = z.input<z.ZodObject<typeof input>>;
const parse = (ask: Omit<Ask, 'label'>) => z.strictObject(input).parse({ label: 'test', ...ask });
/** Leans to the side as it goes up. */
const steps = [0, 1, 2, 3, 4].map((i) => cube(i + 1, `blade_${i}`, { from: [10 - i * 2, i * 6, 7], to: [18 - i * 2, i * 6 + 6, 9] }));
const texture = (extra = {}) => ({ kind: 'texture' as const, ref: 'skin~0000aa', uuid: '0000aa00-0000-0000-0000-000000000000', name: 'skin.png', width: 64, height: 64, uvWidth: 64, uvHeight: 64, renderMode: 'default', hash: 'x', ...extra });
const with_ = (snapshot: Snapshot): Snapshot => ({ ...snapshot, project: { ...snapshot.project, uvWidth: 64, uvHeight: 64 }, textures: [texture()], pixels: { 'skin~0000aa': new Uint8Array(64 * 64 * 4) } });
const blade = () => with_(block({ cubes: steps }));
const beast = (make = gecko) => with_(make({
	bones: [bone(20, 'root'), bone(21, 'body', { parent: bone(20, 'root').ref, pivot: [0, 8, 0], rotation: [0, 25, 0] })],
	cubes: [cube(1, 'trunk', { parent: bone(21, 'body').ref, from: [-6, 4, -8], to: [6, 16, 8] }), cube(2, 'head', { parent: bone(21, 'body').ref, from: [-4, 10, -15], to: [4, 18, -8] })],
}));

function planes(snapshot: Snapshot, style: Partial<Style> = {}, reach = 5, fine = 1): { plane: Plane; frames: Uint8Array[] }[] {
	const body = measure(snapshot, ['*'], undefined);
	const burns = style.kind === 'aura' || style.kind === 'flame' ? { flow: [0, 1, 0] as Vec3, spread: reach * SPREAD, lee: style.kind === 'aura' } : undefined;
	return around(body, reach, !burns, 6, { limits: limitsOf(snapshot), fine, order: snapshot.project.eulerOrder }, burns)
		.map((plane, i) => ({ plane, frames: animate(plane, { kind: 'electric', strength: 'normal', frames: 8, seconds: 0.8, reach: reach * fine, flow: [0, -1], courses: [], seed: `s${i}`, ...style }) }));
}
const spots = ({ plane, frames }: { plane: Plane; frames: Uint8Array[] }) => frames.flatMap((frame, f) => [...frame].flatMap((level, i) => (level ? [{ f, level, x: i % plane.w, y: Math.floor(i / plane.w), at: pointAt(plane, (i % plane.w) + 0.5, Math.floor(i / plane.w) + 0.5) }] : [])));

test.each([['blade', blade], ['beast', beast]] as const)('%s: nothing is drawn inside the body, and every plane shows something', (_name, make) => {
	for (const kind of ['electric', 'aura', 'flame', 'sparks', 'smoke'] as const) for (const fine of [1, 2]) {
		const snapshot = make(), body = measure(snapshot, ['*'], undefined);
		for (const one of planes(snapshot, { kind }, 5, fine)) {
			if (kind !== 'electric' && one.plane.role === 'skin') continue;
			const all = spots(one);
			// Smoke off the tip of a blade leaves the room the format has.
			if (kind !== 'smoke' || one.plane.role === 'rim') expect(all.length, `${kind} ${one.plane.role}`).toBeGreaterThan(8);
			expect(all.filter(({ at }) => inside(body.all, at)).length).toBe(0);
		}
	}
});

test('a thin body is seen to flicker from its edge as well', () => {
	const across = planes(blade()).filter(({ plane }) => plane.role === 'spine');
	expect(across.length).toBeGreaterThan(0);
	// From the side only what stands off in z counts.
	const seen = across.flatMap((one) => spots(one).filter(({ at }) => at[2] < 6.9 || at[2] > 9.1));
	expect(new Set(seen.map(({ f }) => f)).size).toBeGreaterThanOrEqual(6);
	expect(across.every(({ plane }) => Math.abs(normalOf(plane)[2]) < 1e-6)).toBe(true);
	// It follows the lean of the blade with an angle the format has.
	expect(across.every(({ plane }) => plane.rotation.every((v) => v % 22.5 === 0))).toBe(true);
	expect(across.some(({ plane }) => plane.rotation[2] === 22.5)).toBe(true);
});

test('both flat sides have bolts of their own, just above the surface', () => {
	const skins = planes(blade()).filter(({ plane }) => plane.role === 'skin');
	expect(skins.map(({ plane }) => plane.facing).sort()).toEqual(['north', 'south']);
	expect(skins.map(({ plane }) => plane.at[2]).sort((a, b) => a - b)).toEqual([6.7, 9.3]);
	for (const one of skins) expect(spots(one).filter(({ x, y }) => one.plane.shape[y * one.plane.w + x]).length).toBeGreaterThan(60);
});

test('bolts change shape instead of sliding', () => {
	for (const { plane: { w, h }, frames } of planes(blade())) for (let f = 0; f < 8; f++) {
		const [a, b] = [frames[f], frames[(f + 1) % 8]], [m, n] = [a, b].map((frame) => frame.filter(Boolean).length);
		if (m < 25 || n < 25) continue;
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
			let same = 0;
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x] && b[(y + dy) * w + x + dx] && x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) same++;
			expect(same / (m + n - same)).toBeLessThan(0.6);
		}
	}
});
test('a strike has a bright core with a coloured side, and dies out in pieces', () => {
	const levels = [0, 0, 0, 0];
	for (const one of planes(blade())) for (const { level } of spots(one)) levels[level]++;
	expect(levels[3]).toBeGreaterThan(100);
	expect(levels[2]).toBeGreaterThan(levels[3] * 0.5);
	expect(levels[1]).toBeGreaterThan(20);
});
/* ---------- fire ---------- */

/** The blade without the borders of a block. */
const free = () => with_(gecko({ cubes: steps }));
test('fire on a blade is held at both edges, by two sheets each that lean to opposite sides', () => {
	const sheets = planes(free(), { kind: 'flame', frames: 16, seconds: 1.6 }, 6);
	expect(sheets.map(({ plane }) => plane.role)).toEqual(['lean', 'lean', 'lean', 'lean']);
	const sides_: number[] = [];
	for (const one of sheets) {
		const all = spots(one), low = all.filter(({ at }) => Math.abs(at[2] - 8) < 1.2), z = all.map(({ at }) => at[2] - 8);
		// It starts at the edge, in the middle of the blade, and ends in front of it or behind it.
		expect(low.length).toBeGreaterThan(100);
		expect(Math.max(...z.map(Math.abs))).toBeGreaterThan(2);
		sides_.push(Math.sign(z.reduce((sum, v) => sum + v, 0)));
	}
	expect([...sides_].sort()).toEqual([-1, -1, 1, 1]);
	// A blade that lies flat burns upwards only.
	const lying = with_(gecko({ cubes: [cube(1, 'bar', { from: [-10, 4, 7], to: [20, 10, 9] })] }));
	expect(planes(lying, { kind: 'flame' }, 6)).toHaveLength(2);
	expect(planes(lying, { kind: 'aura' }, 6)).toHaveLength(4);
});
test('fire is broad and bright at its root and thin and dark at its end, not a cord of one width', () => {
	const bar = with_(gecko({ cubes: [cube(1, 'bar', { from: [-20, 0, 7], to: [20, 4, 9] })] }));
	for (const fine of [1, 2]) for (const one of planes(bar, { kind: 'flame', frames: 16, seconds: 1.6 }, 8, fine)) {
		const rows = new Map<number, number>(), heights = [0, 0, 0, 0, 0, 0].map(() => [0, 0]);
		for (const { level, at } of spots(one)) {
			const up = Math.floor((at[1] - 4) / 3);
			rows.set(up, (rows.get(up) ?? 0) + 1);
			heights[level] = [heights[level][0] + at[1], heights[level][1] + 1];
		}
		const [first, second, third, fourth] = [0, 1, 2, 3].map((row) => rows.get(row) ?? 0), mean = heights.map(([sum, n]) => sum / n);
		expect(first + second).toBeGreaterThan((third + fourth) * 2);
		expect(third).toBeGreaterThan(fourth);
		expect(mean[5]).toBeLessThan(mean[3]);
		expect(mean[3]).toBeLessThan(mean[1]);
	}
});
test('fire moves without a jump where the loop closes', () => {
	const [{ frames }] = planes(free(), { kind: 'flame', frames: 16, seconds: 1.6 }, 6);
	const change = frames.map((frame, f) => frame.reduce((sum, level, i) => sum + Number(level !== frames[(f + 1) % 16][i]), 0)), inside_ = change.slice(0, 15);
	expect(change[15]).toBeLessThan(Math.max(...inside_) * 1.15);
	expect(Math.min(...change)).toBeGreaterThan(20);
});
test('at the border of the format fire goes out instead of being cut', () => {
	for (const { plane, frames } of planes(with_(block({ cubes: steps.slice(0, 4) })), { kind: 'flame', frames: 16, seconds: 1.6 }, 8)) {
		if (!plane.ends[2]) continue;
		const row = (y: number) => frames.reduce((sum, frame) => sum + frame.subarray(y * plane.w, (y + 1) * plane.w).filter(Boolean).length, 0);
		expect(row(0)).toBeLessThan(row(6) * 0.6);
	}
});
test('an aura goes with the flow and stays within its reach', () => {
	const all = planes(free(), { kind: 'aura', frames: 16, seconds: 1.6 }, 6).flatMap(spots), top = all.filter(({ at }) => at[1] > 30).length, below = all.filter(({ at }) => at[1] < 0).length;
	expect(top).toBeGreaterThan(below * 2);
	expect(all.every(({ at }) => at[1] <= 30 + 6 * SPREAD + 1 && at[1] > -8)).toBe(true);
});
test('a line burns by itself: a ribbon to the side of the flow, a ring outwards on one plane', () => {
	const ring = Array.from({ length: 9 }, (_, i): Vec3 => [8 + Math.cos((i * Math.PI) / 4) * 8, 12 + Math.sin((i * Math.PI) / 4) * 8, 8]);
	const ask = (points: Vec3[], kind: 'flame' | 'aura') => planEffects(with_(gecko({ cubes: [] })), parse({ effects: [{ name: 'fire', kind, courses: [{ points }], reach: 5 }] }));
	expect(ask(ring, 'aura').scene.create).toHaveLength(1);
	expect(ask([[0, 8, 8], [8, 12, 8], [16, 8, 8]], 'flame').scene.create).toHaveLength(2);
	const { picture } = ask(ring, 'aura').sprites[0], middle = (Math.floor(picture.h / 2) * picture.w + Math.floor(picture.w / 2)) * 4;
	expect(picture.w).toBeGreaterThan(20);
	expect([picture.data, ...picture.more!].every((frame) => !frame[middle + 3])).toBe(true);
	expect(() => planEffects(blade(), parse({ effects: [{ name: 'fire', kind: 'flame', around: ['*'], courses: [{ points: ring }] }] }))).toThrow(/either around or courses/);
});
test('what stands on the ground has no effect below it, also when its bone is turned', () => {
	const snapshot = beast();
	for (const kind of ['electric', 'aura'] as const) for (const one of planes(snapshot, { kind })) expect(spots(one).every(({ at }) => at[1] > 4)).toBe(true);
});
test('the same seed draws the same, another one something else', () => {
	const ask = (seed: number) => JSON.stringify(planEffects(blade(), parse({ effects: [{ name: 'zap', kind: 'electric', around: ['blade_*'], seed }] })).scene.strips[0].patches);
	expect(ask(1)).toBe(ask(1));
	expect(ask(1)).not.toBe(ask(2));
});

/* ---------- into the model ---------- */

/** Does to a snapshot what the plugin does to Blockbench, one frame at a time. */
function after(snapshot: Snapshot, ask: Omit<Ask, 'label'>, frame = 0): Snapshot {
	const { scene } = planEffects(snapshot, parse(ask)), [w, h] = scene.size ?? [snapshot.project.uvWidth, snapshot.project.uvHeight];
	const base = structuredClone({ ...snapshot, pixels: undefined }) as Snapshot, pixels: Record<string, Uint8Array> = {};
	Object.assign(base.project, { uvWidth: w, uvHeight: h });
	base.textures = base.textures.map((t) => ({ ...t, uvWidth: w, uvHeight: h, width: (t.width / t.uvWidth) * w, height: (t.width / t.uvWidth) * h }));
	for (const { uuid, create, renew, patches } of scene.strips) {
		let own = base.textures.find((t) => t.uuid === uuid);
		if (!own) base.textures.push((own = texture({ ref: `${create!.name}~${uuid.slice(0, 6)}`, uuid, name: create!.name, uvWidth: w, uvHeight: h })));
		if (create ?? renew) Object.assign(own, { width: (create ?? renew)!.width, height: (create ?? renew)!.height });
		const data = (pixels[own.ref] ??= new Uint8Array(own.width * own.height * 4));
		for (const { x, y, w, h, rgba, frame: only } of patches) {
			if (only !== undefined && only !== frame) continue;
			const from = Buffer.from(rgba, 'base64');
			for (let row = 0; row < h; row++) data.set(from.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * own.width + x) * 4);
		}
	}
	const refs = new Map([...base.bones, ...base.cubes].map((n) => [n.ref, n.uuid]));
	const order = new Map<string | null, string[]>();
	for (const n of [...base.bones, ...base.cubes]) order.set(n.parent && refs.get(n.parent)!, [...(order.get(n.parent && refs.get(n.parent)!) ?? []), n.uuid]);
	for (const { uuid, parent } of scene.create) order.set(parent, [...(order.get(parent) ?? []), uuid]);
	const out = applied(base, { ...scene, shift: [], order: [...order].map(([parent, children]) => ({ parent, children })) });
	return { ...out, pixels, meta: { ...out.meta, ext: { effects: scene.notes } } };
}
const zap = { name: 'zap', kind: 'electric' as const, around: ['blade_*'] };
const size = (c: Cube) => c.to.map((v, i) => v - c.from[i]);
/** Texture pixels of a face in the model, at one pixel per model pixel. */
const shown = (snapshot: Snapshot, c: Cube, face: FaceName) => painted(snapshot, c, face).map(({ at, color }) => `${at.map((v) => Math.round(v * 100) / 100)} ${color}`).sort();

test('block and item models: a moving texture of its own, both sides of every plane alike, nothing on the edge', () => {
	const snapshot = blade();
	let any = 0;
	for (const frame of [0, 3, 7]) {
		const model = after(snapshot, { effects: [zap] }, frame), own = model.cubes.filter(({ name }) => name.startsWith('zap'));
		expect(own.length).toBeGreaterThanOrEqual(4);
		for (const c of own) {
			expect(size(c).filter((v) => v === 0)).toHaveLength(1);
			expect(c.shade).toBe(false);
			const faces = FACES.filter((face) => c.faces[face].enabled && c.faces[face].texture);
			expect(faces).toHaveLength(2);
			expect(shown(model, c, faces[0])).toEqual(shown(model, c, faces[1]));
			any += shown(model, c, faces[0]).length;
		}
	}
	expect(any).toBeGreaterThan(200);
	const { scene } = planEffects(snapshot, parse({ effects: [zap] }));
	expect(scene.strips).toHaveLength(1);
	expect(scene.strips[0]).toMatchObject({ frames: 8, frametime: 2, create: { name: 'zap' } });
	expect(scene.notes.zap).toMatchObject({ glow: true, texture: scene.strips[0].uuid });
	expect(scene.size).toBeUndefined();
});
test('density 2: the pixels are half as large, the planes as large as before', () => {
	const [one, two] = [1, 2].map((density) => after(blade(), { effects: [{ ...zap, density: density as 1 | 2 }] }));
	const dots = (m: Snapshot) => m.cubes.filter(({ name }) => name === 'zap_2').map((c) => { const t = m.textures.find(({ ref }) => ref === c.faces.north.texture)!; return ((Math.abs(c.faces.north.uv[2] - c.faces.north.uv[0]) / t.uvWidth) * t.width) / size(c)[0]; })[0];
	expect([dots(one), dots(two)]).toEqual([1, 2]);
});
test('stays inside -16..32', () => {
	const tall = with_(block({ cubes: [cube(1, 'blade', { from: [4, -14, 7], to: [14, 31, 9] })] }));
	for (const kind of ['electric', 'aura'] as const) for (const c of after(tall, { effects: [{ ...zap, kind, around: ['blade'], reach: 8 }] }).cubes) expect(c.from.every((v) => v >= -16) && c.to.every((v) => v <= 32)).toBe(true);
});
test('GeckoLib: the texture gets frames, the mask has the same pixels, everything hangs on the bone of the body', () => {
	const snapshot = beast(), { scene } = planEffects(snapshot, parse({ effects: [{ name: 'zap', kind: 'electric', around: ['body'] }] }));
	expect(scene.strips.map(({ frames }) => frames)).toEqual([8, 8]);
	expect(scene.strips[1].create?.name).toBe('skin_glowmask');
	expect(scene.strips[1].patches).toEqual(scene.strips[0].patches);
	expect(scene.create.every(({ parent }) => parent === snapshot.bones[1].uuid)).toBe(true);
	const quiet = planEffects(snapshot, parse({ effects: [{ name: 'fog', kind: 'smoke', around: ['body'] }] })).scene;
	expect(quiet.strips).toHaveLength(1);
});
test('entities of the game itself: one picture per frame, one painted side, whole sizes for box UV', () => {
	const snapshot = beast(vanilla), { scene } = planEffects(snapshot, parse({ effects: [{ name: 'zap', kind: 'electric', around: ['body'], frames: 6 }] }));
	expect(scene.strips.map(({ create }) => create?.name)).toEqual([undefined, ...[1, 2, 3, 4, 5, 6].map((i) => `skin_fx_${i}`)]);
	expect(scene.strips.every(({ frames, patches }) => frames === 1 && patches.every(({ frame }) => frame === undefined))).toBe(true);
	const model = after(snapshot, { effects: [{ name: 'zap', kind: 'electric', around: ['body'], frames: 6 }] });
	for (const c of model.cubes.filter(({ name }) => name.startsWith('zap'))) {
		expect(c.boxUv && size(c).every((v) => Math.abs(v - Math.round(v)) < 1e-6)).toBe(true);
		expect(FACES.filter((face) => painted(model, c, face).length).length).toBeLessThanOrEqual(1);
	}
	expect(() => planEffects(model, parse({ effects: [{ name: 'fog', kind: 'smoke', around: ['body'] }] }))).toThrow(/either all of them glow or none/);
});
test('a second effect steps aside from the planes of the first', () => {
	const first = after(blade(), { effects: [{ ...zap, name: 'glow', kind: 'sparks' }] });
	const both = after(first, { effects: [zap] }), rims = both.cubes.filter(({ name }) => /_1$/.test(name) && !name.startsWith('blade'));
	expect(new Set(rims.map(({ from }) => from[2])).size).toBe(2);
});
test('drawing again needs replace, and takes the place of the old one', () => {
	const first = after(blade(), { effects: [zap] });
	expect(() => planEffects(first, parse({ effects: [zap] }))).toThrow(/already is zap_1/);
	const { scene } = planEffects(first, parse({ replace: true, effects: [{ ...zap, strength: 'wild' }] }));
	expect(scene.remove).toHaveLength(first.cubes.length - 5);
	expect(scene.strips[0]).toMatchObject({ uuid: first.textures[1].uuid, renew: {} });
});

test('a course on the body lies on both sides, one through the air gets two crossed planes that meet its ends', () => {
	const course = { points: [[14, 2, 8], [10, 16, 8], [6, 28, 8]] as Vec3[] };
	const on = after(blade(), { effects: [{ ...zap, courses: [course] }] }).cubes.filter(({ name }) => name.startsWith('zap'));
	expect(on.filter(({ from, to }) => from[2] === to[2] && [6.7, 9.3].includes(from[2]))).toHaveLength(2);
	const free = after(blade(), { effects: [{ name: 'arc', kind: 'electric', courses: [{ points: [[0, 4, 0], [0, 28, 0]] }] }] }), arcs = free.cubes.filter(({ name }) => name.startsWith('arc'));
	expect(arcs).toHaveLength(2);
	for (const c of arcs) {
		const all = FACES.flatMap((face) => (c.faces[face].texture ? painted(free, c, face) : []));
		for (const end of [[0, 4, 0], [0, 28, 0]]) expect(Math.min(...all.map(({ at }) => Math.hypot(...at.map((v, i) => v - end[i]))))).toBeLessThan(2);
	}
});
test.each(KINDS.filter((kind) => !['electric', 'aura'].includes(kind)))('%s stands by itself', (kind) => {
	const { scene, lines } = planEffects(blade(), parse({ effects: [{ name: 'it', kind, at: [8, 0, 8], size: [16, 16] }] }));
	expect(scene.create.length).toBe(kind === 'slash' ? 1 : 2);
	expect(lines[0]).toContain('standing free');
});
test('says what is missing', () => {
	const refuse = (effect: object) => () => planEffects(blade(), parse({ effects: [{ name: 'it', kind: 'electric', ...effect } as never] }));
	expect(refuse({})).toThrow(/nothing says where it is/);
	expect(refuse({ kind: 'aura', at: [0, 0, 0] })).toThrow(/needs a body/);
	expect(refuse({ around: ['sword'] })).toThrow(/No cube or bone matches/);
	expect(refuse({ kind: 'slash', around: ['blade_0'] })).toThrow(/stands by itself/);
	expect(refuse({ kind: 'sparks', around: ['blade_0'], courses: [{ points: [[0, 0, 0], [0, 9, 0]] }] })).toThrow(/courses belong to electric/);
	expect(() => planEffects({ ...beast(), textures: [] }, parse({ effects: [{ ...zap, around: ['body'] }] }))).toThrow(/no texture yet/);
});
