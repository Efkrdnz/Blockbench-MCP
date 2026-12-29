import type { Snapshot } from '@bbmcp/contract';
import { toGrid } from './grid.ts';
import { chroma, hexOf, toRgb, type Lab } from './picture.ts';
import type { Reading } from './state.ts';

/** Lightning found in the picture, as the input of bb_effect: colours, the parts it plays on, and its course over them in model pixels. */
export function effects({ note, streaks, frame, cut }: Reading, snapshot: Snapshot): string[] {
	if (!note.at || !streaks.length) return [];
	const kept = note.parts.filter(({ streaks: how }) => how === 'keep').map(({ name }) => name);
	const [left, top, z] = [note.at[0] + frame.w / 2, note.at[1] + frame.h, note.at[2]];
	const bones = new Map(snapshot.bones.map((bone) => [bone.ref, bone.name]));
	/** Name of the traced part at this place of the grid. */
	const partAt = ([x, y]: readonly [number, number]): string | undefined => {
		const [px, py] = [left - x, top - y];
		return snapshot.cubes.flatMap((cube) => {
			const name = cube.parent && bones.get(cube.parent);
			return name && name in note.built && cube.from[0] <= px && cube.to[0] >= px && cube.from[1] <= py && cube.to[1] >= py ? [name] : [];
		})[0];
	};
	const wide = Math.max(3, Math.round(Math.max(frame.w, frame.h) / 8));
	const lines = streaks.map((streak) => {
		const path = streak.paths[0].map((p) => toGrid(frame, p)), around = path.map(partAt).filter((name): name is string => !!name);
		// From where it is rooted, the lower end, with the large bends only.
		const way = path[0][1] < path[path.length - 1][1] ? [...path].reverse() : path;
		const points = way.filter((p, i) => i === 0 || i === way.length - 1);
		for (const p of way.slice(1, -1)) if (points.every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) >= wide)) points.splice(-1, 0, p);
		return { streak, around, points: points.map(([x, y]) => [Math.round(left - x), Math.round(top - y), z]) };
	});
	const on = lines.filter(({ streak, around, points }) => streak.on > 0.5 && around.length && !kept.includes(around[0]) && points.length >= 2 && streak.length / frame.cell >= 5).slice(0, 3);
	const air = lines.filter(({ streak }) => streak.on <= 0.5);
	if (!on.length && !air.length) return [];
	const names = [...new Set(lines.flatMap(({ around }) => around))].filter((name) => !kept.includes(name)), main = names.sort((a, b) => lines.filter(({ around }) => around.includes(b)).length - lines.filter(({ around }) => around.includes(a)).length).slice(0, 2);
	const colors = shine(lines.map(({ streak }) => streak.color), cut.glowColor);
	const reach = air.length ? Math.max(2, Math.min(8, Math.round(Math.max(...air.map(({ streak }) => streak.width / frame.cell)) + 3))) : 2;
	const call = { label: 'lightning', effects: [{ name: 'lightning', kind: 'electric', around: main.length ? main : [Object.keys(note.built)[0]], ...(on.length ? { courses: on.map(({ points, streak }) => ({ points, ...(streak.paths.length > 1 ? { branches: Math.min(3, streak.paths.length - 1) } : {}) })) } : {}), reach, colors }] };
	return [`Lightning of the picture, for bb_effect once the parts stand: ${JSON.stringify(call)}`];
}
/** Dark edge, colour, bright core. The core of a bolt is nearly white and its colour shows best around it. */
function shine(found: Lab[], glow?: Lab): string[] {
	const core = found.reduce((a, b) => (b[0] > a[0] ? b : a)), body = [...found, ...(glow ? [glow] : [])].reduce((a, b) => (chroma(b) > chroma(a) ? b : a));
	const hue = Math.atan2(body[2], body[1]), at = (light: number, strength: number): Lab => [light, Math.cos(hue) * strength, Math.sin(hue) * strength];
	return [at(0.45, 0.2), at(0.68, 0.19), at(Math.max(0.93, core[0]), 0.04)].map((c) => hexOf(toRgb(c)));
}
