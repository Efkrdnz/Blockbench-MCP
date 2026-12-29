import { ToolError } from '@bbmcp/contract';
import { defineFeature, defineMethod } from '../../core/api.ts';

export interface Decode {
	pictures: { mime: string; /** base64 */ data: string }[];
	/** Longest side of the answer in pixels. */
	most: number;
}
/** One entry per picture. Those without an error come as raw pixels, in the same order. */
export interface Decoded {
	pictures: ({ width: number; height: number } | { error: string })[];
}

export default defineFeature({
	id: 'mesh',
	methods: {
		/** Turns PNG, JPEG, WebP and whatever else the browser knows into pixels. Touches no project. */
		'mesh.decode': defineMethod<Decode, Decoded>({
			mode: 'read',
			project: false,
			async run({ pictures, most }, ctx) {
				if (!Array.isArray(pictures) || !(most >= 1)) throw new ToolError('BAD_INPUT', 'mesh.decode needs pictures and the longest side they may have.');
				const out: Decoded['pictures'] = [];
				for (const [i, { mime, data }] of pictures.entries()) {
					try {
						const { width, height, pixels } = await decode(mime, data, Math.min(4096, Math.floor(most)));
						ctx.attach({ mime: 'application/x-rgba', data: pixels, width, height, label: String(i) });
						out.push({ width, height });
					} catch (error) {
						out.push({ error: error instanceof Error ? error.message : String(error) });
					}
				}
				return { pictures: out };
			},
		}),
	},
});

interface Pixels { width: number; height: number; pixels: Uint8Array }

async function decode(mime: string, data: string, most: number): Promise<Pixels> {
	const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
	const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
	try {
		const { width, height } = bitmap;
		return shrink({ width, height, pixels: readExact(bitmap) ?? readCanvas(bitmap) }, most);
	} finally {
		bitmap.close();
	}
}

/** Through the graphics card: colours under see-through pixels stay as they are in the file. null when that is not possible. */
function readExact(bitmap: ImageBitmap): Uint8Array | null {
	const { width, height } = bitmap;
	const gl = new OffscreenCanvas(1, 1).getContext('webgl');
	if (!gl) return null;
	try {
		if (Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
		const texture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
		gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
		const pixels = new Uint8Array(width * height * 4);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		return gl.getError() === gl.NO_ERROR ? pixels : null;
	} finally {
		// The browser keeps only a few of these alive, and Blockbench needs its own.
		gl.getExtension('WEBGL_lose_context')?.loseContext();
	}
}
function readCanvas(bitmap: ImageBitmap): Uint8Array {
	const { width, height } = bitmap;
	const draw = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
	if (!draw) throw new Error('The picture is too large to be read.');
	draw.drawImage(bitmap, 0, 0);
	return new Uint8Array(draw.getImageData(0, 0, width, height).data.buffer);
}

/** Averages whole blocks of pixels. Solid ones count more, so that colours under holes do not bleed into edges. */
function shrink({ width, height, pixels }: Pixels, most: number): Pixels {
	const scale = Math.max(width, height) / most;
	if (scale <= 1) return { width, height, pixels };
	const w = Math.max(1, Math.round(width / scale)), h = Math.max(1, Math.round(height / scale)), out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const y0 = Math.floor((y * height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
		for (let x = 0; x < w; x++) {
			const x0 = Math.floor((x * width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
			let r = 0, g = 0, b = 0, a = 0, all = 0;
			for (let v = y0; v < y1; v++) {
				for (let u = x0, at = (v * width + x0) * 4; u < x1; u++, at += 4) {
					const weight = pixels[at + 3] + 1 / 256;
					r += pixels[at] * weight;
					g += pixels[at + 1] * weight;
					b += pixels[at + 2] * weight;
					a += pixels[at + 3];
					all += weight;
				}
			}
			const at = (y * w + x) * 4;
			out[at] = Math.round(r / all);
			out[at + 1] = Math.round(g / all);
			out[at + 2] = Math.round(b / all);
			out[at + 3] = Math.round(a / ((y1 - y0) * (x1 - x0)));
		}
	}
	return { width: w, height: h, pixels: out };
}
