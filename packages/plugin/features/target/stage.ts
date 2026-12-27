import { multiply, rotation, scaling, translation, type Matrix, type Vec3 } from '@bbmcp/contract';

/**
 * Where the game puts an item before its display values apply, in pixels. The server measures with the same numbers the
 * pictures are drawn with.
 */
export const EYE = { at: [0.56 * 16, -0.52 * 16, -0.72 * 16] as Vec3, fov: 70, aspect: 16 / 9 };

/** Entity models are built upside down, 1.501 blocks above the ground. */
export const PLAYER = { height: 24.016, shoulder: [-5, 2, 0] as Vec3, armTurn: -18 };
const player = multiply(translation([0, PLAYER.height, 0]), scaling([-1, -1, 1]));
const arm = multiply(multiply(player, translation(PLAYER.shoulder)), rotation([PLAYER.armTurn, 0, 0]));
const hand = multiply(multiply(arm, rotation([-90, 0, 0])), rotation([0, 180, 0]));

/** From the item's own space into the scene: +x right, +y up. First person looks along -z, the player in third person too. */
export const CHAIN: Record<'firstperson' | 'thirdperson' | 'gui', Matrix> = {
	firstperson: translation(EYE.at),
	thirdperson: multiply(hand, translation([1, 2, -10])),
	gui: translation([0, 0, 0]),
};
/** Half way through its bobbing, a dropped item hovers 1.6 pixels up and a quarter block of its own size more. */
export const groundHeight = (scale: number) => 1.6 + 4 * scale;
