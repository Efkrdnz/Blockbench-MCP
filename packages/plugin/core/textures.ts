/** Pixel access without waiting: canvas and texture data are complete when these functions return. */

export interface NewTexture {
	name: string;
	width: number;
	height: number;
	/** RGBA, or empty for a transparent picture. */
	pixels?: Uint8Array | Uint8ClampedArray;
	uuid?: string;
	renderMode?: 'default' | 'emissive' | 'additive';
}

/** Creates and adds a texture. Only inside a transaction. */
export function createTexture(options: NewTexture): BB.Texture {
	const { name, width, height, pixels } = options;
	const texture = new Texture({ name: /\.\w+$/.test(name) ? name : `${name}.png`, render_mode: options.renderMode ?? 'default' }, options.uuid);
	texture.canvas.width = texture.width = width;
	texture.canvas.height = texture.height = height;
	texture.keep_size = true;
	texture.internal = true;
	if (pixels) texture.ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
	publish(texture);
	texture.add(false);
	return texture;
}

/** Writes a rectangle of RGBA pixels. Layers: goes to the active layer. Only inside a transaction that names the texture. */
export function writePixels(texture: BB.Texture, rect: [number, number, number, number], pixels: Uint8Array | Uint8ClampedArray): void {
	const surface = texture.getActiveCanvas();
	const [dx, dy] = texture.layers_enabled ? surface.offset : [0, 0];
	surface.ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), rect[2], rect[3]), rect[0] - dx, rect[1] - dy);
	texture.keep_size = true;
	texture.updateChangesAfterEdit();
}

function publish(texture: BB.Texture): void {
	texture.source = texture.canvas.toDataURL('image/png', 1);
	// Tells the onload handler that the canvas is already right.
	texture.img.update_from_canvas = true;
	texture.img.src = texture.source;
	texture.updateMaterial();
	texture.saved = false;
}

/** Textures an undo step restores, whichever direction it is played in. */
export function texturesOf(step: BB.UndoEntry | undefined): string[] {
	return [...new Set([...Object.keys(step?.before?.textures ?? {}), ...Object.keys(step?.post?.textures ?? {})])];
}

const reloading = new Set<Promise<void>>();

/**
 * Undo restores pictures through an <img>, whose load handler redraws the canvas a moment later. Call this right after
 * the undo, in the same tick, with the textures it touched. `img.complete` is no help: it can be true before the redraw.
 */
export function expectReload(uuids: readonly string[]): void {
	for (const texture of Texture.all) {
		if (!uuids.includes(texture.uuid)) continue;
		const wait = nextLoad(texture.img).finally(() => reloading.delete(wait));
		reloading.add(wait);
	}
}

/** Resolves when every canvas shows what it should. */
export async function settleTextures(): Promise<void> {
	while (reloading.size) await Promise.all(reloading);
	await Promise.all(Texture.all.map(({ img }) => (!img || img.complete ? undefined : nextLoad(img))));
}

function nextLoad(img: HTMLImageElement): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			img.removeEventListener('load', done);
			img.removeEventListener('error', done);
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(done, 1500);
		img.addEventListener('load', done);
		img.addEventListener('error', done);
	});
}
