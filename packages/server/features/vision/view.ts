import type { Vec3 } from '@bbmcp/contract';
import { frontArrow, project, type Camera } from './camera.ts';
import { hex, Image, luminance, mix, textHeight, textWidth, type Rgb } from './image.ts';
import { rasterise, type Paint, type Raster } from './raster.ts';
import { averageColor, type Bounds, type Face, type Scene } from './scene.ts';

export const SHOWS = ['textured', 'unlit', 'clay', 'silhouette', 'checker'] as const;
export type Show = (typeof SHOWS)[number];

export const CLAY = hex('#d2b896');
export const GHOST = hex('#aab6c8');
export const INK = hex('#20242b');
export const PAPER = hex('#f4f5f7');
export const ALARM = hex('#ff00d0');
const LIGHT = hex('#cfd5dd');
const DARK = hex('#3c424c');

/** Colours that stay apart from each other and from most models. */
export const MARKS: Rgb[] = ['#e6194b', '#0a84ff', '#f58231', '#12a150', '#a020f0', '#00a8b5', '#c2185b', '#8d6e00', '#5b6cff', '#d84a00', '#00796b', '#7a3e9d'].map(hex);
export const mark = (index: number): Rgb => MARKS[index % MARKS.length];

/** Light behind dark models and dark behind light ones, so that the outline is always visible. */
export function backdrop(scene: Scene, show: Show): Rgb {
	if (show === 'silhouette') return PAPER;
	if (show === 'clay') return LIGHT;
	const color = averageColor(scene);
	return color && luminance(color) > 0.55 && show !== 'checker' ? DARK : LIGHT;
}

export function painter(show: Show, scene: Scene, colors?: (face: Face) => Rgb): Paint {
	const plain = (color: Rgb, shade: number, out: Float64Array) => {
		out[0] = color[0] * shade;
		out[1] = color[1] * shade;
		out[2] = color[2] * shade;
		out[3] = 255;
	};
	const ghost = (face: Face) => scene.parts[face.part].kind === 'ghost';
	/** Clay is lit more softly than the game does, so that dark sides stay readable. */
	const soft = (shade: number) => 0.35 + shade * 0.65;
	if (show === 'clay') return (face, _u, _v, out) => plain(ghost(face) ? GHOST : (colors?.(face) ?? CLAY), soft(face.shade), out);
	if (show === 'checker') {
		return (face, u, v, out) => {
			if (ghost(face)) return plain(GHOST, soft(face.shade), out);
			const color = colors?.(face) ?? CLAY;
			plain((Math.floor(u) + Math.floor(v)) % 2 ? color : mix(color, PAPER, 0.55), soft(face.shade), out);
		};
	}
	return (face, u, v, out) => {
		const { bitmap } = face;
		if (ghost(face)) return plain(GHOST, show === 'silhouette' ? 1 : soft(face.shade), out);
		if (!bitmap || (bitmap.blank && show === 'silhouette')) return plain(show === 'silhouette' ? INK : CLAY, show === 'silhouette' ? 1 : soft(face.shade), out);
		const x = Math.max(0, Math.min(bitmap.width - 1, Math.floor(u))), y = Math.max(0, Math.min(bitmap.height - 1, Math.floor(v)));
		const i = (y * bitmap.width + x) * 4;
		const { data } = bitmap;
		if (show === 'silhouette') {
			plain(INK, 1, out);
			// The game leaves out pixels below a tenth of full opacity.
			if (data[i + 3] <= 25) out[3] = 0;
			return;
		}
		let shade = show === 'unlit' ? 1 : face.shade;
		let alpha = data[i + 3];
		if (bitmap.mode === 'emissive' && alpha >= 2.5) {
			// In an emissive picture alpha says how much light the pixel needs: 0 glows, 255 is lit like everything else.
			shade += (1 - shade) * (1 - alpha / 255);
			alpha = 255;
		}
		out[0] = data[i] * shade;
		out[1] = data[i + 1] * shade;
		out[2] = data[i + 2] * shade;
		out[3] = alpha;
	};
}

export interface ViewOptions {
	show: Show;
	width: number;
	height: number;
	background: Rgb;
	/** Floor and block lines. */
	guides?: Bounds;
	/** Colour per face for clay and checker. */
	colors?: (face: Face) => Rgb;
	/** Part index to number of the highlight it belongs to. Everything else fades. */
	highlight?: Map<number, number>;
	/** Fade the whole model, 0..1, for drawing on top. */
	fade?: number;
	/** Parts that cannot be seen because nothing is painted on them: drawn as a dotted outline. */
	invisible?: Set<number>;
	samples?: number;
	clashes?: boolean;
	label?: boolean;
}
export interface View {
	image: Image;
	raster: Raster;
	camera: Camera;
	/** Faces fighting for the same place: pair of part handles to picture pixels. */
	clashes: Map<string, number>;
}

export function drawView(scene: Scene, camera: Camera, options: ViewOptions): View {
	const { show, width, height, background } = options;
	const behind = new Image(width, height, background);
	if (options.guides) drawGuides(behind, camera, options.guides, background);
	const samples = options.samples ?? (camera.straight && Number.isInteger(camera.scale) && !scene.faces.some(({ normal }) => normal.every((v) => Math.abs(v) < 0.999)) ? 1 : width * height > 120_000 ? 2 : 3);
	const clashes = show === 'silhouette' || options.clashes === false ? 'off' : show === 'clay' || show === 'checker' ? 'always' : 'different';
	const raster = rasterise(scene, camera, width, height, { paint: painter(show, scene, options.colors), background: behind, samples, clashes });
	const view: View = { image: reduce(raster, width, height), raster, camera, clashes: new Map() };
	if (show !== 'silhouette') outlineFaces(view, scene, show);
	if (clashes !== 'off') markClashes(view, scene);
	if (options.invisible?.size && show !== 'clay' && show !== 'checker') {
		// The silhouette of an empty texture is the shape itself.
		const solid = new Set(show === 'silhouette' ? scene.faces.filter(({ bitmap }) => bitmap?.blank).map(({ part }) => part) : []);
		drawInvisible(view, scene, new Set([...options.invisible].filter((part) => !solid.has(part))));
	}
	if (options.fade) view.image.rect(0, 0, width, height, background, options.fade);
	if (options.highlight?.size) drawHighlight(view, scene, options.highlight, background, samples);
	if (options.label !== false) drawLabel(view, background);
	return view;
}

/** Dotted outline around parts that have no visible pixel. */
export function drawInvisible({ image, raster, camera }: View, scene: Scene, parts: Set<number>): void {
	const { width, height } = image;
	const only: Scene = { ...scene, faces: scene.faces.filter((face) => parts.has(face.part)) };
	const shape = maskOf(rasterise(only, camera, width, height, { paint: solid, background: image, samples: raster.samples }), width, height, () => true);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) if (shape[y * width + x] && isEdge(shape, width, height, x, y) && dashed(x, y)) image.rect(x, y, 2, 2, ALARM);
	}
}
/** Breaks up lines of any common slope. */
const dashed = (x: number, y: number) => (2 * x + 3 * y) % 13 < 6;
const solid: Paint = (_face, _u, _v, out) => void out.fill(255);

/** Averages the samples of each picture pixel. */
function reduce(raster: Raster, width: number, height: number): Image {
	const image = new Image(width, height);
	const n = raster.samples, count = n * n;
	for (let y = 0, o = 0; y < height; y++) {
		for (let x = 0; x < width; x++, o += 3) {
			let r = 0, g = 0, b = 0;
			for (let sy = 0; sy < n; sy++) {
				let i = ((y * n + sy) * raster.width + x * n) * 3;
				for (let sx = 0; sx < n; sx++, i += 3) {
					r += raster.color[i];
					g += raster.color[i + 1];
					b += raster.color[i + 2];
				}
			}
			image.data[o] = Math.round(r / count);
			image.data[o + 1] = Math.round(g / count);
			image.data[o + 2] = Math.round(b / count);
		}
	}
	return image;
}

/** A thin line wherever one face ends, on surfaces without a picture. Shows how the shape is put together. */
function outlineFaces({ image, raster }: View, scene: Scene, show: Show): void {
	const plain = (id: number) => id >= 0 && (show === 'clay' || show === 'checker' || !scene.faces[id].bitmap);
	if (show !== 'clay' && show !== 'checker' && scene.faces.every((face) => face.bitmap)) return;
	const n = raster.samples;
	for (let y = 0; y < image.height; y++) {
		for (let x = 0; x < image.width; x++) {
			const first = raster.face[y * n * raster.width + x * n];
			let border = false, any = plain(first);
			if (raster.clash[y * n * raster.width + x * n] >= 0) continue;
			for (let sy = 0; sy <= n; sy++) {
				for (let sx = 0; sx <= n; sx++) {
					const px = x * n + sx, py = y * n + sy;
					if (px >= raster.width || py >= raster.height) continue;
					const id = raster.face[py * raster.width + px];
					if (id !== first) border = true;
					any ||= plain(id);
				}
			}
			if (border && any) image.set(x, y, INK, 0.62);
		}
	}
}

/** In the game two faces in one plane flicker. A still picture would hide that, so it is painted in stripes. */
function markClashes(view: View, scene: Scene): void {
	const { image, raster, clashes } = view;
	const n = raster.samples;
	for (let y = 0; y < image.height; y++) {
		for (let x = 0; x < image.width; x++) {
			const i = (y * n + (n >> 1)) * raster.width + x * n + (n >> 1);
			if (raster.clash[i] < 0) continue;
			const pair = [raster.face[i], raster.clash[i]].map((id) => scene.parts[scene.faces[id].part].ref).sort().join(' and ');
			clashes.set(pair, (clashes.get(pair) ?? 0) + 1);
			if ((x + y) % 6 < 3) image.set(x, y, ALARM);
		}
	}
}

type Mask = Uint8Array;
function maskOf(raster: Raster, width: number, height: number, inside: (face: number) => boolean): Mask {
	const n = raster.samples;
	const out = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const id = raster.face[(y * n + (n >> 1)) * raster.width + x * n + (n >> 1)];
			if (id >= 0 && inside(id)) out[y * width + x] = 1;
		}
	}
	return out;
}
const isEdge = (mask: Mask, width: number, height: number, x: number, y: number) =>
	x === 0 || y === 0 || x === width - 1 || y === height - 1 || !mask[y * width + x - 1] || !mask[y * width + x + 1] || !mask[(y - 1) * width + x] || !mask[(y + 1) * width + x];

function drawHighlight(view: View, scene: Scene, highlight: Map<number, number>, background: Rgb, samples: number): void {
	const { image, raster, camera } = view;
	const { width, height } = image;
	const groups = [...new Set(highlight.values())].sort((a, b) => a - b);
	const groupOf = (face: number) => highlight.get(scene.faces[face].part);
	const wanted = maskOf(raster, width, height, (id) => groupOf(id) !== undefined);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (wanted[y * width + x]) continue;
			const c = image.at(x, y);
			const grey = (c[0] + c[1] + c[2]) / 3;
			image.set(x, y, mix([grey, grey, grey], background, 0.6));
		}
	}
	const alone: Scene = { ...scene, faces: scene.faces.filter((face) => highlight.has(face.part)) };
	for (const group of groups) {
		const color = mark(group);
		const visible = maskOf(raster, width, height, (id) => groupOf(id) === group);
		const only: Scene = { ...alone, faces: alone.faces.filter((face) => highlight.get(face.part) === group) };
		const whole = maskOf(rasterise(only, camera, width, height, { paint: solid, background: image, samples }), width, height, () => true);
		let sx = 0, sy = 0, count = 0, hx = 0, hy = 0, hidden = 0;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const i = y * width + x;
				if (visible[i]) {
					sx += x;
					sy += y;
					count++;
				}
				if (!whole[i]) continue;
				hx += x;
				hy += y;
				hidden++;
				if (!isEdge(whole, width, height, x, y)) continue;
				if (visible[i]) image.rect(x - 1, y - 1, 2, 2, color);
				// Dotted where something else is in front.
				else if (dashed(x, y)) image.rect(x, y, 2, 2, color);
			}
		}
		if (!hidden) continue;
		const [cx, cy] = count ? [sx / count, sy / count] : [hx / hidden, hy / hidden];
		const text = String(group + 1);
		image.tag(cx - textWidth(text) / 2 - 2, cy - textHeight() / 2 - 2, text, PAPER, color);
	}
}

/** Floor lines every block (16 px), and for side views the ground and block heights. */
export function drawGuides(image: Image, camera: Camera, bounds: Bounds, background: Rgb): void {
	const dark = luminance(background) < 0.5;
	const color = mix(background, dark ? PAPER : INK, 0.2), strong = mix(background, dark ? PAPER : INK, 0.5);
	const line = (a: Vec3, b: Vec3, c: Rgb) => {
		const [p, q] = [project(camera, a), project(camera, b)];
		if (camera.eye && (p[2] < 1 || q[2] < 1)) return;
		image.line(p[0], p[1], q[0], q[1], c);
	};
	const level = Math.abs(camera.forward[1]) < 1e-9 && !camera.eye;
	if (level) {
		const [, ground] = project(camera, [0, 0, 0]);
		const step = 16 * camera.scale;
		if (step < 12) return void image.line(0, ground, image.width, ground, strong);
		for (let k = Math.ceil((ground - image.height) / step); ground - k * step >= 0; k++) {
			const y = Math.round(ground - k * step);
			image.line(0, y, image.width, y, k ? color : strong);
			if (k > 0 && y > 40) image.text(4, y + 4, String(k * 16), strong, 1);
		}
		return;
	}
	// Blocks of an entity are centred on it, those of a block model start at 0.
	const [x1, x2] = [bounds.min[0], bounds.max[0]], [z1, z2] = [bounds.min[2], bounds.max[2]];
	const offset = x1 >= -0.01 && z1 >= -0.01 ? 0 : 8;
	const from = (v: number) => Math.floor((v + offset + 0.01) / 16) * 16 - offset, to = (v: number) => Math.max(from(v), Math.ceil((v + offset - 0.01) / 16) * 16 - offset);
	const [gx1, gx2, gz1, gz2] = [from(x1), to(x2), from(z1), to(z2)];
	if ((gx2 - gx1) / 16 > 24 || (gz2 - gz1) / 16 > 24) return;
	for (let x = gx1; x <= gx2; x += 16) line([x, 0, gz1], [x, 0, gz2], color);
	for (let z = gz1; z <= gz2; z += 16) line([gx1, 0, z], [gx2, 0, z], color);
}

function drawLabel({ image, camera }: View, background: Rgb): void {
	const color = luminance(background) < 0.5 ? PAPER : INK;
	const name = camera.name.replace(/_/g, ' ');
	const size = textWidth(name) + 12 < image.width ? 2 : 1;
	image.text(6, 6, name, color, size);
	const arrow = frontArrow(camera);
	if (arrow && textWidth(name, size) + textWidth(arrow) + 24 < image.width) image.text(image.width - textWidth(arrow) - 6, 6, arrow, color);
}

/** Puts pictures into rows with thin lines between them. */
export function sheet(rows: Image[][], line: Rgb = hex('#8b929c'), gap = 2): Image {
	const width = Math.max(...rows.map((row) => row.reduce((sum, cell) => sum + cell.width, gap * (row.length - 1))));
	const heights = rows.map((row) => Math.max(...row.map((cell) => cell.height)));
	const out = new Image(width, heights.reduce((a, b) => a + b, gap * (rows.length - 1)), line);
	let y = 0;
	rows.forEach((row, r) => {
		let x = 0;
		for (const cell of row) {
			// Lower cells are filled up with their own paper.
			out.rect(x, y, cell.width, heights[r], cell.at(0, cell.height - 1));
			out.blit(cell, x, y);
			x += cell.width + gap;
		}
		y += heights[r] + gap;
	});
	return out;
}
