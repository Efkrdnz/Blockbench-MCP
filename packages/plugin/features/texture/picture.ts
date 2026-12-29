import type { Attachment, Cube } from '@bbmcp/contract';
import { faceSurface, RING, sheetSurface, type Sheet, type Surface } from './surface.ts';
import type { Form } from './form.ts';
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

/** A pixel nobody can see. */
function cross(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
	ctx.strokeStyle = 'rgba(255,0,208,0.75)';
	ctx.beginPath();
	ctx.moveTo(x + 1, y + size - 1);
	ctx.lineTo(x + size - 1, y + 1);
	ctx.stroke();
}

/** Every face of some cubes, upright and enlarged: the sides in walking order, then top and bottom. */
export function netPicture(cubes: readonly Cube[], sheet: Sheet, bitmap: Bitmap, frame: number, form?: Form): Attachment | null {
	const rows = cubes
		.map((cube) => ({ cube, cells: [...RING, 'up', 'down'].map((face) => ({ face, surface: faceSurface(cube, face as never, sheet, frame) })).filter((cell) => cell.surface) }))
		.filter((row) => row.cells.length);
	if (!rows.length) return null;
	// Cubes stand side by side in as many columns as keep the pixels largest.
	const measure = (row: (typeof rows)[number]) => [row.cells.reduce((sum, cell) => sum + cell.surface!.width, 0), Math.max(...row.cells.map((cell) => cell.surface!.height))];
	const layout = (columns: number) => {
		const lines: (typeof rows)[] = [];
		for (let i = 0; i < rows.length; i += columns) lines.push(rows.slice(i, i + columns));
		const widths = Array.from({ length: columns }, (_, c) => Math.max(...lines.map((line) => (line[c] ? measure(line[c])[0] : 0))));
		const heights = lines.map((line) => Math.max(...line.map((row) => measure(row)[1])));
		const [width, height] = [widths, heights].map((list) => list.reduce((sum, v) => sum + v, 0));
		const scale = Math.max(2, Math.min(14, Math.floor((1100 - columns * GAP * 7) / width), Math.floor((900 - lines.length * (TEXT * 2 + GAP)) / height)));
		return { lines, widths, heights, width, height, scale };
	};
	const { lines, widths, heights, width, height, scale } = [1, 2, 3, 4].filter((n) => n <= rows.length).map(layout).reduce((best, next) => (next.scale > best.scale ? next : best));
	const [canvas, ctx] = newCanvas(width * scale + widths.length * GAP * 7, height * scale + lines.length * (TEXT * 2 + GAP) + GAP);
	let top = GAP;
	lines.forEach((line, l) => {
		let start = GAP;
		line.forEach(({ cube, cells }, c) => {
			ctx.fillStyle = '#ffffff';
			ctx.fillText(cube.name, start, top);
			let left = start;
			for (const { face, surface } of cells) {
				ctx.fillStyle = '#d5dadd';
				ctx.fillText(surface!.width * scale > 30 ? face : face[0], left, top + TEXT);
				paintSurface(ctx, surface!, bitmap, left, top + TEXT * 2, scale);
				if (form && scale > 3) {
					const covered = form.covers(form.plot(cube, face as never, surface!.width, surface!.height));
					for (let y = 0; y < surface!.height; y++) for (let x = 0; x < surface!.width; x++) if (covered(x, y)) cross(ctx, left + x * scale, top + TEXT * 2 + y * scale, scale);
				}
				left += surface!.width * scale + GAP;
			}
			start += widths[c] * scale + GAP * 7;
		});
		top += TEXT * 2 + heights[l] * scale + GAP;
	});
	return toPng(canvas, `Faces upright from outside, ${scale}x: east, north, west, south, then up (north edge on top) and down (south edge on top), both with west on the left. The front is north: on east it is the right edge, on west the left. Up runs against north: its first column meets the last one of north. A magenta stroke marks pixels that other parts cover`);
}

/** One surface, enlarged, or repeated to show how a block tiles. */
export function surfacePicture(surface: Surface, bitmap: Bitmap, tile = 1): Attachment {
	const scale = Math.max(1, Math.min(tile > 1 ? 10 : 16, Math.floor((surface.spots ? 900 : 640) / (Math.max(surface.width, surface.height) * tile))));
	// Numbers along a whole side, to find the place for a stroke.
	const rim = surface.spots ? 20 : 0;
	const [canvas, ctx] = newCanvas(rim + surface.width * tile * scale, rim + surface.height * tile * scale);
	if (rim) {
		ctx.fillStyle = '#ffffff';
		for (let x = 0; x < surface.width; x += 5) ctx.fillText(String(x), rim + x * scale, 4);
		for (let y = 0; y < surface.height; y += 5) ctx.fillText(String(y), 2, rim + y * scale);
	}
	for (let ty = 0; ty < tile; ty++) for (let tx = 0; tx < tile; tx++) paintSurface(ctx, surface, bitmap, rim + tx * surface.width * scale, rim + ty * surface.height * scale, scale);
	const size = surface.spots ? ` ${surface.width}x${surface.height} px` : '';
	const [outer, front] = surface.zones ?? [0, 0], zones = outer ? `. Rows 0 to ${outer - 1}: outer or upper rim, ${outer} to ${outer + front - 1}: front, and mirrored on the back, from ${outer + front}: inner or lower rim${surface.loop ? '. The right end meets the left one' : ''}` : surface.origin ? `. ${surface.origin}` : '';
	return toPng(canvas, `${surface.label}${size}, enlarged ${scale}x${zones}${tile > 1 ? `, repeated ${tile}x${tile}` : ''}`);
}
export const sheetPicture = (label: string, sheet: Sheet, bitmap: Bitmap, frame: number) => surfacePicture(sheetSurface(label, sheet, frame), bitmap);

/** The ramps of the palette as swatches, dark to light, on the same grey as everything else. */
export function palettePicture(ramps: readonly { name: string; colors: string[] }[]): Attachment {
	const [w, h] = [34, 39];
	const [canvas, ctx] = newCanvas(90 + Math.max(...ramps.map((ramp) => ramp.colors.length)) * w + GAP, ramps.length * (h + 4) + GAP);
	ramps.forEach(({ name, colors }, row) => {
		const y = GAP / 2 + row * (h + 4);
		ctx.fillStyle = '#ffffff';
		ctx.fillText(name.slice(0, 14), GAP, y + 7);
		colors.forEach((color, i) => {
			// Top of the model, front and back, left and right.
			[1, 0.8, 0.6].forEach((light, k) => {
				ctx.fillStyle = `rgb(${[1, 3, 5].map((at) => Math.round(parseInt(color.slice(at, at + 2), 16) * light)).join()})`;
				ctx.fillRect(90 + i * w, y + (k * h) / 3, w, h / 3);
			});
		});
	});
	return toPng(canvas, 'Palette, dark to light. Each shade as the game shows it on top, on front and back (80%), and on the left and right side (60%)');
}
