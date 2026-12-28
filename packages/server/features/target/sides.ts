import type { Snapshot } from '@bbmcp/contract';
import { direction, project } from '../vision/camera.ts';
import { Image } from '../vision/image.ts';
import { rasterise } from '../vision/raster.ts';
import { buildScene } from '../vision/scene.ts';
import { painter } from '../vision/view.ts';

const SIDES = { front: 0, left: 90, back: 180, right: 270 } as const;
/** From one block below to one above, and as wide. */
const VIEW = 48, CELL = 4;
/** Colour steps between two patches of 4x4 px, and the share of such patches, that make two sides another picture. Grain stays below. */
const CLEAR = 16, SHARE = 0.12;

/** What a side shows, blurred: grain disappears, a mark or a door stays. Red, green, blue and how much of the patch is covered. */
function patches(scene: ReturnType<typeof buildScene>, yaw: number): Float64Array {
	const d = direction('', yaw, 0);
	const [cx, cy] = project({ ...d, scale: 1, cx: 0, cy: 0 }, [8, 8, 8]);
	const { face, color } = rasterise(scene, { ...d, scale: 1, cx: VIEW / 2 - cx, cy: VIEW / 2 - cy }, VIEW, VIEW, { paint: painter('unlit', scene), background: new Image(VIEW, VIEW, [128, 128, 128]), samples: 2 });
	const across = VIEW / CELL, samples = (2 * CELL) ** 2;
	const out = new Float64Array(across * across * 4);
	for (let i = 0; i < face.length; i++) {
		const at = (Math.floor(i / (VIEW * 2) / (2 * CELL)) * across + Math.floor((i % (VIEW * 2)) / (2 * CELL))) * 4;
		for (let k = 0; k < 3; k++) out[at + k] += color[i * 3 + k] / samples;
		if (face[i] >= 0) out[at + 3] += 255 / samples;
	}
	return out;
}

/** The side of a block that looks clearly different from its front, if there is one: such a block needs to know which way it faces. */
export function otherSide(snapshot: Snapshot): string | undefined {
	const scene = buildScene(snapshot);
	const front = patches(scene, SIDES.front);
	const share = (side: 'left' | 'back' | 'right') => {
		const other = patches(scene, SIDES[side]);
		let used = 0, apart = 0;
		for (let at = 0; at < front.length; at += 4) {
			if (!front[at + 3] && !other[at + 3]) continue;
			used++;
			if ([0, 1, 2, 3].some((k) => Math.abs(front[at + k] - other[at + k]) > CLEAR)) apart++;
		}
		return apart / used;
	};
	const [side, most] = (['left', 'back', 'right'] as const).map((name) => [name, share(name)] as const).reduce((best, next) => (next[1] > best[1] ? next : best));
	return most > SHARE ? side : undefined;
}
