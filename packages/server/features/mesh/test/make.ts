import type { SourceMesh } from '../source.ts';
import type { Placement } from '../stage.ts';
import type { Turning } from '../frame.ts';

type P = readonly number[];
export type Solid = { from: P; to: P; color?: P; object?: string; material?: string; bend?: (p: P) => P };

/** Boxes as a 3D file: closed surfaces, finely cut so that `bend` can curve them. */
export function meshOf(solids: Solid[], extra: Partial<SourceMesh> = {}): SourceMesh {
	const position: number[] = [], index: number[] = [], color: number[] = [], material: number[] = [], object: number[] = [];
	const objects = [...new Set(solids.map((s) => s.object ?? 'thing'))], materials = [...new Set(solids.map((s) => s.material ?? 'paint'))];
	for (const { from, to, color: paint = [200, 200, 200], object: name = 'thing', material: stuff = 'paint', bend = (p: P) => p } of solids) {
		const put = (p: P) => (position.push(...bend(p)), color.push(...paint, 255), position.length / 3 - 1);
		for (let k = 0; k < 3; k++) for (const side of [0, 1]) {
			const [u, v] = [(k + 1) % 3, (k + 2) % 3], cuts = [u, v].map((a) => Math.max(1, Math.min(24, Math.ceil(to[a] - from[a]))));
			const at = (i: number, j: number) => {
				const p = [0, 0, 0];
				p[k] = side ? to[k] : from[k];
				p[u] = from[u] + ((to[u] - from[u]) * i) / cuts[0];
				p[v] = from[v] + ((to[v] - from[v]) * j) / cuts[1];
				return put(p);
			};
			for (let i = 0; i < cuts[0]; i++) for (let j = 0; j < cuts[1]; j++) {
				const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
				index.push(...(side ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
				for (let t = 0; t < 2; t++) material.push(materials.indexOf(stuff)), object.push(objects.indexOf(name));
			}
		}
	}
	return {
		format: 'glb', position: Float32Array.from(position), index: Uint32Array.from(index), uv: null, color: Uint8Array.from(color), material: Uint16Array.from(material), object: Uint16Array.from(object),
		materials: materials.map((name) => ({ name, color: [255, 255, 255, 255], image: null, glow: null, glowImage: null, cutout: false })), images: [], objects: objects.map((name) => ({ name })),
		joints: [], skin: null, clips: [], up: { axis: 'y', sign: 1, known: true }, front: { axis: 'z', sign: -1, known: true }, unit: null, notes: [], ...extra,
	};
}
export const free: Turning = { angles: null, singleAxis: false }, block: Turning = { angles: [-45, -22.5, 0, 22.5, 45], singleAxis: true };
export const placed = (size: number, more: Partial<Placement> = {}): Placement => ({ up: 'y', front: '-z', straighten: 'no', size, measure: 'longest', middle: 0, ...more });

/** A dog as large as life: 24 px long, body, head, four legs, tail. One object, nothing says what is what. */
export const dog: Solid[] = [
	{ from: [-3, 7, -7], to: [3, 13, 9], color: [150, 90, 40] },
	{ from: [-2.5, 11, -13], to: [2.5, 17, -7], color: [150, 90, 40] },
	...[-3, 1].flatMap((x) => [-6, 6].map((z) => ({ from: [x, 0, z], to: [x + 2, 7, z + 2], color: [240, 230, 210] }))),
	{ from: [-0.75, 11.5, 9], to: [0.75, 13, 15], color: [150, 90, 40] },
];
