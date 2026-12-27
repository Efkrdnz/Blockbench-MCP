import type { Ref, Snapshot, Vec2 } from '@bbmcp/contract';
import type { Attachment } from '../../core/api.ts';
import { hex, Image, mix, textHeight, textWidth, type Rgb } from './image.ts';
import type { Bitmap, Face, Scene } from './scene.ts';
import { list } from './look.ts';
import { png, num } from './studio.ts';
import { ALARM, INK, PAPER } from './view.ts';

interface Area {
	face: Face;
	/** Bitmap pixels, whole ones. */
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	cube: Ref;
	/** `3N`: number of the cube in the legend and the side. */
	code: string;
}
const SIDE = { north: 'N', east: 'E', south: 'S', west: 'W', up: 'U', down: 'D' } as const;
const GREY: [Rgb, Rgb] = [hex('#c9cdd3'), hex('#dadde2')];
const ROOM = 800;

/** Whole enlargement, or for big pictures a whole reduction: every second pixel, every third... */
export function zoomFor(pixels: number, room: number, most: number): number {
	return pixels <= room ? Math.min(most, Math.floor(room / pixels)) : 1 / Math.ceil(pixels / room);
}

/** The texture sheet, enlarged, with the outline of every cube face. The thick edge is the top of the face on the model. */
export function drawAtlas(snapshot: Snapshot, scene: Scene, highlight: Map<number, number>, colors: Map<Ref, Rgb>): { images: Attachment[]; text: string[] } {
	const numbers = new Map(snapshot.cubes.map((cube, i) => [cube.ref, i + 1]));
	const sheets = new Map<Bitmap | null, Area[]>();
	scene.faces.forEach((face) => {
		const part = scene.parts[face.part];
		if (part.kind !== 'cube' || !face.side) return;
		const xs = face.uv.map((p) => p[0]), ys = face.uv.map((p) => p[1]);
		const area: Area = {
			face, cube: part.ref, code: `${numbers.get(part.ref)}${SIDE[face.side]}`,
			x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys),
		};
		sheets.set(face.bitmap, [...(sheets.get(face.bitmap) ?? []), area]);
	});

	const images: Attachment[] = [];
	const text: string[] = [];
	const wanted = (area: Area) => !highlight.size || highlight.has(area.face.part);
	const ordered = [...sheets].sort((a, b) => b[1].filter(wanted).length - a[1].filter(wanted).length);
	for (const [bitmap, areas] of ordered.slice(0, 2)) {
		if (!areas.some(wanted)) continue;
		const width = bitmap?.width ?? snapshot.project.uvWidth, height = bitmap?.height ?? snapshot.project.uvHeight;
		const name = bitmap?.ref ?? 'No texture yet';
		const drawn = drawSheet(bitmap, areas, width, height, wanted, highlight.size > 0, colors);
		images.push(png(drawn.image, `UV of ${name}`));
		text.push(`${name}: ${width}x${height}, faces cover ${Math.round((drawn.used / (width * height)) * 100)}%.${drawn.region}`, ...drawn.notes);
	}
	if (ordered.length > 2) text.push(`${ordered.length - 2} more textures are not shown. Use highlight to pick parts.`);
	const legend = [...new Set(ordered.flatMap(([, areas]) => areas.filter(wanted).map((area) => area.cube)))].sort((a, b) => numbers.get(a)! - numbers.get(b)!);
	text.push(`Numbers: ${list(legend.map((ref) => `${numbers.get(ref)} ${ref}`), 40)}. Letters: north (front), east, south, west, up, down. The thick edge is the top of the face on the model.`);
	return { images, text };
}

function drawSheet(bitmap: Bitmap | null, areas: Area[], width: number, height: number, wanted: (area: Area) => boolean, crop: boolean, colors: Map<Ref, Rgb>) {
	// Which faces use which pixel. Faces with exactly the same rectangle share it on purpose.
	const owners = new Map<number, Set<string>>();
	const outside: Area[] = [];
	const rectangles = new Map<string, Area[]>();
	const key = (a: Area) => [a.x1, a.y1, a.x2, a.y2].map(num).join();
	for (const area of areas) {
		rectangles.set(key(area), [...(rectangles.get(key(area)) ?? []), area]);
		if (area.x1 < -0.01 || area.y1 < -0.01 || area.x2 > width + 0.01 || area.y2 > height + 0.01) outside.push(area);
	}
	const each = (area: Area, visit: (at: number, x: number, y: number) => void) => {
		for (let y = Math.max(0, Math.floor(area.y1 + 0.01)); y < Math.min(height, Math.ceil(area.y2 - 0.01)); y++) {
			for (let x = Math.max(0, Math.floor(area.x1 + 0.01)); x < Math.min(width, Math.ceil(area.x2 - 0.01)); x++) visit(y * width + x, x, y);
		}
	};
	for (const [id, [area]] of rectangles) each(area, (at) => owners.set(at, (owners.get(at) ?? new Set()).add(id)));

	let [left, top, right, bottom] = [0, 0, width, height];
	if (crop) {
		const chosen = areas.filter(wanted);
		left = Math.max(0, Math.floor(Math.min(...chosen.map((a) => a.x1))) - 2);
		top = Math.max(0, Math.floor(Math.min(...chosen.map((a) => a.y1))) - 2);
		right = Math.min(width, Math.ceil(Math.max(...chosen.map((a) => a.x2))) + 2);
		bottom = Math.min(height, Math.ceil(Math.max(...chosen.map((a) => a.y2))) + 2);
	}
	const zoom = zoomFor(Math.max(right - left, bottom - top), ROOM, 32);
	const image = new Image((right - left) * zoom, (bottom - top) * zoom);
	for (let py = 0; py < image.height; py++) {
		for (let px = 0; px < image.width; px++) {
			const x = Math.min(right - 1, left + Math.floor(px / zoom)), y = Math.min(bottom - 1, top + Math.floor(py / zoom));
			const i = (y * width + x) * 4;
			const paper = GREY[(x + y) % 2];
			image.set(px, py, bitmap?.data[i + 3] ? mix(paper, [bitmap.data[i], bitmap.data[i + 1], bitmap.data[i + 2]], bitmap.data[i + 3] / 255) : paper);
			if ((owners.get(y * width + x)?.size ?? 0) > 1 && (px + py) % 8 < 3) image.set(px, py, ALARM);
		}
	}
	const at = ([u, v]: Vec2): Vec2 => [(u - left) * zoom, (v - top) * zoom];
	for (const group of rectangles.values()) {
		const area = group.find(wanted);
		if (!area) continue;
		const color = colors.get(area.cube) ?? INK;
		const [x1, y1] = at([area.x1, area.y1]), [x2, y2] = at([area.x2, area.y2]);
		const thick = zoom >= 6 ? 2 : 1;
		if (x2 - x1 < 1 || y2 - y1 < 1) continue;
		image.frame(x1, y1, x2 - x1, y2 - y1, color, thick);
		const [a, b] = [at(area.face.uv[0]), at(area.face.uv[1])];
		const bar = zoom >= 6 ? 5 : 2;
		if (Math.abs(a[1] - b[1]) < 1e-6) image.rect(Math.min(a[0], b[0]), a[1] === y1 || Math.abs(a[1] - y1) < 0.5 ? y1 : y2 - bar, Math.abs(a[0] - b[0]), bar, color);
		else image.rect(Math.abs(a[0] - x1) < 0.5 ? x1 : x2 - bar, Math.min(a[1], b[1]), bar, Math.abs(a[1] - b[1]), color);
		const label = group.length > 1 ? `${area.code}+` : area.code;
		for (const scale of [2, 1]) {
			const [w, h] = [textWidth(label, scale) + 2 * scale, textHeight(scale) + 2 * scale];
			if (w > x2 - x1 - 2 * thick || h > y2 - y1 - bar - thick) continue;
			image.tag((x1 + x2 - w) / 2, (y1 + y2 - h) / 2 + 1, label, PAPER, color, scale);
			break;
		}
	}

	const notes: string[] = [];
	const say = (title: string, items: string[]) => items.length && notes.push(`${title}: ${list([...new Set(items)])}.`);
	const pairs = new Map<string, number>();
	for (const ids of owners.values()) {
		if (ids.size < 2) continue;
		const codes = [...ids].map((id) => rectangles.get(id)![0].code).sort().join(' x ');
		pairs.set(codes, (pairs.get(codes) ?? 0) + 1);
	}
	say('Overlapping (magenta)', [...pairs].map(([codes, count]) => `${codes} ${count} px`));
	say('Outside the texture', outside.map((area) => area.code));
	say('Sharing one area', [...rectangles.values()].filter((group) => new Set(group.map((a) => a.cube)).size > 1).map((group) => group.map((a) => a.code).join(' = ')));
	const densities = areas.filter(wanted).map((area) => {
		const { uv, points } = area.face;
		return { area, size: [1, 3].map((k) => num(Math.round((Math.hypot(uv[k][0] - uv[0][0], uv[k][1] - uv[0][1]) / Math.hypot(...points[k].map((v, i) => v - points[0][i]))) * 50) / 50)).join('x') };
	});
	const votes = new Map<string, number>();
	for (const { size } of densities) votes.set(size, (votes.get(size) ?? 0) + 1);
	const [usual] = [...votes].sort((x, y) => y[1] - x[1])[0] ?? ['1x1'];
	if (usual !== '1x1') notes.push(`Most faces have ${usual} texture pixels per model pixel.`);
	say(`Pixels of another size than the usual ${usual}`, densities.filter(({ size }) => size !== usual).map(({ area, size }) => `${area.code} ${size}`));
	if (bitmap) {
		say('Nothing painted', areas.filter(wanted).filter((area) => {
			let empty = true;
			each(area, (i) => (empty &&= bitmap.data[i * 4 + 3] === 0));
			return empty;
		}).map((area) => area.code));
	}
	return { image, used: owners.size, notes, region: crop ? ` Shown: x ${left} to ${right}, y ${top} to ${bottom}, 1 px = ${num(zoom)} picture px.` : ` 1 px = ${num(zoom)} picture px.` };
}
