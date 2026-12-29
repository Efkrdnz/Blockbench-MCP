import type { Vec3 } from '@bbmcp/contract';

/** The moments that are enough: straight lines between them stay within `off` of every value. */
export function compact(values: readonly Vec3[], off: number): number[] {
	const keep = [0, values.length - 1], open: [number, number][] = [[0, values.length - 1]];
	while (open.length) {
		const [a, b] = open.pop()!;
		let far = off, at = -1;
		for (let t = a + 1; t < b; t++) for (let k = 0; k < 3; k++) {
			const line = values[a][k] + ((values[b][k] - values[a][k]) * (t - a)) / (b - a), d = Math.abs(values[t][k] - line);
			if (d > far) (far = d), (at = t);
		}
		if (at < 0) continue;
		keep.push(at);
		open.push([a, at], [at, b]);
	}
	return [...new Set(keep)].sort((a, b) => a - b);
}
