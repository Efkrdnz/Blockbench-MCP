import type { Cube } from '@bbmcp/contract';
import type { Attachment, ToolContext } from '../../core/api.ts';
import { Image, luminance } from '../vision/image.ts';
import { drawSheet } from '../vision/look.ts';
import { buildScene, scenePoints, type Scene } from '../vision/scene.ts';
import { current, parseViews, png } from '../vision/studio.ts';
import { sheet, type View } from '../vision/view.ts';

const CELL = 520;
const nameOf = (target: string) => target.replace(/\.(north|east|south|west|up|down|sides|around|all)$/i, '');

/** The model in the light of the game, from the two sides that show most. Small parts are shown from close by. */
export async function portrait(ctx: ToolContext, targets: readonly string[]): Promise<{ images: Attachment[]; values?: string }> {
	const { snapshot, meshes } = await current(ctx);
	const scene = buildScene(snapshot, { meshes });
	if (!scene.faces.length) return { images: [] };
	const patterns = targets.map(nameOf).map((name) => new RegExp(`^${name.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i'));
	const painted = new Set(snapshot.cubes.filter((cube: Cube) => patterns.some((pattern) => pattern.test(cube.name) || pattern.test(cube.ref))).map((cube) => cube.ref));
	const near: Scene = { ...scene, faces: scene.faces.filter((face) => painted.has(scene.parts[face.part].ref)) };
	const [whole, part] = [[...scenePoints(scene)], [...scenePoints(near)]];
	const span = (points: typeof whole) => Math.max(...[0, 1, 2].map((axis) => Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]))));
	const close = part.length > 0 && span(part) < span(whole) * 0.6;
	const views = drawSheet(scene, parseViews(['front_left', 'back_right']), { show: 'textured', cell: CELL, columns: 2, whole: true, points: close ? part : whole });
	const model = png(sheet([views.map(({ image }) => image)]), close ? 'the painted parts on the model, from the front left and the back right' : 'the model from the front left and the back right');
	if (close) return { images: [model] };
	const tones = drawSheet(scene, parseViews(['front_left']), { show: 'textured', cell: 260, columns: 1, whole: true, points: whole }).map(threeTones)[0];
	return { images: [model, png(tones.image, 'the same in three tones: do the main shapes still read?')], values: tones.text };
}

/** What a painter sees with half-closed eyes. */
const TONES = [[52, 52, 58], [128, 128, 132], [222, 222, 218]] as const;
function threeTones({ image, raster }: View): { image: Image; text: string } {
	const small = new Image(image.width, image.height, [160, 184, 208]);
	const counts = [0, 0, 0];
	for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
		if (raster.face[(y * raster.width + x) * raster.samples] < 0) continue;
		const light = luminance(image.at(x, y)), tone = light < 0.27 ? 0 : light < 0.5 ? 1 : 2;
		counts[tone]++;
		small.set(x, y, TONES[tone]);
	}
	const total = counts[0] + counts[1] + counts[2] || 1;
	const share = counts.map((count) => Math.round((100 * count) / total));
	const flat = Math.max(...share) > 80;
	return { image: small, text: `Seen from the front left ${share[0]}% is dark, ${share[1]}% middle, ${share[2]}% light.${flat ? ' Nearly all one tone: the parts run into each other. Move the ramp or level of one large part, and keep the strongest contrast for the focal point.' : ''}` };
}
