import type { Attachment, Cube } from '@bbmcp/contract';
import { faceSurface, RING, sheetSurface, type Sheet, type Surface } from './surface.ts';
import { readPixel, type Bitmap } from './ops.ts';

const BACK = '#5d6469';
const CHECK = ['#7b8387', '#6c7478'];
const GAP = 6;
const TEXT = 13;

function paintSurface(ctx: CanvasRenderingContext2D, surface: Surface, bitmap: Bitmap, left: number, top: number, scale: number): void {
	for (let y = 0; y < surface.height; y++) {
		for (let x = 0; x < surface.width; x++) {
			const [r, g, b, a] = readPixel(bitmap, surface.at(x, y));
			if (a < 255) {
				ctx.fillStyle = CHECK[(x + y) % 2];
				ctx.fillRect(left + x * scale, top + y * scale, scale, scale);
			}
			if (!a) continue;
			ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
			ctx.fillRect(left + x * scale, top + y * scale, scale, scale);
		}
	}
}
function toPng(canvas: HTMLCanvasElement, label: string): Attachment {
	const url = canvas.toDataURL('image/png');
	return { mime: 'image/png', data: Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0)), width: canvas.width, height: canvas.height, label };
}
function newCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.ceil(width));
	canvas.height = Math.max(1, Math.ceil(height));
	const ctx = canvas.getContext('2d')!;
	ctx.fillStyle = BACK;
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.font = '11px sans-serif';
	ctx.textBaseline = 'top';
	return [canvas, ctx];
}

/** Every face of some cubes, upright and enlarged: the sides in walking order, then top and bottom. */
export function netPicture(cubes: readonly Cube[], sheet: Sheet, bitmap: Bitmap, frame: number): Attachment | null {
	const rows = cubes
		.map((cube) => ({ cube, cells: [...RING, 'up', 'down'].map((face) => ({ face, surface: faceSurface(cube, face as never, sheet, frame) })).filter((cell) => cell.surface) }))
		.filter((row) => row.cells.length);
	if (!rows.length) return null;
	const width = Math.max(...rows.map((row) => row.cells.reduce((sum, cell) => sum + cell.surface!.width, 0)));
	const height = rows.reduce((sum, row) => sum + Math.max(...row.cells.map((cell) => cell.surface!.height)), 0);
	const scale = Math.max(2, Math.min(14, Math.floor(700 / width), Math.floor(700 / height)));
	const [canvas, ctx] = newCanvas(width * scale + GAP * 7, height * scale + rows.length * (TEXT * 2 + GAP) + GAP);
	let top = GAP;
	for (const { cube, cells } of rows) {
		ctx.fillStyle = '#ffffff';
		ctx.fillText(cube.name, GAP, top);
		top += TEXT;
		let left = GAP;
		for (const { face, surface } of cells) {
			ctx.fillStyle = '#d5dadd';
			ctx.fillText(surface!.width * scale > 30 ? face : face[0], left, top);
			paintSurface(ctx, surface!, bitmap, left, top + TEXT, scale);
			left += surface!.width * scale + GAP;
		}
		top += TEXT + Math.max(...cells.map((cell) => cell.surface!.height)) * scale + GAP;
	}
	return toPng(canvas, `Faces upright from outside, ${scale}x: east, north, west, south, then up (north edge on top) and down (south edge on top)`);
}

/** One surface, enlarged, or repeated to show how a block tiles. */
export function surfacePicture(surface: Surface, bitmap: Bitmap, tile = 1): Attachment {
	const scale = Math.max(1, Math.min(tile > 1 ? 10 : 16, Math.floor(640 / (Math.max(surface.width, surface.height) * tile))));
	const [canvas, ctx] = newCanvas(surface.width * tile * scale, surface.height * tile * scale);
	for (let ty = 0; ty < tile; ty++) for (let tx = 0; tx < tile; tx++) paintSurface(ctx, surface, bitmap, tx * surface.width * scale, ty * surface.height * scale, scale);
	return toPng(canvas, `${surface.label}, ${scale}x${tile > 1 ? `, repeated ${tile}x${tile}` : ''}`);
}
export const sheetPicture = (label: string, sheet: Sheet, bitmap: Bitmap, frame: number) => surfacePicture(sheetSurface(label, sheet, frame), bitmap);

/** The ramps of the palette as swatches, dark to light, on the same grey as everything else. */
export function palettePicture(ramps: readonly { name: string; colors: string[] }[]): Attachment {
	const [w, h] = [34, 26];
	const [canvas, ctx] = newCanvas(90 + Math.max(...ramps.map((ramp) => ramp.colors.length)) * w + GAP, ramps.length * (h + 4) + GAP);
	ramps.forEach(({ name, colors }, row) => {
		const y = GAP / 2 + row * (h + 4);
		ctx.fillStyle = '#ffffff';
		ctx.fillText(name.slice(0, 14), GAP, y + 7);
		colors.forEach((color, i) => {
			ctx.fillStyle = color;
			ctx.fillRect(90 + i * w, y, w, h);
		});
	});
	return toPng(canvas, 'Palette, dark to light');
}
