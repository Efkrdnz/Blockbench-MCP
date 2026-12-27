import type { Snapshot, Vec3 } from '@bbmcp/contract';
import { build, dice, shade, type BoneSpec, type ClipSpec, type ModelSpec, type Painter, type PartSpec } from './samples.ts';

/** Ways a program paints when nobody looks: one flat colour per cube and a formula on top. */
export const LAZY_PAINT: Record<string, (random: () => number) => (rgb: number, at: Parameters<Painter>[0]) => number> = {
	noise: (random) => (rgb) => shade(rgb, 0.8 + random() * 0.4),
	speckle: (random) => (rgb) => shade(rgb, [0.75, 0.9, 1, 1.15][Math.floor(random() * 4)]),
	gradient: () => (rgb, { y, h }) => shade(rgb, 1.25 - (0.6 * y) / Math.max(1, h - 1)),
	glow: () => (rgb, { x, y, w, h }) => shade(rgb, 1.25 - 0.9 * Math.hypot(x / Math.max(1, w - 1) - 0.5, y / Math.max(1, h - 1) - 0.5)),
	bevel: () => (rgb, { x, y, w, h }) => shade(rgb, [0.65, 0.85, 1][Math.min(2, x, y, w - 1 - x, h - 1 - y)]),
	flat: () => (rgb) => rgb,
};
export const lazyColour = (i: number) => ((60 + ((i * 37) % 140)) << 16) | ((50 + ((i * 61) % 150)) << 8) | (40 + ((i * 89) % 130));

/** Whole models with the habits the rules are about: realistic proportions, clutter, formula shading, machine movement. */
export function slop(kind: 'stalker' | 'golem' | 'lantern', style: keyof typeof LAZY_PAINT, seed = 1): Snapshot {
	const random = dice(seed * 101 + 7);
	const pick = (a: number, b: number) => Math.round((a + random() * (b - a)) * 10) / 10;
	const parts: PartSpec[] = [], bones: BoneSpec[] = [];
	const add = (name: string, bone: string | undefined, from: Vec3, size: Vec3, extra: Partial<PartSpec> = {}) => parts.push({ name, bone, from, size, ...extra });
	if (kind === 'lantern') {
		add('base', undefined, [3, 0, 3], [10, 1.5, 10]);
		add('core', undefined, [5, 1.5, 5], [6, 8.5, 6]);
		for (let i = 0; i < 4; i++) add(`pillar_${i + 1}`, undefined, [i % 2 ? 11.2 : 3.8, 1.5, i > 1 ? 11.2 : 3.8], [1, 8.5, 1]);
		for (let i = 0; i < 12; i++) add(`rivet_${i + 1}`, undefined, [3.5 + (i % 4) * 2.7, 9.6, 2.7 + Math.floor(i / 4) * 4], [0.6, 0.6, 0.6]);
		add('top', undefined, [3, 10, 3], [10, 1.5, 10]);
		add('ring', undefined, [7, 11.5, 7.5], [2, 2, 1], { rotation: [0, 0, pick(10, 20)] });
	} else {
		const tall = kind === 'stalker', leg = tall ? 20 : 14, arm = tall ? 1 : 5;
		for (const [name, parent, pivot] of [['body', undefined, [0, leg, 0]], ['head', 'body', [0, leg + 14, 0]], ['left_arm', 'body', [0, 0, 0]], ['right_arm', 'body', [0, 0, 0]], ['left_leg', 'body', [-2, leg, 0]], ['right_leg', 'body', [2, leg, 0]]] as const) bones.push({ name, parent, pivot: [...pivot] as Vec3 });
		add('body_main', 'body', [-4, leg, -2], [8, 14, 4]);
		add('head_main', 'head', [-2.5, leg + 14, -2.5], [5, 5, 5]);
		for (const [side, x] of [['left', -1], ['right', 1]] as const) {
			add(`${side}_arm_main`, `${side}_arm`, [x < 0 ? -4 - arm : 4, leg - 2, -arm / 2], [arm, 16, arm]);
			add(`${side}_leg_main`, `${side}_leg`, [x < 0 ? -4 : 1, 0, -1.5], [3, leg, 3]);
			add(`${side}_eye`, 'head', [x < 0 ? -2 : 1, leg + 16, -2.5], [1, 1, 0.5]);
			for (let i = 0; i < 4; i++) add(`${side}_claw_${i + 1}`, `${side}_arm`, [(x < 0 ? -4 - arm : 4) + i * 0.6, leg - 3.5, -0.5], [0.5, 1.5, 0.5], { rotation: [pick(5, 40), 0, 0] });
		}
		for (let i = 0; i < 8; i++) add(`spike_${i + 1}`, 'body', [-0.5, leg + 1 + i * 1.6, 2], [1, 1, 2], { rotation: [pick(10, 50), 0, 0] });
	}
	const lazy = LAZY_PAINT[style](random);
	const order = [...new Set(parts.map((p) => p.name.replace(/^(left|right)_/, '').replace(/_\d+$/, '')))];
	const all = ['body', 'head', 'left_arm', 'right_arm', 'left_leg', 'right_leg'];
	const move = (ticks: number[], swing: number): ClipSpec['tracks'] => Object.fromEntries(all.map((b, i) => [`${b}.rotation`, ticks.map((t, k) => [t, k % 2 ? swing * (i % 2 ? 1 : -1) * (b === 'body' ? 0.2 : 1) : 0, 0, 0])]));
	const spec: ModelSpec = {
		target: kind === 'lantern' ? 'java_block.1_20_1' : 'geckolib4.entity', texture: 128, bones, parts,
		paint: (at) => lazy(lazyColour(order.indexOf(at.cube.replace(/^(left|right)_/, '').replace(/_\d+$/, '')) + seed), at),
		clips: kind === 'lantern' ? [] : [
			{ name: 'idle', length: 40, loop: 'loop', tracks: move([0, 20, 40], 4) },
			{ name: 'walk', length: 20, loop: 'loop', tracks: move([0, 5, 10, 15, 20], 30) },
			{ name: 'attack', length: 20, tracks: move([0, 10, 20], 60) },
		],
	};
	return build(spec);
}
export function slopSet(): { name: string; snapshot: Snapshot }[] {
	return (['stalker', 'golem', 'lantern'] as const).flatMap((kind) => Object.keys(LAZY_PAINT).map((style, i) => ({ name: `${kind}-${style}`, snapshot: slop(kind, style, i + 1) })));
}
