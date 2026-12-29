import type { Vec3 } from '@bbmcp/contract';
import type { Form, Plot } from './form.ts';
import type { Placed, Surface } from './surface.ts';

export const SIDES = ['front', 'left', 'back', 'right', 'top', 'bottom'] as const;
export type Side = (typeof SIDES)[number];

/** Towards the viewer, to the right and up in the picture. The same as in bb_look: left is the model's own left. */
const LOOK: Record<Side, [Vec3, Vec3, Vec3]> = {
	front: [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
	left: [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
	back: [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
	right: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
	top: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
	bottom: [[0, -1, 0], [-1, 0, 0], [0, 0, -1]],
};
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const FAR = 64;

/**
 * Several cubes as one picture, seen straight from one side: a stripe or a border drawn here runs over all of them, turned
 * ones included. Every pixel of a face that can be seen gets a place, so nothing stays unpainted between two cubes.
 */
export function sideSurface(side: Side, parts: readonly { surface: Surface; plot: Plot }[], form: Form): Surface | null {
	const [toward, right, up] = LOOK[side];
	/** Of cubes drawn on together the front one gets the paint, shells included. */
	const only = new Set(parts.map(({ plot }) => plot.cube.uuid));
	// A part of half a pixel, or one that box UV rounds down, has pixels of another size. They must not decide for all.
	const votes = new Map<number, number>();
	for (const { plot } of parts) {
		const own = Math.round(plot.density * 4) / 4;
		votes.set(own, (votes.get(own) ?? 0) + plot.width * plot.height);
	}
	const density = [...votes].sort((a, b) => b[1] - a[1])[0][0];
	const seen: { at: number; u: number; v: number; label: string; hidden: boolean; thin: boolean }[] = [];
	for (const { surface, plot } of parts) {
		const facing = dot(plot.out, toward);
		const size = plot.cube.to.map((v, i) => v - plot.cube.from[i]);
		const thin = Math.min(...size) * density <= 1.01;
		if (facing < 0.2 && !thin) continue;
		for (let y = 0; y < surface.height; y++) {
			for (let x = 0; x < surface.width; x++) {
				const at = surface.at(x, y);
				if (at < 0) continue;
				const point = plot.world(x, y);
				let hidden = facing < 0.2;
				const start = point.map((v, i) => v + (plot.out[i] * 0.4) / density) as Vec3;
				for (let k = 0; k < FAR && !hidden; k += 0.75) hidden = form.inside(start.map((v, i) => v + toward[i] * k) as Vec3, only);
				seen.push({ at, u: dot(point, right) * density, v: -dot(point, up) * density, label: surface.label, hidden, thin });
			}
		}
	}
	const shown = seen.filter((pixel) => !pixel.hidden);
	if (!shown.length) return null;
	const [left, top] = [Math.floor(Math.min(...shown.map((p) => p.u)) + 1e-4), Math.floor(Math.min(...shown.map((p) => p.v)) + 1e-4)];
	const width = Math.floor(Math.max(...shown.map((p) => p.u)) + 1e-4) - left + 1, height = Math.floor(Math.max(...shown.map((p) => p.v)) + 1e-4) - top + 1;
	const field: Placed[] = [];
	const turned = new Set<number>(), front = new Map<number, number[]>(), all = new Map<number, number[]>();
	for (const { at, u, v, hidden, thin } of seen) {
		const x = Math.max(0, Math.min(width - 1, Math.floor(u + 1e-4) - left)), y = Math.max(0, Math.min(height - 1, Math.floor(v + 1e-4) - top));
		const key = y * width + x;
		const add = (map: Map<number, number[]>) => void (map.get(key)?.push(at) ?? map.set(key, [at]));
		if (!hidden) {
			add(front);
			const off = (v: number) => Math.abs(v - Math.floor(v) - 0.5) > 0.02;
			const crooked = off(u) || off(v);
			if (crooked) turned.add(key);
			field.push({ at, x: u - left, y: v - top, off: crooked });
		}
		if (!hidden || thin) add(all);
	}
	const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
	const read = (map: Map<number, number[]>) => (x: number, y: number) => (inside(x, y) ? (map.get(y * width + x) ?? []) : []);
	const exact = read(front);
	// Between the pixels of a turned face a place can stay empty. It belongs to its neighbour.
	const spots = (x: number, y: number): readonly number[] => {
		const here = exact(x, y);
		if (here.length || !inside(x, y)) return here;
		// Between straight cubes an empty place is a real gap, such as the one between two teeth.
		const crooked = (px: number, py: number) => (turned.has(py * width + px) ? exact(px, py) : []);
		const [w, e, n, s] = [crooked(x - 1, y), crooked(x + 1, y), crooked(x, y - 1), crooked(x, y + 1)];
		return w.length && e.length ? w.slice(0, 1) : n.length && s.length ? n.slice(0, 1) : here;
	};
	const place = (axis: Vec3, at: number) => {
		const i = axis.findIndex((v) => Math.abs(v) > 0.5);
		return `${'xyz'[i]} ${Math.round(((axis[i] * at) / density) * 100) / 100}`;
	};
	const origin = `The upper left corner is ${place(right, left)}, ${place(up, -top)} in the model`;
	return { label: `the ${side} side`, origin, width, height, at: (x, y) => spots(x, y)[0] ?? -1, spots, field, through: read(all), faces: [...new Set(shown.map((p) => p.label))] };
}
