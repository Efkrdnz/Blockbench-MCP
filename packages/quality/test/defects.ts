import type { Brief, Snapshot } from '@bbmcp/contract';
import { byHand, build, dice, lampSpec, RAMPS, shade, toadSpec, type ModelSpec, type Painter } from './samples.ts';

export interface Defect {
	rule: string;
	what: string;
	/** Names of the parts that the finding has to point at. */
	on: string[];
	severity: 'error' | 'tell' | 'note';
	make(): Snapshot;
}
const toadWith = (change: (spec: ModelSpec) => void) => () => {
	const spec = toadSpec();
	change(spec);
	return build(spec);
};
const lampWith = (change: (spec: ModelSpec) => void) => () => {
	const spec = lampSpec();
	change(spec);
	return build(spec);
};
const part = (spec: ModelSpec, name: string) => spec.parts.find((p) => p.name === name)!;
const clip = (spec: ModelSpec, name: string) => spec.clips!.find((c) => c.name.endsWith(name))!;
const after = (make: () => Snapshot, change: (s: Snapshot) => void) => () => {
	const s = make();
	change(s);
	return s;
};
const cubeIn = (s: Snapshot, name: string) => s.cubes.find((c) => c.name === name)!;
const base: Painter = ({ cube, face }) => (/eye/.test(cube) ? RAMPS.EYE[1] : face === 'down' ? RAMPS.BELLY[1] : RAMPS.MOSS[2]);
const painted = (painter: Painter) => toadWith((s) => void (s.paint = painter));
const only = (name: string, painter: Painter): Painter => (at) => (at.cube === name ? painter(at) : byHand(at));

const figure = (head: [number, number, number], legs: number, arm = 4): ModelSpec => ({
	target: 'geckolib4.entity',
	bones: [
		{ name: 'body', pivot: [0, legs, 0] }, { name: 'head', parent: 'body', pivot: [0, legs + 12, 0] },
		{ name: 'left_arm', parent: 'body', pivot: [-4, legs + 11, 0] }, { name: 'right_arm', parent: 'body', pivot: [4, legs + 11, 0] },
		{ name: 'left_leg', parent: 'body', pivot: [-2, legs, 0] }, { name: 'right_leg', parent: 'body', pivot: [2, legs, 0] },
	],
	parts: [
		{ name: 'torso', bone: 'body', from: [-4, legs, -2], size: [8, 12, 4] },
		{ name: 'head', bone: 'head', from: [-head[0] / 2, legs + 12, -head[2] / 2], size: head },
		{ name: 'left_arm', bone: 'left_arm', from: [-4 - arm, legs, -arm / 2], size: [arm, 12, arm] }, { name: 'right_arm', bone: 'right_arm', from: [4, legs, -arm / 2], size: [arm, 12, arm], skin: 'left_arm' },
		{ name: 'left_leg', bone: 'left_leg', from: [-4, 0, -2], size: [4, legs, 4] }, { name: 'right_leg', bone: 'right_leg', from: [0, 0, -2], size: [4, legs, 4], skin: 'left_leg' },
	],
});
/** The same model with a wish for more or less detail in its brief. */
const atLevel = (detail: string, make: () => Snapshot) => after(make, (s) => void (s.meta.brief = { idea: 'x', ...s.meta.brief, detail } as Brief));
/** 44 px long: thickness of the blade, the guard and its claw. */
const sword = (blade: number, guard: number, claw: number): ModelSpec => {
	const part = (name: string, x: number, y: number, w: number, h: number, d: number) => ({ name, bone: 'sword', from: [x, y, -d / 2] as [number, number, number], size: [w, h, d] as [number, number, number] });
	return { target: 'geckolib4.item', bones: [{ name: 'sword', pivot: [0, 0, 0] }], parts: [part('grip', -1, 0, 2, 10, 2), part('guard', -6, 10, 12, 5, guard), part('left_claw', -9, 8, 3, 6, claw), part('blade', -3, 15, 6, 29, blade)] };
};
/** 44 px long. Thorns by the side they stand on: x, z. */
const club = (width: number, depth: number, thorns: [number, number][] = [], fire = false): ModelSpec => ({
	target: 'geckolib4.item', texture: 256, bones: [{ name: 'club', pivot: [0, 0, 0] }],
	parts: [
		{ name: 'grip', bone: 'club', from: [-1, 0, -1], size: [2, 14, 2] }, { name: 'body', bone: 'club', from: [-width / 2, 14, -depth / 2], size: [width, 30, depth] }, { name: 'collar', bone: 'club', from: [-2, 12, -2], size: [4, 2, 4] },
		...thorns.map(([x, z], i) => ({ name: `thorn_${i + 1}`, bone: 'club', from: [x * (width / 2 + 2) - (x ? 2 : 1), 18 + i * 6, z * (depth / 2 + 2) - (z ? 2 : 1)] as [number, number, number], size: [x ? 4 : 2, 2, z ? 4 : 2] as [number, number, number] })),
		...(fire ? [{ name: 'flame', bone: 'club', from: [-5, 44, 0] as [number, number, number], size: [10, 9, 0] as [number, number, number] }] : []),
	],
});
const forms = (list: [string, 'flat' | 'square' | 'round' | 'around'][], make: () => Snapshot) => after(make, (s) => void (s.meta.brief = { idea: 'x', forms: list.map(([part, section]) => ({ part, section })) }));
export const goodClub = forms([['body', 'round'], ['thorn', 'around'], ['grip', 'round']], () => build(club(10, 10, [[-1, 0], [0, 1], [1, 0], [0, -1]])));
/** A flat blade on a round shaft with a round head behind it. */
export const mixedWeapon = (blade: number) => forms([['body', 'round'], ['blade', 'flat']], () => { const spec = club(10, 10); spec.parts.push({ name: 'blade', bone: 'club', from: [5, 18, -blade / 2], size: [14, 20, blade] }); return build(spec); });
export const goodSword = () => build(sword(2, 3, 2));
export const goodFigure = () => build(figure([8, 8, 8], 12));

/** A fin on the back of the toad, drawn: its tip leans back, and from behind it is the mirror image. `x` counts from the front edge. */
const fin = (change: (x: number, y: number, face: string) => boolean = (x, y) => x + y > 5 && !(y < 3 && x > 6)): Painter => (at) => {
	if (at.cube !== 'fin') return byHand(at);
	if (at.face !== 'west' && at.face !== 'east') return -1;
	const x = at.face === 'west' ? at.x : at.w - 1 - at.x;
	return change(x, at.y, at.face) ? RAMPS.MOSS[at.y > 4 ? 1 : (x + at.y) % 4 ? 2 : 3] : -1;
};
const finned = (painter: Painter, target?: ModelSpec['target'], y = 10) => toadWith((s) => {
	if (target) s.target = target;
	s.parts.push({ name: 'fin', bone: 'body', from: [0, y, -2], size: [0, 7, 9] });
	s.paint = painter;
});
export const goodFin = finned(fin());
export const goodVanillaFin = finned((at) => (at.cube === 'fin' && at.face === 'east' ? -1 : fin()(at)), 'vanilla_entity.1_20_1');

/** Two crossed drawings on a block, as bb_draw makes them. */
const sprig = (change: (s: Snapshot) => void = () => {}) => (): Snapshot => {
	const s = build({
		target: 'java_block.1_20_1', texture: 64, parts: [45, -45].map((turn, i) => ({ name: `sprig_${i + 1}`, from: [2, 0, 8], size: [12, 12, 0], rotation: [0, turn, 0] })),
		paint: ({ x, y, face, w }) => { const at = face === 'north' ? x : w - 1 - x; return Math.abs(at - 5) <= (y < 5 ? y / 2 : 1) || (y === 8 && at > 5 && at < 10) ? RAMPS.MOSS[at < 6 ? 2 : 1] : -1; },
	});
	for (const c of s.cubes) {
		c.origin = [8, 0, 8];
		for (const f of ['east', 'west', 'up', 'down'] as const) c.faces[f].enabled = false;
	}
	change(s);
	return s;
};
export const goodSprig = sprig();

/** Twelve pieces around a hole, as rings are built. */
const ring = (paint: Painter) => () => build({
	target: 'geckolib4.item', texture: 128, paint,
	parts: Array.from({ length: 12 }, (_v, i) => ({ name: `ring_${i + 1}`, from: [-2, 6, -1], size: [4, 2, 2], rotation: [0, 0, i * 30], extra: { origin: [0, 0, 0] } })),
});
/** The light lies across the pieces, so it is the same on both sides of every border. */
export const goodRing = ring(({ y, h, face }) => RAMPS.MOSS[face === 'up' ? 3 : face === 'down' ? 1 : y < h / 2 ? 3 : 2]);

/** One planted defect per entry, on a model that is clean without it. */
export const DEFECTS: Defect[] = [
	{ rule: 'geo.bounds', what: 'a cube beyond 32', on: ['handle'], severity: 'error', make: lampWith((s) => void (part(s, 'handle').size = [4, 20, 2])) },
	{ rule: 'geo.budget', what: 'thirty-six teeth', on: [], severity: 'tell', make: toadWith((s) => { for (let i = 0; i < 36; i++) s.parts.push({ name: `tooth_${i}`, bone: 'jaw', from: [-4 + (i % 8), 6, -11 + Math.floor(i / 8)], size: [1, 1, 1] }); }) },
	{ rule: 'geo.silhouette_useless', what: 'a heart nobody sees', on: ['heart'], severity: 'tell', make: toadWith((s) => void s.parts.push({ name: 'heart', bone: 'body', from: [-1, 5, 0], size: [2, 2, 2] })) },
	{ rule: 'geo.silhouette_useless', what: 'a wart that no outline shows', on: ['wart'], severity: 'note', make: toadWith((s) => void s.parts.push({ name: 'wart', bone: 'head', from: [4, 8, -8], size: [1, 1, 1] })) },
	{ rule: 'geo.subpixel', what: 'a half pixel plate', on: ['plate'], severity: 'tell', make: toadWith((s) => void s.parts.push({ name: 'plate', bone: 'body', from: [-3, 10, -2], size: [6, 0.5, 6] })) },
	{ rule: 'geo.subpixel', what: 'a box UV cube 7.4 long', on: ['skull'], severity: 'tell', make: toadWith((s) => void (part(s, 'skull').size = [8, 5, 7.4])) },
	{ rule: 'geo.subpixel', what: 'one pixel that is a hair less', on: ['tail'], severity: 'note', make: after(toadWith(() => {}), (s) => { const { from, to } = cubeIn(s, 'tail'); from[1] = 15.5175; to[1] = 16.5175; }) },
	{ rule: 'geo.subpixel', what: 'a crooked position', on: ['handle'], severity: 'tell', make: lampWith((s) => void (part(s, 'handle').from = [6.3, 13, 7])) },
	{ rule: 'geo.odd_angle', what: '17.3 degrees on a block', on: ['handle'], severity: 'error', make: lampWith((s) => void (part(s, 'handle').rotation = [0, 0, 17.3])) },
	{ rule: 'geo.odd_angle', what: 'two axes on a block', on: ['handle'], severity: 'error', make: lampWith((s) => void (part(s, 'handle').rotation = [22.5, 0, 22.5])) },
	{ rule: 'geo.odd_angle', what: '17.3 degrees on a bone', on: ['tail'], severity: 'note', make: toadWith((s) => void (s.bones!.find((b) => b.name === 'tail')!.rotation = [17.3, 0, 0])) },
	{ rule: 'geo.too_many_angles', what: 'eight spikes, eight tilts', on: ['spike_0'], severity: 'note', make: toadWith((s) => { for (let i = 0; i < 12; i++) s.parts.push({ name: `spike_${i}`, bone: 'body', from: [-4 + (i % 3) * 3, 9, -3 + Math.floor(i / 3) * 3], size: [1, 3, 1], rotation: [5 + i * 7, 0, 2 + i * 5] }); }) },
	{ rule: 'geo.zfight', what: 'a chest plate flush with the chest', on: ['plate', 'torso'], severity: 'error', make: toadWith((s) => void s.parts.push({ name: 'plate', bone: 'body', from: [-3, 8, 0], size: [6, 2, 4] })) },
	{ rule: 'geo.zfight', what: 'a small tilted peg flush with the post', on: ['peg', 'handle'], severity: 'tell', make: lampWith((s) => void s.parts.push({ name: 'peg', from: [7, 14, 7], size: [2, 1, 2], rotation: [0, 0, 22.5] })) },
	{ rule: 'geo.zfight', what: 'the same in another folder, which is no bone here', on: ['peg', 'handle'], severity: 'tell', make: lampWith((s) => { s.bones = [{ name: 'top', pivot: [0, 0, 0] }]; s.parts.push({ name: 'peg', bone: 'top', from: [7, 14, 7], size: [2, 1, 2], rotation: [0, 0, 22.5] }); }) },
	{ rule: 'geo.zfight', what: 'a shin flush with the thigh', on: ['left_shin', 'left_leg'], severity: 'note', make: () => { const spec = figure([8, 8, 8], 12); spec.bones!.push({ name: 'left_shin', parent: 'left_leg', pivot: [-2, 5, 0] }); spec.parts.push({ name: 'left_shin', bone: 'left_shin', from: [-4, 0, -1], size: [3, 6, 2] }); return build(spec); } },
	{ rule: 'geo.floating', what: 'a horn in the air', on: ['horn'], severity: 'tell', make: toadWith((s) => void s.parts.push({ name: 'horn', bone: 'head', from: [-1, 14, -8], size: [2, 3, 2] })) },
	{ rule: 'geo.same_size', what: 'a stack of equal boxes', on: ['box_0'], severity: 'tell', make: () => build({ target: 'geckolib4.entity', bones: [{ name: 'body', pivot: [0, 0, 0] }], parts: Array.from({ length: 6 }, (_v, i) => ({ name: `box_${i}`, bone: 'body', from: [(i % 2) * 4 - 4, Math.floor(i / 2) * 4, -2], size: [4, 4, 4 + (i % 2)] })) }) },
	{ rule: 'geo.thin_limb', what: 'arms like sticks', on: ['left_arm', 'right_arm'], severity: 'tell', make: () => build(figure([8, 8, 8], 12, 1)) },
	{ rule: 'geo.bare_sides', what: 'four big boxes that were meant to be detailed', on: [], severity: 'tell', make: atLevel('detailed', goodFigure) },
	{ rule: 'geo.slab_limb', what: 'a thigh that lies on the flank', on: ['left_back_leg'], severity: 'tell', make: toadWith((s) => void Object.assign(part(s, 'left_back_leg'), { from: [-6, 1, 0], size: [4, 8, 8] })) },
	{ rule: 'geo.silhouette_useless', what: 'warts instead of detail', on: ['wart_0', 'wart_9'], severity: 'tell', make: atLevel('showpiece', toadWith((s) => { for (let i = 0; i < 10; i++) s.parts.push({ name: `wart_${i}`, bone: 'body', from: [4.3, 7 + (i % 2) * 2, -3 + Math.floor(i / 2) * 2], size: [1, 1, 1] }); })) },
	{ rule: 'geo.thick', what: 'a sword like a plank', on: ['blade', 'guard', 'left_claw'], severity: 'tell', make: () => build(sword(4, 8, 4)) },
	{ rule: 'geo.thick', what: 'ears like bricks', on: ['left_ear'], severity: 'tell', make: toadWith((s) => void s.parts.push({ name: 'left_ear', bone: 'head', from: [-6, 12, -6], size: [4, 6, 3] })) },
	{ rule: 'geo.flat_body', what: 'a club like a board', on: ['body'], severity: 'tell', make: forms([['body', 'round']], () => build(club(12, 3))) },
	{ rule: 'geo.flat_body', what: 'the same without a word about it', on: ['body'], severity: 'tell', make: () => build(club(12, 3)) },
	{ rule: 'geo.flat_body', what: 'thorns left and right only', on: ['thorn_1', 'thorn_4'], severity: 'tell', make: forms([['body', 'square'], ['thorn', 'around']], () => build(club(10, 10, [[-1, 0], [1, 0], [-1, 0], [1, 0]]))) },
	{ rule: 'flat.edge_on', what: 'a fire in one plane', on: ['flame'], severity: 'tell', make: () => build(club(10, 10, [], true)) },
	{ rule: 'geo.small_head', what: 'a head like a real person', on: ['head'], severity: 'tell', make: () => build(figure([5, 5, 5], 18)) },
	{ rule: 'rig.pivot', what: 'a pivot that was never set', on: ['tail'], severity: 'tell', make: toadWith((s) => void (s.bones!.find((b) => b.name === 'tail')!.pivot = [0, 0, 0])) },
	{ rule: 'rig.pivot', what: 'a leg that turns around its middle', on: ['left_arm'], severity: 'tell', make: () => { const spec = figure([8, 8, 8], 12); spec.bones!.find((b) => b.name === 'left_arm')!.pivot = [-6, 18, 0]; part(spec, 'torso').from = [-4, 20, -2]; part(spec, 'torso').size = [8, 4, 4]; return build(spec); } },
	{ rule: 'rig.names', what: 'cube_1', on: ['cube_1'], severity: 'tell', make: toadWith((s) => void (part(s, 'tail').name = 'cube_1')) },
	{ rule: 'rig.names', what: 'two bones called head', on: ['head'], severity: 'error', make: after(toadWith(() => {}), (s) => void (s.bones[8].name = 'head')) },
	{ rule: 'geo.perfect_symmetry', what: 'nothing differs between left and right', on: [], severity: 'note', make: painted(({ y, h, cube }) => (/eye/.test(cube) ? RAMPS.EYE : RAMPS.MOSS)[y === 0 ? 2 : y === h - 1 ? 0 : 1]) },

	{ rule: 'uv.bounds', what: 'a UV beyond the texture', on: ['handle'], severity: 'error', make: after(lampWith(() => {}), (s) => void (cubeIn(s, 'handle').faces.north.uv = [62, 0, 66, 3])) },
	{ rule: 'uv.density', what: 'a 16x16 picture on a 4x4 face', on: ['handle'], severity: 'tell', make: after(lampWith(() => {}), (s) => { for (const f of ['north', 'south', 'up'] as const) { const { uv } = cubeIn(s, 'roof').faces.up; const [w, h] = f === 'up' ? [8, 4] : [8, 6]; cubeIn(s, 'handle').faces[f].uv = [uv[0], uv[1], uv[0] + w, uv[1] + h]; } }) },
	{ rule: 'uv.stretch', what: 'a face pulled sideways', on: ['cage'], severity: 'tell', make: after(lampWith(() => {}), (s) => void (cubeIn(s, 'cage').faces.north.uv[2] -= 4)) },
	{ rule: 'uv.overlap', what: 'every cube at UV 0,0', on: ['torso', 'skull'], severity: 'tell', make: after(toadWith(() => {}), (s) => { for (const c of s.cubes) { const [u, v] = c.uvOffset; c.uvOffset = [0, 0]; for (const f of Object.values(c.faces)) f.uv = [f.uv[0] - u, f.uv[1] - v, f.uv[2] - u, f.uv[3] - v]; } }) },

	{ rule: 'tex.unpainted', what: 'a face without a texture', on: ['handle'], severity: 'error', make: after(lampWith(() => {}), (s) => void (cubeIn(s, 'handle').faces.up.texture = null)) },
	{ rule: 'tex.unpainted', what: 'a cube without a pixel', on: ['tail'], severity: 'tell', make: painted(only('tail', () => -1)) },
	{ rule: 'tex.unpainted', what: 'a hole in the back of the head', on: ['skull'], severity: 'note', make: painted((at) => (at.cube === 'skull' && at.face === 'up' ? -1 : byHand(at))) },
	{ rule: 'tex.soft_alpha', what: 'blurred edges', on: ['skin.png'], severity: 'tell', make: after(toadWith(() => {}), (s) => { const p = Object.values(s.pixels!)[0]; for (let i = 3; i < p.length; i += 28) if (p[i]) p[i] = 120; }) },
	{ rule: 'tex.noise', what: 'random brightness per pixel', on: ['torso'], severity: 'tell', make: () => { const r = dice(); return painted((at) => shade(base(at), 0.8 + r() * 0.4))(); } },
	{ rule: 'tex.noise', what: 'random picks from a clean ramp', on: ['torso'], severity: 'tell', make: () => { const r = dice(3); return painted((at) => (/eye/.test(at.cube) ? RAMPS.EYE : RAMPS.MOSS)[Math.floor(r() * 3)])(); } },
	{ rule: 'tex.gradient', what: 'a smooth fill from light to dark', on: ['torso'], severity: 'tell', make: painted((at) => shade(base(at), 1.2 - (at.x + at.y) * 0.03)) },
	{ rule: 'tex.banding', what: 'one darker shade per row', on: ['torso'], severity: 'tell', make: painted((at) => shade(base(at), 1.3 - at.y * 0.13)) },
	{ rule: 'tex.pillow', what: 'dark rims, light centres', on: ['torso', 'skull'], severity: 'tell', make: painted((at) => (/eye/.test(at.cube) ? RAMPS.EYE : RAMPS.MOSS)[Math.min(2, at.x, at.y, at.w - 1 - at.x, at.h - 1 - at.y)]) },
	{ rule: 'tex.straight_ramp', what: 'shadows made by multiplying', on: ['skin.png'], severity: 'tell', make: painted((at) => { const c = byHand(at), i = [...RAMPS.MOSS, ...RAMPS.BELLY, ...RAMPS.EYE].indexOf(c); return shade(0x7a9a44, [0.35, 0.5, 0.7, 1, 1.2, 0.5, 0.7, 1, 1.2, 0.5, 0.7, 1][i] ?? 0.3); }) },
	{ rule: 'tex.colors', what: 'two hundred colours', on: ['skin.png'], severity: 'tell', make: () => { const r = dice(5); return painted((at) => (byHand(at) + (Math.floor(r() * 12) << 16) + (Math.floor(r() * 12) << 8)) & 0xffffff)(); } },
	{ rule: 'tex.near_dupes', what: 'shades one step apart', on: ['skin.png'], severity: 'tell', make: painted((at) => byHand(at) + ((at.x + at.y * 3) % 9) * 0x010101) },
	{ rule: 'tex.pure_black_white', what: 'black shadows', on: ['skin.png'], severity: 'tell', make: painted((at) => (byHand(at) === RAMPS.MOSS[1] || byHand(at) === RAMPS.MOSS[0] ? 0 : byHand(at))) },
	{ rule: 'tex.flat', what: 'bucket fill at the end', on: ['torso', 'skull'], severity: 'tell', make: painted(base) },
	{ rule: 'tex.orphans', what: 'pepper', on: ['torso'], severity: 'note', make: painted((at) => (at.x % 3 === 1 && at.y % 3 === 1 ? RAMPS.MOSS[4] : base(at))) },
	{ rule: 'tex.broken_surface', what: 'a ring whose paint starts again on every piece', on: ['ring_1', 'ring_6'], severity: 'tell', make: ring(({ x, w }) => RAMPS.MOSS[Math.min(4, Math.floor((x * 5) / w))]) },
	{ rule: 'tex.tile_seam', what: 'ground that is light on one side', on: ['ground'], severity: 'note', make: () => build({ target: 'java_block.1_20_1', texture: 128, parts: [{ name: 'ground', from: [0, 0, 0], size: [16, 16, 16] }], paint: ({ x, y }) => RAMPS.MOSS[Math.min(4, Math.floor((x + (y % 3)) / 4))] }) },

	{ rule: 'flat.behind', what: 'a fin with another outline on its back', on: ['fin'], severity: 'tell', make: finned(fin((x, y, face) => (face === 'west' ? x : 8 - x) + y > 5)) },
	{ rule: 'flat.behind', what: 'both sides painted where the game draws both sides of each', on: ['fin'], severity: 'tell', make: finned(fin(), 'vanilla_entity.1_21_1') },
	{ rule: 'flat.behind', what: 'a plant without backs', on: ['sprig_1', 'sprig_2'], severity: 'tell', make: sprig((s) => { for (const c of s.cubes) c.faces.south.enabled = false; }) },
	{ rule: 'flat.card', what: 'a fin like a sheet of paper', on: ['fin'], severity: 'tell', make: finned(fin(() => true)) },
	{ rule: 'flat.hover', what: 'a fin with two empty rows at its foot', on: ['fin'], severity: 'tell', make: finned(fin((x, y) => x + y > 5 && y < 5)) },

	{ rule: 'anim.easing_unsupported', what: 'bezier for vanilla', on: ['animation.toad.bite'], severity: 'note', make: after(toadWith((s) => void (s.target = 'vanilla_entity.1_21_1')), (s) => void (s.animations[2].tracks[0].keys[1].interp = 'bezier')) },
	{ rule: 'anim.easing_unsupported', what: 'an easing GeckoLib does not have', on: ['animation.toad.bite'], severity: 'error', make: after(toadWith(() => {}), (s) => void (s.animations[2].tracks[0].keys[1].easing = 'swingTo')) },
	{ rule: 'anim.easing_unsupported', what: 'a formula for vanilla', on: ['animation.toad.idle'], severity: 'note', make: after(toadWith((s) => void (s.target = 'vanilla_entity.1_20_1')), (s) => void (s.animations[0].tracks[0].keys[1].v[1] = 'math.sin(query.anim_time)')) },
	{ rule: 'anim.lost_bone', what: 'a track for a deleted bone', on: ['animation.toad.bite'], severity: 'tell', make: after(toadWith(() => {}), (s) => void (s.animations[2].tracks[0].bone = 'crest~123456')) },
	{ rule: 'anim.loop_pop', what: 'a loop that ends elsewhere', on: ['animation.toad.idle', 'tail'], severity: 'tell', make: toadWith((s) => void (clip(s, 'idle').tracks['tail.rotation'][3] = [50, 0, 15, 0])) },
	{ rule: 'anim.ground', what: 'a leg through the floor', on: ['animation.toad.walk'], severity: 'tell', make: toadWith((s) => void (clip(s, 'walk').tracks['left_front_leg.position'][2] = [19, 0, -4, 0])) },
	{ rule: 'anim.ground', what: 'a walk in the air', on: ['animation.toad.walk'], severity: 'tell', make: toadWith((s) => void (clip(s, 'walk').tracks['root.position'] = [[0, 0, 4, 0], [24, 0, 4, 0]])) },
	{ rule: 'anim.twinning', what: 'four bones on the same ticks', on: ['animation.toad.bite'], severity: 'tell', make: toadWith((s) => void (clip(s, 'bite').tracks = Object.fromEntries(['head', 'jaw', 'body', 'tail', 'left_front_leg'].map((b, i) => [`${b}.rotation`, [[0, 0, 0, 0], [6, 10 + i, 0, 0], [8, -20 - i, 0, 0], [20, 0, 0, 0]]])))) },
	{ rule: 'anim.even_spacing', what: 'there and back at one speed', on: ['animation.toad.bite', 'head'], severity: 'tell', make: toadWith((s) => void (clip(s, 'bite').tracks = { 'head.rotation': [[0, 0, 0, 0], [10, -30, 0, 0], [20, 0, 0, 0]] })) },
	{ rule: 'anim.even_spacing', what: 'two lunges instead of one', on: ['animation.toad.bite', 'body'], severity: 'tell', make: toadWith((s) => void (clip(s, 'bite').tracks['body.position'] = [[0, 0, 0, 0], [4, 0, 0, 3], [7, 0, 0, -6.9], [9, 0, 0, -6], [11, 0, 0, -9], [20, 0, 0, 0]])) },
	{ rule: 'anim.even_spacing', what: 'a jerk between overshoot and follow-through', on: ['animation.toad.bite', 'body'], severity: 'tell', make: toadWith((s) => void (clip(s, 'bite').tracks['body.position'] = [[0, 0, 0, 0], [4, 0, 0, 3], [8, 0, 0, -10.2], [10, 0, 0, -9], [12, 0, 0, -9.6], [20, 0, 0, 0]])) },
	{ rule: 'anim.no_anticipation', what: 'a strike from standstill', on: ['animation.toad.bite', 'head'], severity: 'note', make: toadWith((s) => void (clip(s, 'bite').tracks = { 'head.rotation': [[0, 0, 0, 0], [3, -30, 0, 0], [6, -26, 0, 0], [20, 0, 0, 0]] })) },
	{ rule: 'anim.no_settle', what: 'a freeze in mid strike', on: ['animation.toad.bite', 'head'], severity: 'tell', make: toadWith((s) => void (clip(s, 'bite').tracks = { 'head.rotation': [[0, 0, 0, 0], [12, 12, 0, 0], [20, -40, 0, 0]] })) },
	{ rule: 'anim.sine_body', what: 'everything on one sine', on: ['animation.toad.idle'], severity: 'tell', make: toadWith((s) => { const wave = (k: number): [number, number, number, number][] => Array.from({ length: 51 }, (_v, t) => [t, 0, 0, 0].map((v, i) => (i === 1 ? Math.sin((t / 50) * 2 * Math.PI) * k : v)) as [number, number, number, number]); clip(s, 'idle').tracks = { 'body.rotation': wave(4), 'head.rotation': wave(5), 'jaw.rotation': wave(6), 'tail.rotation': wave(9) }; }) },
	{ rule: 'anim.off_tick', what: 'keys at 24 frames per second', on: ['animation.toad.bite'], severity: 'note', make: toadWith((s) => void (clip(s, 'bite').tracks['head.rotation'][2][0] = 8.333)) },
	{ rule: 'anim.all_smooth', what: 'only soft curves', on: ['animation.toad.bite'], severity: 'note', make: toadWith((s) => void (clip(s, 'bite').interp = 'catmullrom')) },
	{ rule: 'anim.foot_slide', what: 'feet that never leave the ground', on: ['animation.toad.walk'], severity: 'note', make: toadWith((s) => { for (const key of Object.values(clip(s, 'walk').tracks)) for (const k of key) k[2] = 0; for (const leg of ['left_front', 'right_front', 'left_back', 'right_back']) clip(s, 'walk').tracks[`${leg}_leg.position`] = [[0, 0, 0, -2], [12, 0, 0, 2], [24, 0, 0, -2]]; }) },
	{ rule: 'anim.clip', what: 'a tail through the back leg', on: ['animation.toad.idle', 'tail'], severity: 'note', make: toadWith((s) => { part(s, 'tail').size = [4, 4, 12]; part(s, 'tail').from = [-2, 1, 7]; clip(s, 'idle').tracks['tail.rotation'] = [[0, 0, 0, 0], [19, 0, 0, 0], [30, 0, 130, 0], [50, 0, 0, 0]]; }) },
];
