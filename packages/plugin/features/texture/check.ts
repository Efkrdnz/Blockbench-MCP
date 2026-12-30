import { FACES, faceDensity, type Cube, type FaceName } from '@bbmcp/contract';
import { bitmapRect, type Sheet } from './surface.ts';

export interface UvProblem {
	kind: 'overlap' | 'outside' | 'density' | 'fraction';
	refs: string[];
	message: string;
}
type Uses = (cube: Cube, face: FaceName) => boolean;

/** Technical faults only. Islands that lie exactly on top of each other are shared on purpose. */
export function uvProblems(cubes: readonly Cube[], sheet: Sheet, uses: Uses = () => true, optionalBoxUv = false): UvProblem[] {
	const out: UvProblem[] = [];
	const rects: { label: string; cube: Cube; x: number; y: number; w: number; h: number }[] = [];
	for (const cube of cubes) {
		const outside: string[] = [], off: string[] = [];
		if (hasFraction(cube)) out.push({ kind: 'fraction', refs: [cube.ref], message: `${cube.ref}: box UV needs whole sizes, this cube is ${cube.to.map((v, i) => round(v - cube.from[i])).join('x')}. Paint would not line up. ${optionalBoxUv ? 'Action pack gives it per-face UV, which holds any size' : 'Round the size and use inflate for the rest'}` });
		for (const face of FACES) {
			if (!cube.faces[face].enabled || !uses(cube, face)) continue;
			const [du, dv] = faceDensity(cube, face);
			if (!du || !dv) continue;
			const { rect: [x, y, w, h] } = bitmapRect(cube.faces[face].uv, sheet);
			if (x < 0 || y < 0 || x + w > sheet.width || y + h > sheet.height / sheet.frames) outside.push(face);
			if (Math.abs(du - 1) > 0.01 || Math.abs(dv - 1) > 0.01) off.push(`${face} ${round(du)}x${round(dv)}`);
			rects.push({ label: `${cube.ref}.${face}`, cube, x, y, w, h });
		}
		if (outside.length) out.push({ kind: 'outside', refs: [cube.ref], message: `${cube.ref}: ${outside.join(', ')} leave the texture` });
		if (off.length) out.push({ kind: 'density', refs: [cube.ref], message: `${cube.ref}: not one texture pixel per model pixel (${off.join(', ')})` });
	}
	const pairs = new Map<string, { a: Cube; b: Cube; count: number }>();
	for (let i = 0; i < rects.length; i++) {
		for (let j = i + 1; j < rects.length; j++) {
			const a = rects[i], b = rects[j];
			if (a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y) continue;
			if (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h) continue;
			const key = `${a.cube.uuid} ${b.cube.uuid}`;
			const pair = pairs.get(key) ?? { a: a.cube, b: b.cube, count: 0 };
			pair.count++;
			pairs.set(key, pair);
		}
	}
	for (const { a, b } of pairs.values()) out.push({ kind: 'overlap', refs: [...new Set([a.ref, b.ref])], message: a === b ? `${a.ref}: its own faces overlap` : `${a.ref} and ${b.ref} overlap: painting one spoils the other` });
	return out;
}
/** Minecraft and Blockbench disagree on box UV of 2.5 px cubes depending on the format, so nobody can paint them reliably. */
export const hasFraction = (cube: Cube) => cube.boxUv && cube.to.some((v, i) => Math.abs(v - cube.from[i] - Math.round(v - cube.from[i])) > 1e-3);
const round = (v: number) => Math.round(v * 100) / 100;

/** Cubes whose pixels all lie on the same place, as groups. */
export function sharedIslands(cubes: readonly Cube[], uses: Uses = () => true): Cube[][] {
	const groups = new Map<string, Cube[]>();
	for (const cube of cubes) {
		const rects = FACES.filter((face) => cube.faces[face].enabled && uses(cube, face)).map((face) => {
			const [x1, y1, x2, y2] = cube.faces[face].uv;
			return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)].join();
		});
		if (!rects.length) continue;
		const key = rects.sort().join(' ');
		groups.set(key, [...(groups.get(key) ?? []), cube]);
	}
	return [...groups.values()].filter((group) => group.length > 1);
}
