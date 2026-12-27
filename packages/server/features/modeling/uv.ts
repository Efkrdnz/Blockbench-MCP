import { boxUvFaces, FACES, type Vec4 } from '@bbmcp/contract';
import type { Draft, DraftCube } from './draft.ts';
import { sizeOf } from './space.ts';

type Rect = { texture: string | false | undefined; at: Vec4 };

/** The areas a cube shows, faces without any left out. */
function areas(draft: Draft, cube: DraftCube): Rect[] {
	const { format } = draft.snapshot.project;
	const box = cube.boxUv ? boxUvFaces(sizeOf(cube), cube.uvOffset, cube.mirrorUv, format === 'modded_entity') : null;
	return FACES.flatMap((face) => {
		const { uv, texture } = cube.faces[face];
		const [x1, y1, x2, y2] = box?.[face] ?? uv;
		const at: Vec4 = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
		return texture === null || at[2] - at[0] < 0.01 || at[3] - at[1] < 0.01 ? [] : [{ texture, at }];
	});
}
const meets = (p: Rect[], q: Rect[]) => p.some(({ texture, at: a }) => q.some(({ texture: other, at: b }) => texture === other && a[0] < b[2] - 0.01 && b[0] < a[2] - 0.01 && a[1] < b[3] - 0.01 && b[1] < a[3] - 0.01));
const crossed = (rects: Rect[]) => rects.some((rect, i) => meets([rect], rects.slice(i + 1).filter(({ at }) => at.some((v, k) => Math.abs(v - rect.at[k]) > 0.01))));

/** What a new size does to a painted cube: its area on the texture grows over others, or over the edge. */
export function afterResize(draft: Draft, resized: readonly DraftCube[]): string[] {
	if (!draft.snapshot.textures.length || !resized.length) return [];
	const { project, textures } = draft.snapshot;
	const space = (texture: Rect['texture']) => textures.find(({ uuid }) => uuid === texture) ?? project;
	const over: string[] = [], out: string[] = [], bad = new Set<DraftCube>();
	for (const cube of resized) {
		const mine = areas(draft, cube), old = draft.original(cube.uuid) as DraftCube, was = areas(draft, old);
		const hit = draft.cubes.filter((other) => {
			if (other === cube || (bad.has(other) && resized.includes(other))) return false;
			const before = draft.original(other.uuid) as DraftCube | undefined;
			// Twins that share a picture did so before.
			return !!before && meets(mine, areas(draft, other)) && !meets(was, areas(draft, before));
		});
		const itself = crossed(mine) && !crossed(was);
		if (itself) over.push(`${cube.name} over its own other faces`);
		if (hit.length) over.push(`${cube.name} over ${hit.slice(0, 3).map((other) => other.name).join(', ')}${hit.length > 3 ? ` +${hit.length - 3}` : ''}`);
		const leaves = mine.some(({ at, texture }) => at[0] < 0 || at[1] < 0 || at[2] > space(texture).uvWidth || at[3] > space(texture).uvHeight);
		if (leaves) out.push(cube.name);
		if (hit.length || itself || leaves) bad.add(cube);
	}
	const names = (cubes: Iterable<DraftCube>) => [...cubes].slice(0, 6).map((cube) => cube.name).join(', ');
	if (!bad.size) return [`New sizes, new texture areas: ${names(resized)}. They overlap nothing, but pixels that came along may be unpainted.`];
	return [
		`Texture areas after the new sizes: ${[...(over.length ? [`${over.join('; ')} (paint on one spoils the other)`] : []), ...(out.length ? [`${out.join(', ')} beyond the edge of the texture`] : [])].join('; ')}. Give them a new place: bb_uv pack with parts ${JSON.stringify([...bad].slice(0, 6).map(draft.ref))}.`,
	];
}
