import type { Vec3 } from '@bbmcp/contract';

/**
 * Sizes of vanilla models in pixels, width x height x depth of the solid cubes: no hats, saddles or second skins.
 * Numbers only, measured from the player and mob presets in Blockbench 5.2.4. `body` is its biggest cube the way it
 * lies in the world, `limb` is one leg, `cubes` counts what a player sees.
 */
export interface Vanilla {
	name: string;
	build: 'two legs' | 'four legs' | 'many legs' | 'other';
	size: Vec3;
	head: Vec3;
	body: Vec3;
	limb: Vec3 | null;
	cubes: number;
}

const row = (name: string, build: Vanilla['build'], size: Vec3, head: Vec3, body: Vec3, limb: Vec3 | null, cubes: number): Vanilla => ({ name, build, size, head, body, limb, cubes });

export const RULER: readonly Vanilla[] = [
	row('player', 'two legs', [16, 32, 8], [8, 8, 8], [8, 12, 4], [4, 12, 4], 6),
	row('skeleton', 'two legs', [12, 32, 8], [8, 8, 8], [8, 12, 4], [2, 12, 2], 6),
	row('villager', 'two legs', [16, 34, 8], [8, 10, 8], [8, 12, 6], [4, 12, 4], 8),
	row('iron_golem', 'two legs', [26, 43, 14], [8, 10, 8], [18, 12, 11], [6, 16, 5], 8),
	row('warden', 'two legs', [48, 59, 12], [16, 16, 10], [18, 21, 11], [6, 13, 6], 10),
	row('creeper', 'four legs', [8, 26, 12], [8, 8, 8], [8, 12, 4], [4, 6, 4], 6),
	row('pig', 'four legs', [10, 16, 24], [8, 8, 8], [10, 8, 16], [4, 6, 4], 7),
	row('cow', 'four legs', [12, 25, 24], [8, 8, 6], [12, 10, 18], [4, 12, 4], 9),
	row('sheep', 'four legs', [10, 22, 22], [6, 6, 8], [8, 6, 16], [4, 12, 4], 6),
	row('wolf', 'four legs', [8, 16, 27], [6, 6, 4], [6, 6, 9], [2, 8, 2], 11),
	row('fox', 'four legs', [8, 12, 29], [8, 6, 6], [6, 6, 11], [2, 6, 2], 10),
	row('polar_bear', 'four legs', [14, 19, 35], [7, 7, 7], [14, 11, 14], [4, 10, 8], 10),
	row('hoglin', 'four legs', [22, 32, 41], [14, 6, 19], [16, 14, 26], [6, 14, 6], 11),
	row('ravager', 'four legs', [24, 37, 57], [16, 20, 16], [14, 20, 16], [8, 37, 8], 12),
	row('camel', 'four legs', [15, 44, 44], [7, 14, 7], [15, 12, 27], [5, 21, 5], 14),
	row('chicken', 'two legs', [8, 15, 12], [4, 6, 3], [6, 6, 8], [3, 5, 3], 8),
	row('frog', 'four legs', [19, 8, 15], [7, 3, 9], [7, 3, 9], [3, 3, 4], 16),
	row('spider', 'many legs', [33, 13, 27], [8, 8, 8], [10, 8, 12], [16, 2, 2], 11),
	row('bee', 'other', [23, 11, 15], [7, 7, 10], [7, 7, 10], null, 9),
	row('silverfish', 'other', [10, 8, 17], [3, 2, 2], [6, 4, 3], null, 10),
	row('chest', 'other', [14, 14, 15], [14, 5, 14], [14, 10, 14], null, 3),
];
/** Pixels in one block, and how tall a player's model is. */
export const BLOCK = 16;
export const PLAYER = 32;
