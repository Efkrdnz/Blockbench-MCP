import type { Attachment, Snapshot, ToolContext } from '../../core/api.ts';
import { drawSheet } from '../vision/look.ts';
import { encodePng, hex, Image, mix, textWidth } from '../vision/image.ts';
import { buildScene, scenePoints } from '../vision/scene.ts';
import { current, parseViews } from '../vision/studio.ts';
import { sheet } from '../vision/view.ts';
import { filled, trim, type Picture } from './drawing.ts';

const LIGHT = hex('#8d949c'), DARK = hex('#7f868e'), PAPER = hex('#59616b'), INK = hex('#f2f2ee');

/** The drawings enlarged, upright, on a checkered ground: what is empty must be as easy to see as what is painted. */
export function drawingSheet(drawings: { name: string; picture: Picture }[]): Image {
	const shown = drawings.slice(0, 12).map(({ name, picture }) => ({ name, picture: trim(picture).picture }));
	const zoom = Math.max(4, Math.min(16, Math.floor(240 / Math.max(...shown.map(({ picture }) => Math.max(picture.w, picture.h))))));
	const cells = shown.map(({ name, picture }) => {
		const out = new Image(Math.max(picture.w * zoom, textWidth(name, 1)) + 16, picture.h * zoom + 26, PAPER);
		out.text(8, 7, name, INK, 1);
		for (let y = 0; y < picture.h; y++) for (let x = 0; x < picture.w; x++) {
			const i = (y * picture.w + x) * 4, ground = (x + y) % 2 ? LIGHT : DARK;
			const color = [picture.data[i], picture.data[i + 1], picture.data[i + 2]] as const;
			out.rect(8 + x * zoom, 18 + y * zoom, zoom, zoom, filled(picture, x, y) ? mix(ground, color, picture.data[i + 3] / 255) : ground);
		}
		return out;
	});
	const rows: Image[][] = [];
	let width = Infinity;
	for (const cell of cells) {
		if (width + cell.width > 1000) {
			rows.push([]);
			width = 0;
		}
		rows[rows.length - 1].push(cell);
		width += cell.width;
	}
	return sheet(rows);
}

/** The new parts in the model from three sides. The last one is the test of every plane: from its edge there is nothing to see. */
export async function inPlace(ctx: ToolContext, uuids: readonly string[], yaw: number | null): Promise<{ image: Attachment; snapshot: Snapshot }> {
	const { snapshot, meshes } = await current(ctx);
	const scene = buildScene(snapshot, { meshes });
	const own = new Set([...snapshot.cubes, ...snapshot.bones].filter((node) => uuids.includes(node.uuid)).map((node) => node.ref));
	const mine = { ...scene, faces: scene.faces.filter(({ part }) => own.has(scene.parts[part].ref)) };
	const views = yaw === null ? ['0/89', '35/35', '0/8'] : [`${yaw}/8`, `${(yaw + 50) % 360}/25`, `${(yaw + 90) % 360}/8`];
	const drawn = drawSheet(scene, parseViews(views), { show: 'textured', cell: 380, columns: 3, whole: true, points: [...scenePoints(mine.faces.length ? mine : scene)] });
	const image = sheet([drawn.map((view) => view.image)]);
	return { snapshot, image: { mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label: 'in the model: from its face, from a corner, from its edge' } };
}
export const asPicture = (image: Image, label: string): Attachment => ({ mime: 'image/png', data: encodePng(image), width: image.width, height: image.height, label });
