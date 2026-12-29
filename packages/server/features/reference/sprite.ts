import type { Source } from './picture.ts';

/** Pixel art, at its own size: `by` picture pixels were one pixel of the drawing. */
export interface Sprite {
	source: Source;
	by: number;
}

/**
 * Tells pixel art from a drawing or photo. Enlarged pixel art is brought back to its own size. Its pixels are decisions
 * and are never averaged.
 */
export function asSprite({ w, h, data }: Source, force = false): Sprite | null {
	const same = (a: number, b: number) => (data[a + 3] < 8 && data[b + 3] < 8) || (Math.abs(data[a] - data[b]) < 3 && Math.abs(data[a + 1] - data[b + 1]) < 3 && Math.abs(data[a + 2] - data[b + 2]) < 3 && Math.abs(data[a + 3] - data[b + 3]) < 3);
	let by = 1;
	const divides = (n: number) => {
		if (w % n || h % n) return false;
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!same((y * w + x) * 4, ((y - (y % n)) * w + x - (x % n)) * 4)) return false;
		return true;
	};
	for (let n = Math.min(64, w, h); n > 1; n--) if (divides(n)) {
		by = n;
		break;
	}
	const [sw, sh] = [w / by, h / by], small = new Uint8Array(sw * sh * 4), colors = new Set<number>();
	for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
		const from = (y * by * w + x * by) * 4;
		small.set(data.subarray(from, from + 4), (y * sw + x) * 4);
		if (data[from + 3]) colors.add((data[from] << 16) | (data[from + 1] << 8) | data[from + 2]);
	}
	const pixelArt = Math.max(sw, sh) <= 128 && (by > 1 || colors.size <= Math.max(48, Math.sqrt(sw * sh) * 2));
	return pixelArt || force ? { source: { w: sw, h: sh, data: small }, by } : null;
}
