import type { Cube } from '@bbmcp/contract';
import type { Attachment, ToolContext } from '../../core/api.ts';
import { drawSheet } from '../vision/look.ts';
import { buildScene, scenePoints, type Scene } from '../vision/scene.ts';
import { current, parseViews, png } from '../vision/studio.ts';
import { sheet } from '../vision/view.ts';

const CELL = 520;
const nameOf = (target: string) => target.replace(/\.(north|east|south|west|up|down|sides|around|all)$/i, '');

/** The model in the light of the game, from the two sides that show most. Small parts are shown from close by. */
export async function portrait(ctx: ToolContext, targets: readonly string[]): Promise<Attachment[]> {
	const { snapshot, meshes } = await current(ctx);
	const scene = buildScene(snapshot, { meshes });
	if (!scene.faces.length) return [];
	const patterns = targets.map(nameOf).map((name) => new RegExp(`^${name.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i'));
	const painted = new Set(snapshot.cubes.filter((cube: Cube) => patterns.some((pattern) => pattern.test(cube.name) || pattern.test(cube.ref))).map((cube) => cube.ref));
	const near: Scene = { ...scene, faces: scene.faces.filter((face) => painted.has(scene.parts[face.part].ref)) };
	const [whole, part] = [[...scenePoints(scene)], [...scenePoints(near)]];
	const span = (points: typeof whole) => Math.max(...[0, 1, 2].map((axis) => Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]))));
	const close = part.length > 0 && span(part) < span(whole) * 0.6;
	const views = drawSheet(scene, parseViews(['front_left', 'back_right']), { show: 'textured', cell: CELL, columns: 2, whole: true, points: close ? part : whole });
	return [png(sheet([views.map(({ image }) => image)]), close ? 'the painted parts on the model, from the front left and the back right' : 'the model from the front left and the back right')];
}
