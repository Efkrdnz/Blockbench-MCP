import type { Brief, Snapshot, Vec3 } from '@bbmcp/contract';
import { cube, FIXTURES, fixture } from '@bbmcp/contract/fixtures';
import { describe, expect, test } from 'vitest';
import { buried, covers, DETAIL, gatherFacts, guessStage, keyOf, LEVELS, review, RULES } from '../src/index.ts';
import { strikingChain, stutterOf } from '../src/motion.ts';
import { declared } from '../src/slim.ts';
import { DEFECTS, goodFigure, goodFin, goodRing, goodSprig, goodSword, goodVanillaFin, goodClub, mixedWeapon } from './defects.ts';
import { build, lamp, toad, toadSpec, type PartSpec } from './samples.ts';

const nameOf = (s: Snapshot, ref: string) => [...s.cubes, ...s.bones, ...s.textures, ...s.animations].find((item) => item.ref === ref)?.name;
const say = (s: Snapshot, options = {}) => review(s, { stage: 'final', ...options }).findings.map((f) => `${f.severity} ${f.rule}: ${f.message}`);

describe('clean models', () => {
	test.each([['toad', toad], ['lamp', lamp], ['toad with a drawn fin', goodFin], ['the same for the game itself, painted on one side', goodVanillaFin], ['crossed drawings on a block', goodSprig]])('%s: not a single finding, not even a note', (_name, make) => {
		expect(say(make())).toEqual([]);
	});
	test('a figure with vanilla proportions has no complaint about its shape', () => {
		expect(say(goodFigure(), { areas: ['geometry'] }).filter((line) => !line.includes('perfect_symmetry'))).toEqual([]);
	});
	test('a sword as flat as hand-made ones is not too thick, and a drawing across it counts for nothing', () => {
		const s = goodSword(), thick = (at: Snapshot) => review(at, { stage: 'final', rules: ['geo.thick'] }).findings;
		expect(thick(s)).toEqual([]);
		s.cubes.push(cube(900, 'streak', { from: [-0, 15, -12], to: [0, 40, 12] }));
		expect(thick(s)).toEqual([]);
	});
	test('a round club with thorns all around it is neither too thick nor flat, and its blade still has to be thin', () => {
		const say_ = (at: Snapshot) => review(at, { stage: 'final', rules: ['geo.thick', 'geo.flat_body', 'flat.edge_on'] }).findings;
		expect(say_(goodClub())).toEqual([]);
		expect(say_(mixedWeapon(2)())).toEqual([]);
		expect(say_(mixedWeapon(6)()).map(({ rule, refs }) => [rule, refs.length])).toEqual([['geo.thick', 1]]);
	});
	test('a shield is no weapon with a blade, and round on it means a disc', () => {
		const make = (idea: string, handle = 3) => {
			const s = build({ target: 'geckolib4.item', texture: 256, bones: [{ name: 'item', pivot: [0, 0, 0] }], parts: [
				{ name: 'board', bone: 'item', from: [-12, 0, -2], size: [24, 24, 4] }, { name: 'rim_top', bone: 'item', from: [-8, 24, -3], size: [16, 3, 6] }, { name: 'rim_bottom', bone: 'item', from: [-8, -3, -3], size: [16, 3, 6] },
				{ name: 'boss', bone: 'item', from: [-4, 8, -7], size: [8, 8, 5] }, { name: 'grip', bone: 'item', from: [-handle / 2, 3, 3], size: [handle, 18, 3] },
			] });
			s.meta.brief = { idea, forms: [{ part: 'board', section: 'flat' }, { part: 'rim', section: 'round' }, { part: 'boss', section: 'round' }, { part: 'grip', section: 'round' }] };
			return review(s, { stage: 'final', rules: ['geo.thick', 'geo.flat_body'] }).findings.map(({ rule, message }) => `${rule} ${message}`);
		};
		expect(make('a round shield')).toEqual([]);
		expect(make('ahşap kalkan', 6)).toEqual([expect.stringMatching(/^geo.flat_body grip/)]);
		expect(make('a thing').length).toBeGreaterThan(0);
	});
	test('a broken size is only rounded where the format has nothing but box UV', () => {
		const s = goodSword(), blade = s.cubes[0], ask = (optionalBoxUv: boolean) => { s.project.optionalBoxUv = optionalBoxUv; return review(s, { stage: 'final', rules: ['geo.subpixel'] }).findings.map(({ fix }) => fix); };
		blade.boxUv = true;
		blade.to[1] = blade.from[1] + 7.4;
		expect(ask(false)).toEqual([expect.stringMatching(/^Use whole sizes/)]);
		expect(ask(true)).toEqual([expect.stringMatching(/^bb_uv pack/)]);
		blade.boxUv = false;
		expect(ask(true)).toEqual([]);
	});
	test('a low square pommel is looked at along the weapon, not along itself', () => {
		const s = goodClub();
		s.meta.brief!.forms = [{ part: 'collar', section: 'square' }];
		expect(review(s, { stage: 'final', rules: ['geo.flat_body'] }).findings).toEqual([]);
	});
	test('what is made from a picture asks once which parts are flat, and a promised part has to have its name', () => {
		const s = goodSword(), ask = () => review(s, { stage: 'form', rules: ['geo.flat_body'] }).findings.map(({ severity, message }) => `${severity} ${message}`);
		s.meta.brief = { idea: 'a sword' };
		expect(ask()).toEqual([]);
		s.meta.ext = { reference: {} };
		expect(ask()[0]).toMatch(/^tell .*nobody has decided/);
		s.meta.brief.forms = [{ part: 'blade', section: 'flat' }, { part: 'orb', section: 'round' }];
		expect(ask()).toEqual([expect.stringMatching(/^note .*orb/)]);
	});
	test('a ring with one light over all its pieces is one surface, and planned joints are left alone', () => {
		const broken = (at: Snapshot) => review(at, { stage: 'final', rules: ['tex.broken_surface'] }).findings.length;
		expect(broken(goodRing())).toBe(0);
		const s = DEFECTS.find(({ rule }) => rule === 'tex.broken_surface')!.make();
		expect(broken(s)).toBe(1);
		s.meta.ext = { texture: { apart: s.cubes.map(({ uuid }) => uuid) } };
		expect(broken(s)).toBe(0);
		// Straight boxes with the same paint: people leave those steps as well.
		s.meta.ext = {};
		s.cubes.forEach((part, i) => Object.assign(part, { rotation: [0, 0, 0], from: [i * 4, 0, 0], to: [i * 4 + 4, 2, 2] }));
		expect(broken(s)).toBe(0);
	});
	test.each(FIXTURES)('shared fixture %s: no error and no tell', (name) => {
		expect(say(fixture(name)).filter((line) => !line.startsWith('note'))).toEqual([]);
	});
});

describe('planted defects', () => {
	test.each(DEFECTS.map((d) => [`${d.rule}: ${d.what}`, d] as const))('%s', (_title, defect) => {
		const s = defect.make();
		const hits = review(s, { stage: 'final' }).findings.filter((f) => f.rule === defect.rule);
		expect(hits.map((f) => f.severity)).toContain(defect.severity);
		const pointed = new Set(hits.flatMap((f) => f.refs.map((ref) => nameOf(s, ref))));
		for (const name of defect.on) expect([...pointed]).toContain(name);
		for (const hit of hits) {
			expect(hit.message.length).toBeLessThan(420);
			expect(hit.message).not.toMatch(/NaN|undefined|Infinity/);
			expect(hit.fix ?? '').not.toMatch(/NaN|undefined|Infinity/);
			expect(hit.fix, 'a finding without a way out helps nobody').toBeTruthy();
		}
	});
	test('every rule has a planted defect, and only known rules are planted', () => {
		expect([...new Set(DEFECTS.map((d) => d.rule))].sort()).toEqual(RULES.map((r) => r.id).sort());
	});
});

describe('level of detail', () => {
	const at = (detail: string | undefined, cubes: number, limits?: Record<string, number>) => {
		const spec = { ...toadSpec(), texture: 256 };
		for (let i = spec.parts.length; i < cubes; i++) spec.parts.push({ name: `spine_${i}`, bone: 'body', from: [-6 + (i % 10), 10, -4 + Math.floor(i / 10)], size: [1, 1 + (i % 4), 1] });
		const s = build(spec);
		s.meta.brief = { idea: 'x', limits, ...(detail ? { detail } : {}) } as Brief;
		return review(s, { stage: 'final', rules: ['geo.budget'] }).findings[0];
	};
	test('moves the number from which the count is worth a word, and nothing said is standard', () => {
		expect(at(undefined, 38)).toBeUndefined();
		expect(at(undefined, 45)!.limit).toBe('40');
		expect(at('nonsense', 45)!.limit).toBe('40');
		expect(at('plain', 30)!.message).toContain('Plain ones usually have 4 to 15');
		expect(at('detailed', 90)).toBeUndefined();
		expect(at('standard', 90)!.fix).toContain('detail: "detailed"');
		expect(at('detailed', 100)!.fix).toContain('detail: "showpiece"');
		expect(at('showpiece', 110)).toBeUndefined();
		expect(at('showpiece', 30, { cubes: 20 })!.message).toContain('more than the brief agrees on');
	});
	test('levels only go up', () => {
		for (const kind of ['entity', 'block', 'item'] as const) DETAIL.slice(1).forEach((level, i) => {
			const [low, high] = [LEVELS[DETAIL[i]], LEVELS[level]];
			expect(high.most[kind]).toBeGreaterThan(low.most[kind]);
			expect(high.usual[kind][1]).toBeGreaterThan(low.usual[kind][1]);
			expect(high.usual[kind][1]).toBeLessThanOrEqual(high.most[kind]);
		});
	});
	test('plain boxes and single crumbs are fine where nobody asked for more', () => {
		const figure = goodFigure();
		expect(review(figure, { stage: 'final', rules: ['geo.bare_sides'] }).findings).toEqual([]);
		const wart = DEFECTS.find((d) => d.what === 'warts instead of detail')!.make();
		delete wart.meta.brief;
		expect(new Set(review(wart, { stage: 'final', rules: ['geo.silhouette_useless'] }).findings.map((f) => f.severity))).toEqual(new Set(['note']));
	});
	test('the planes of one drawing count once', () => {
		const spec = { ...toadSpec(), texture: 256 };
		for (let i = 1; i <= 40; i++) spec.parts.push({ name: `mane_${i}`, bone: 'body', from: [-6 + (i % 10), 10, -4 + Math.floor(i / 10)], size: [4, 4, 0] });
		const s = build(spec);
		expect(review(s, { stage: 'final', rules: ['geo.budget'] }).findings).toEqual([]);
		expect(review(s, { stage: 'final', rules: ['geo.budget'], brief: { idea: 'x', limits: { cubes: 5 } } }).findings[0].message).toMatch(/^1\d cubes \(\d\d with every plane of a drawing\)/);
	});
	test('a rim on a limb is no thin limb', () => {
		const spec = toadSpec();
		spec.parts.push({ name: 'head_mass', bone: 'head', from: [-4, 12, -10], size: [8, 10, 7] }, { name: 'left_rim', bone: 'left_front_leg', from: [-8, 0, -3], size: [1, 6, 1] });
		expect(review(build(spec), { stage: 'final', rules: ['geo.thin_limb'] }).findings).toEqual([]);
	});
});

describe('shapes that are meant', () => {
	const rule = (s: Snapshot, id: string) => review(s, { stage: 'final', rules: [id] }).findings.map((f) => f.message);
	test('six or eight thin legs belong to an insect', () => {
		const legs = (pairs: number) => build({
			target: 'geckolib4.entity', texture: 256, bones: [{ name: 'body', pivot: [0, 20, 0] }, ...Array.from({ length: pairs * 2 }, (_, i) => ({ name: `${i % 2 ? 'left' : 'right'}_leg_${i >> 1}`, parent: 'body', pivot: [i % 2 ? -4 : 4, 20, i] as Vec3 }))],
			parts: [{ name: 'thorax', bone: 'body', from: [-4, 18, -4], size: [8, 8, 14] }, ...Array.from({ length: pairs * 2 }, (_, i) => ({ name: `shin_${i}`, bone: `${i % 2 ? 'left' : 'right'}_leg_${i >> 1}`, from: [i % 2 ? -5 : 4, 0, i] as Vec3, size: [1, 20, 1] as Vec3 }))],
		});
		expect(rule(legs(2), 'geo.thin_limb')).toHaveLength(1);
		expect(rule(legs(3), 'geo.thin_limb')).toEqual([]);
	});
	test('a ledge of half a pixel is no buried face', () => {
		const pair = (from: Vec3, depth: number) => {
			const { cubes } = gatherFacts(build({ target: 'java_block.1_20_1', texture: 64, parts: [{ name: 'spine', from: [6, 0, 7], size: [2, 12, 2] }, { name: 'edge', from, size: [2, 12, depth] }] }), { stage: 'uv' });
			return buried(cubes[0].faces.find(({ face }) => face === 'east')!, cubes);
		};
		expect(pair([8, 0, 7], 2)).toBe(true);
		expect(pair([8, 0, 6], 4)).toBe(true);
		expect(pair([8, 0, 7.5], 1)).toBe(false);
		expect(pair([8, 0, 7.1], 1.9)).toBe(false);
	});
	test('a polehammer beside a figure does not make its head small', () => {
		const spec = (pole: string) => { const figure = DEFECTS.find((d) => d.rule === 'geo.thin_limb')!.make(); const right = figure.bones[0]; figure.bones.push({ ...right, name: pole, ref: `${pole}~0000ff`, uuid: '0000ff00', parent: right.ref }); figure.cubes.push({ ...cube(0xff1, 'shaft', { from: [-12, 0, 0], to: [-11, 46, 1] }), parent: `${pole}~0000ff` }); return rule(figure, 'geo.small_head'); };
		expect(spec('post')).toHaveLength(1);
		expect(spec('hammer')).toEqual([]);
	});
	test('the full upper piece of a jointed cape is no card', () => {
		const cape = (hem: boolean) => build({
			target: 'geckolib4.entity', texture: 128, bones: [{ name: 'body', pivot: [0, 0, 0] }], parts: [{ name: 'torso', bone: 'body', from: [-4, 0, -2], size: [8, 24, 4] }, { name: 'cape_1', bone: 'body', from: [-5, 12, 6], size: [10, 12, 0] }, { name: 'cape_2', bone: 'body', from: [-5, 0, 6], size: [10, 12, 0] }],
			paint: ({ cube: name, x, y, h }) => (hem && name === 'cape_2' && y > h - 3 - (x % 3) ? -1 : 0x7a4030 + (y % 3) * 0x040404),
		});
		expect(rule(cape(false), 'flat.card')).toHaveLength(1);
		expect(rule(cape(true), 'flat.card')).toEqual([]);
	});
	test('a wing may turn anywhere along its hinge, but not in its own middle', () => {
		const wing = (pivot: Vec3) => build({
			target: 'geckolib4.entity', texture: 256, bones: [{ name: 'body', pivot: [0, 8, 0] }, { name: 'left_wing_1', parent: 'body', pivot: [-4, 12, 0] }, { name: 'left_wing_2', parent: 'left_wing_1', pivot }],
			parts: [
				{ name: 'torso', bone: 'body', from: [-4, 6, -8], size: [8, 8, 16] }, { name: 'bar_1', bone: 'left_wing_1', from: [-12, 12, -8], size: [8, 1, 1] }, { name: 'skin_1', bone: 'left_wing_1', from: [-12, 12, -7], size: [8, 0, 14] },
				{ name: 'bar_2', bone: 'left_wing_2', from: [-20, 12, -8], size: [8, 1, 1] }, { name: 'skin_2', bone: 'left_wing_2', from: [-20, 12, -7], size: [8, 0, 14] },
			],
		});
		expect(rule(wing([-12, 12, 0]), 'rig.pivot')).toEqual([]);
	});
	test('the open sides of clothes are no holes', () => {
		const dressed = (inflate: number) => {
			const spec = toadSpec();
			spec.texture = 128;
			const torso = spec.parts.find((p) => p.name === 'torso')!;
			spec.parts.push({ name: 'vest', bone: torso.bone, from: [torso.from[0], torso.from[1] + 1, torso.from[2]], size: [torso.size[0], torso.size[1] - 1, torso.size[2]], inflate });
			const paint = spec.paint!;
			spec.paint = (at) => (at.cube === 'vest' && (at.face === 'up' || at.face === 'down') ? -1 : paint(at));
			return rule(build(spec), 'tex.unpainted').filter((message) => message.includes('vest'));
		};
		expect(dressed(0.5)).toEqual([]);
	});
	test('one drawing on two planes of different size is no accident', () => {
		const s = DEFECTS.find((d) => d.rule === 'uv.overlap')!.make();
		const [a, b] = s.cubes;
		for (const f of Object.values(b.faces)) f.uv = [...a.faces.north.uv];
		for (const f of Object.values(a.faces)) f.uv = [...a.faces.north.uv];
		const pair = { ...s, cubes: [a, b] };
		expect(rule(pair, 'uv.overlap')).toEqual([]);
	});
});

describe('the strike', () => {
	const mover = (name: string, power: number) => ({ bone: { ref: name, name }, power });
	const parents: Record<string, string> = { chest: 'body', head: 'chest', jaw: 'head', left_ear: 'head', forearm: 'arm', arm: 'chest', tail: 'body' };
	const chain = (movers: ReturnType<typeof mover>[], clip = 'attack.charge') => strikingChain(movers, (ref) => parents[ref] ?? null, clip)?.chain.map((m) => m.bone.name);
	test('is carried by the outermost bone that matters, not by ears, legs or a jaw that opens a little', () => {
		const boar = [mover('body', 9), mover('chest', 2), mover('head', 8), mover('jaw', 1), mover('left_ear', 14), mover('left_front_leg', 20)];
		expect(chain(boar)).toEqual(['body', 'chest', 'head']);
		expect(chain([mover('head', 5), mover('jaw', 4)], 'bite')).toEqual(['head', 'jaw']);
		expect(chain([mover('chest', 4), mover('arm', 6), mover('forearm', 5), mover('head', 3)])).toEqual(['chest', 'arm', 'forearm']);
	});
	test('a hammer is wound up by the arm that carries it behind the back', () => {
		const said = (arm: [number, number, number, number][], hammer: [number, number, number, number][]) => {
			const s = build({
				target: 'geckolib4.entity', texture: 256,
				bones: [{ name: 'body', pivot: [0, 12, 0] }, { name: 'arm', parent: 'body', pivot: [6, 22, 0] }, { name: 'hammer', parent: 'arm', pivot: [6, 13, 0] }],
				parts: [{ name: 'torso', bone: 'body', from: [-4, 12, -2], size: [8, 12, 4] }, { name: 'arm', bone: 'arm', from: [4, 12, -2], size: [4, 12, 4] }, { name: 'shaft', bone: 'hammer', from: [5, 12, -16], size: [2, 2, 18] }, { name: 'face', bone: 'hammer', from: [3, 10, -20], size: [6, 6, 4] }],
				clips: [{ name: 'attack.slam', length: 24, tracks: { 'arm.rotation': arm, 'hammer.rotation': hammer } }],
			});
			return review(s, { stage: 'final', rules: ['anim.no_anticipation'] }).findings.map((f) => f.message);
		};
		// In the hand it turns only one way, from the first tick to the blow.
		expect(said([[0, 40, 0, 0], [9, 150, 0, 0], [12, 60, 0, 0], [24, 40, 0, 0]], [[0, 0, 0, 0], [9, -10, 0, 0], [12, -60, 0, 0], [24, 0, 0, 0]])).toEqual([]);
		expect(said([[0, 150, 0, 0], [4, 60, 0, 0], [24, 150, 0, 0]], [[0, 0, 0, 0], [4, -60, 0, 0], [24, 0, 0, 0]])).toEqual([expect.stringMatching(/^attack\.slam strikes from tick 0.*hammer never moves the other way first/)]);
	});
	test('is a tail or a leg when the clip is called after one', () => {
		expect(chain([mover('body', 6), mover('tail', 5)])).toEqual(['body']);
		expect(chain([mover('body', 6), mover('tail', 5)], 'attack.tail_swipe')).toEqual(['body', 'tail']);
		expect(chain([mover('body', 3), mover('left_front_leg', 9)], 'attack.kick')).toEqual(['left_front_leg']);
		expect(chain([mover('body', 0)])).toBeUndefined();
	});
	test('turns back half way: small drifts count, a second blow and a settle do not', () => {
		const path = (...z: number[]) => stutterOf(z.map((v): Vec3 => [0, 0, v]), 0.5);
		expect(path(3, 0, -4, -6.9, -6.4, -6, -8, -10, -4, 0)).toMatchObject({ from: 3, to: 5 });
		expect(path(3, 0, -5, -10.2, -9.6, -9, -9.6, -4, 0)).toMatchObject({ from: 3, to: 5 });
		expect(path(3, 0, -5, -10.2, -9.6, -9, -6, -2, 0)).toBeNull();
		expect(path(3, -8, 2, 3, -9, 0)).toBeNull();
		expect(path(0, 0, 0)).toBeNull();
	});
});

describe('review', () => {
	test('judges only what the stage has reached', () => {
		const s = toad();
		s.meta.stage = 'blockout';
		expect(review(s).checked.some((id) => id.startsWith('tex.') || id.startsWith('anim.'))).toBe(false);
		expect(guessStage({ ...s, meta: { v: 1 } })).toBe('anim_polish');
		expect(guessStage({ ...lamp(), meta: { v: 1 } })).toBe('texture');
	});
	test('the brief can agree on exceptions', () => {
		const horn = DEFECTS.find((d) => d.rule === 'geo.floating')!.make();
		expect(say(horn, { rules: ['geo.floating'] })).toHaveLength(1);
		expect(say(horn, { rules: ['geo.floating'], brief: { idea: 'x', limits: { floating: true } } })).toEqual([]);
		const teeth = DEFECTS.find((d) => d.rule === 'geo.budget')!.make();
		expect(say(teeth, { rules: ['geo.budget'], brief: { idea: 'x', limits: { cubes: 50 } } })).toEqual([]);
	});
	test('the budget is one finding that names only parts nobody would miss', () => {
		const s = DEFECTS.find((d) => d.rule === 'geo.budget')!.make();
		const [first] = review(s, { stage: 'form', rules: ['geo.budget'] }).findings;
		expect(first).toMatchObject({ refs: [], measured: '46 cubes', limit: '40' });
		s.cubes.push({ ...cube(99, 'spike', { from: [-1, 10, 4], to: [1, 14, 6] }), ref: 'spike~000099' });
		const [second] = review(s, { stage: 'form', rules: ['geo.budget'] }).findings;
		expect(keyOf(second)).toBe(keyOf(first));
		expect(second.fix).not.toMatch(/spike|eye/);
	});
	test('slats over a pit, a belt and a blade tip earn their place, warts do not', () => {
		const parts = [
			{ name: 'floor', from: [1, 0, 1], size: [14, 2, 14] }, { name: 'front_wall', from: [1, 2, 1], size: [14, 8, 1] }, { name: 'back_wall', from: [1, 2, 14], size: [14, 8, 1] },
			{ name: 'left_wall', from: [1, 2, 2], size: [1, 8, 12] }, { name: 'right_wall', from: [14, 2, 2], size: [1, 8, 12] },
			...[3, 6, 9, 12].map((x) => ({ name: `slat_${x}`, from: [x, 8, 2], size: [1, 1, 12] })),
			{ name: 'belt', from: [2, 5, 0], size: [12, 1, 1] }, { name: 'left_wart', from: [5, 7, 0], size: [1, 1, 1] }, { name: 'right_wart', from: [10, 7, 0], size: [1, 1, 1] }, { name: 'post', from: [4, 10, 1], size: [1, 5, 1] }, { name: 'tip', from: [4, 15, 1], size: [1, 1, 1] },
		] as PartSpec[];
		const found = review(build({ target: 'java_block.1_20_1', texture: 128, parts }), { stage: 'final', rules: ['geo.silhouette_useless'] }).findings;
		expect(found.map((f) => f.refs[0].split('~')[0])).toEqual(['left_wart', 'right_wart']);
	});
	test('a box may be a box, a cube is not a name', () => {
		const lazy = (name: string, target: 'java_block.1_20_1' | 'geckolib4.entity' = 'java_block.1_20_1') => review(build({ target, parts: [{ name, from: [0, 0, 0], size: [8, 8, 8] }] }), { rules: ['rig.names'], stage: 'blockout' }).findings;
		for (const name of ['box', 'crate', 'block', 'bone']) expect(lazy(name), name).toEqual([]);
		for (const name of ['cube', 'cube_1', 'bone_2', 'group', 'element3', 'new']) expect(lazy(name), name).toHaveLength(1);
		expect(lazy('cube')[0].fix).toContain('lid');
		expect(lazy('cube', 'geckolib4.entity')[0].fix).toContain('snout');
	});
	test('a small shared patch is a tell while nothing is painted, a note on a finished model', () => {
		const flicker = (s: Snapshot) => review(s, { stage: 'final', rules: ['geo.zfight'] }).findings;
		expect(flicker(fixture('item'))).toMatchObject([{ severity: 'note' }]);
		expect(flicker({ ...fixture('item'), pixels: {} })).toMatchObject([{ severity: 'tell', message: 'Faces in the same plane flicker: barb and blade (south).' }]);
	});
	test('advice against flicker names the move that keeps the outline', () => {
		const blade = (rotation: [number, number, number]) => build({ target: 'java_block.1_20_1', parts: [{ name: 'back', from: [7, 0, 6], size: [2, 8, 4] }, { name: 'edge', from: [7, 4, 5], size: [2, 5, 2], rotation }] });
		const [flat] = review({ ...blade([22.5, 0, 0]), pixels: {} }, { stage: 'final', rules: ['geo.zfight'] }).findings;
		expect(flat.fix).toMatch(/"ref":"edge~\w+","move":\[-?0\.05,0,0\]/);
		expect(flat.fix).toContain('exact: true');
		const s = blade([22.5, 0, 0]);
		for (const c of s.cubes) if (c.name === 'edge') [c.from[0], c.to[0], c.origin[0]] = [c.from[0] + 0.05, c.to[0] + 0.05, c.origin[0] + 0.05];
		expect(review({ ...s, pixels: {} }, { stage: 'final', rules: ['geo.zfight'] }).findings).toEqual([]);
	});
	test('faces nobody can see do not flicker, even under a rail whose hidden side is switched off', () => {
		const box = (rail: number) => {
			const s = build({ target: 'java_block.1_20_1', texture: 128, parts: [{ name: 'body', from: [1, 2, 3], size: [14, 7, 10] }, { name: 'post', from: [0, 1, 2], size: [2, 8, 2] }, { name: 'rail', from: [0, 9, 2], size: [rail, 3, 10] }] });
			s.cubes.find((c) => c.name === 'rail')!.faces.down.enabled = false;
			return review({ ...s, pixels: {} }, { stage: 'final', rules: ['geo.zfight'] }).findings;
		};
		expect(box(2)).toEqual([]);
		expect(box(1)).toHaveLength(1);
	});
	test('a curve may have crooked angles, a single part may not', () => {
		const tusk = (...tilts: [number, number, number][]) => build({ target: 'geckolib4.entity', bones: [{ name: 'head', pivot: [0, 0, 0] }], parts: [{ name: 'skull', bone: 'head', from: [-4, 0, -4], size: [8, 8, 8] }, ...tilts.map((rotation, i): PartSpec => ({ name: `horn_${i}`, bone: 'head', from: [-1, 7 + i * 3, -1], size: [2, 4, 2], rotation }))] });
		const odd = (s: Snapshot) => review(s, { stage: 'final', rules: ['geo.odd_angle'] }).findings;
		expect(odd(tusk([13.4, 0, 0], [37.2, 0, 0]))).toEqual([]);
		expect(odd(tusk([13.4, 0, 0]))).toHaveLength(1);
		// Side by side with the same crooked angle is no curve.
		expect(odd(tusk([13.4, 0, 0], [13.4, 0, 0]))).toHaveLength(1);
	});
	test('a turned cube may sit between the pixels, a straight one beside it may not', () => {
		const at = (rotation: [number, number, number]) => build({ target: 'java_block.1_20_1', parts: [{ name: 'foot', from: [0, 0, 0], size: [4, 4, 4] }, { name: 'horn', from: [6.13, 4, 6], size: [2, 5, 2], rotation }] });
		expect(say(at([0, 0, 22.5]), { rules: ['geo.subpixel'] })).toEqual([]);
		expect(say(at([0, 0, 0]), { rules: ['geo.subpixel'] })).toHaveLength(1);
	});
	test('a promised asymmetry that is missing is more than a note', () => {
		const s = DEFECTS.find((d) => d.rule === 'geo.perfect_symmetry')!.make();
		expect(review(s, { stage: 'final', brief: { idea: 'x', asymmetry: 'a scar over the left eye' }, rules: ['geo.perfect_symmetry'] }).findings[0]).toMatchObject({ severity: 'tell', message: expect.stringContaining('scar') });
	});
	test('a waiver covers its parts and nothing else', () => {
		const s = DEFECTS.find((d) => d.rule === 'geo.floating')!.make();
		const [finding] = review(s, { stage: 'final' }).findings;
		s.meta.waivers = [{ rule: 'geo.floating', refs: finding.refs, reason: 'a halo', rev: 1 }];
		const report = review(s, { stage: 'final' });
		expect(report.findings.filter((f) => f.rule === 'geo.floating')).toEqual([]);
		expect(report.waived).toHaveLength(1);
		expect(covers({ rule: 'geo.floating', refs: ['other~000000'], reason: '', rev: 0 }, finding)).toBe(false);
		expect(covers({ rule: 'geo.floating', reason: '', rev: 0 }, finding)).toBe(true);
	});
	test('says when it could not see', () => {
		const { pixels: _p, motion: _m, ...blind } = toad();
		expect(review(blind, { stage: 'final' }).blind).toEqual(['texture', 'animation']);
		expect(review(blind, { stage: 'final' }).findings).toEqual([]);
	});
	test('an empty project is fine', () => {
		const s = toad();
		Object.assign(s, { cubes: [], bones: [], animations: [], textures: [] });
		expect(review(s, { stage: 'final' }).findings).toEqual([]);
	});
	test('is pure and quick', () => {
		const s = toad(), before = JSON.stringify({ ...s, pixels: null });
		const first = JSON.stringify(review(s, { stage: 'final' }));
		expect(JSON.stringify(review(s, { stage: 'final' }))).toBe(first);
		expect(JSON.stringify({ ...s, pixels: null })).toBe(before);
		const start = performance.now();
		review(s, { stage: 'final' });
		expect(performance.now() - start).toBeLessThan(400);
	});
});

test('forms finds parts by names in any script, and a name without a letter means none', () => {
	const named = (part: string, cube: string) => {
		const s = goodClub();
		for (const c of s.cubes) if (c.name.startsWith('body')) c.name = cube;
		s.meta.brief!.forms = [{ part, section: 'flat' }];
		return [...declared(gatherFacts(s, { stage: 'final' })).keys()].map((c) => c.cube.name);
	};
	const some = named('gövde', 'gövde');
	expect(some.length).toBeGreaterThan(0);
	expect(new Set(some)).toEqual(new Set(['gövde']));
	expect(new Set(named('剣', '剣'))).toEqual(new Set(['剣']));
	expect(named('--', 'body')).toEqual([]);
});
