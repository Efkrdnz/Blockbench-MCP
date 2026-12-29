import type { Vec3 } from '@bbmcp/contract';
import { formatRgb } from '../texture/ramp.ts';
import type { Opened } from './open.ts';
import { eachPoint } from './volume.ts';

/** Where the file has light of its own, by part, the largest first. */
export function glows({ stage, volume, at, parts }: Opened): { part: string; color: string; at: Vec3 }[] {
	const { mesh, images, position } = stage, { materials, uv, index } = mesh;
	const found = parts.map(() => ({ count: 0, all: 0, color: [0, 0, 0], at: [0, 0, 0] }));
	for (let t = 0; t < index.length / 3; t++) {
		const { glow, glowImage } = materials[mesh.material[t]], picture = glowImage === null ? null : images[glowImage];
		if (!glow || !glow.some((v) => v > 40) || (glowImage !== null && (!picture || !uv))) continue;
		const [i, j, k] = [0, 1, 2].map((c) => index[t * 3 + c]);
		eachPoint(position, index, t, 0.4, (x, y, z, p, q) => {
			const cell = [x, y, z].map((v, a) => Math.floor((v - volume.lo[a]) * volume.res));
			let part = -1;
			for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (part < 0) part = at[((cell[2] + dz) * volume.n[1] + cell[1] + dy) * volume.n[0] + cell[0] + dx] ?? -1;
			if (part < 0) return;
			let color: number[] = glow;
			if (picture && uv) {
				const [u, v] = [0, 1].map((a) => uv[i * 2 + a] * (1 - p - q) + uv[j * 2 + a] * p + uv[k * 2 + a] * q);
				const o = (Math.floor((v - Math.floor(v)) * picture.height) * picture.width + Math.floor((u - Math.floor(u)) * picture.width)) * 4;
				color = [0, 1, 2].map((a) => (picture.data[o + a] * glow[a]) / 255);
			}
			const own = found[part];
			own.all++;
			if (Math.max(...color) < 70) return;
			own.count++;
			for (let a = 0; a < 3; a++) (own.color[a] += color[a]), (own.at[a] += [x, y, z][a]);
		});
	}
	return found.map((own, i) => ({ ...own, part: parts[i].name })).filter(({ count, all }) => count > 6 && count > 0.02 * all).sort((a, b) => b.count - a.count).slice(0, 6)
		.map(({ part, count, color, at }) => ({ part, color: formatRgb(color.map((v) => v / count) as Vec3), at: at.map((v) => Math.round(v / count)) as Vec3 }));
}
