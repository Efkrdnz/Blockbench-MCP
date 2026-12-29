import { ToolError } from '@bbmcp/contract';
import { defineFeature, defineMethod, type MethodContext } from '../../core/api.ts';

export interface Loaded {
	name: string;
	width: number;
	height: number;
	/** Pictures the user has laid into Blockbench, newest last. */
	others?: string[];
}
/** Pixels of a picture. Blockbench is a browser, so it reads every format there is; the server gets plain RGBA. */
export default defineFeature({
	id: 'reference',
	methods: {
		'reference.decode': defineMethod<{ data: string; name: string }, Loaded>({
			mode: 'read',
			project: false,
			async run({ data, name }, ctx) {
				const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
				const url = URL.createObjectURL(new Blob([bytes], { type: name.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : '' }));
				try {
					return pixels(await load(url, name), name, ctx);
				} finally {
					URL.revokeObjectURL(url);
				}
			},
		}),
		'reference.pasted': defineMethod<{ name?: string }, Loaded>({
			mode: 'read',
			project: true,
			async run({ name }, ctx) {
				const all: any[] = (window as any).ReferenceImage.active.filter((image: any) => !image.is_video && !image.removed);
				const names = all.map((image) => String(image.name || 'picture'));
				const at = name ? names.findIndex((n) => n.toLowerCase() === name.toLowerCase()) : all.length - 1;
				if (at < 0) throw new ToolError('NOT_FOUND', name ? `There is no reference picture "${name}" in Blockbench.` : 'There is no reference picture in Blockbench.', names.length ? `There are: ${names.join(', ')}.` : 'Ask the user to drag the picture into the Blockbench window and choose "Reference Image", or to give the path of the file.');
				return { ...pixels(await load(all[at].img.src || all[at].source, names[at]), names[at], ctx), others: names.filter((_, i) => i !== at) };
			},
		}),
	},
});

async function load(url: string, name: string): Promise<HTMLImageElement> {
	const image = new Image();
	image.src = url;
	try {
		await image.decode();
	} catch {
		throw new ToolError('BAD_INPUT', `"${name}" cannot be read as a picture.`, 'Use PNG, JPEG, WebP, GIF, BMP or SVG.');
	}
	return image;
}
/** Large photos say nothing more about a model of a few dozen pixels. */
const MOST = 1400;
function pixels(image: HTMLImageElement, name: string, ctx: MethodContext): Loaded {
	const [w, h] = [image.naturalWidth || 512, image.naturalHeight || 512], by = Math.min(1, MOST / Math.max(w, h));
	const canvas = document.createElement('canvas');
	[canvas.width, canvas.height] = [Math.round(w * by), Math.round(h * by)];
	const paint = canvas.getContext('2d', { willReadFrequently: true })!;
	paint.imageSmoothingQuality = 'high';
	paint.drawImage(image, 0, 0, canvas.width, canvas.height);
	const { data, width, height } = paint.getImageData(0, 0, canvas.width, canvas.height);
	ctx.attach({ mime: 'application/x-rgba', data: new Uint8Array(data.buffer), width, height });
	return { name, width, height };
}
