import type { Beside, Picture } from '../source.ts';
import type { Builder } from './build.ts';

const starts = (bytes: Uint8Array, text: string, at = 0) => bytes.length >= at + text.length && [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
const BY_NAME: Record<string, string> = { tga: 'image/x-tga', dds: 'image/vnd-ms.dds', exr: 'image/x-exr', hdr: 'image/vnd.radiance', jpg: 'image/jpeg' };

/** By content; the name and what the file claims only count when the content says nothing. */
export function mimeOf(bytes: Uint8Array, name: string, claimed?: string): string {
	if (starts(bytes, '\x89PNG')) return 'image/png';
	if (starts(bytes, '\xff\xd8\xff')) return 'image/jpeg';
	if (starts(bytes, 'RIFF') && starts(bytes, 'WEBP', 8)) return 'image/webp';
	if (starts(bytes, 'GIF8')) return 'image/gif';
	if (starts(bytes, 'BM')) return 'image/bmp';
	if (starts(bytes, '\xabKTX')) return 'image/ktx2';
	if (starts(bytes, 'DDS ')) return 'image/vnd-ms.dds';
	if (starts(bytes, '8BPS')) return 'image/vnd.adobe.photoshop';
	if (starts(bytes, 'II*\0') || starts(bytes, 'MM\0*')) return 'image/tiff';
	const end = /\.(\w+)$/.exec(name)?.[1].toLowerCase();
	return claimed ?? (end ? (BY_NAME[end] ?? `image/${end}`) : 'application/octet-stream');
}

export const baseName = (path: string) => path.split(/[\\/]/).pop()!;

/** Files remember paths of the computer they were made on, so the bare name and the usual folders are tried as well. */
export async function findBeside(beside: Beside, written: string, folders: string[] = []): Promise<Uint8Array | null> {
	const path = written.trim().replaceAll('\\', '/').replace(/^(\.\/)+/, ''), base = baseName(path);
	if (!base || path.includes('\0')) return null;
	const relative = !/^([a-z]:|\/|\w+:\/\/)/i.test(path);
	for (const name of new Set([...(relative ? [path] : []), base, ...['textures', '../textures', ...folders].map((folder) => `${folder}/${base}`)])) {
		const found = await beside(name);
		if (found?.length) return found;
	}
	return null;
}

/** Adds the pictures of a file to a builder, each only once. */
export class Pictures {
	private readonly known = new Map<string, number | null>();
	constructor(private readonly build: Builder, private readonly beside: Beside, private readonly folders: string[] = []) {}

	add(picture: Picture): number {
		return this.build.images.push(picture) - 1;
	}
	async named(written: string): Promise<number | null> {
		const known = this.known.get(written);
		if (known !== undefined) return known;
		const name = baseName(written.trim());
		const bytes = await findBeside(this.beside, written, this.folders);
		if (!bytes) this.build.note(`The picture "${name}" is not beside the file, so its parts have only a plain colour.`);
		const at = bytes ? this.add({ name, bytes, mime: mimeOf(bytes, name) }) : null;
		this.known.set(written, at);
		return at;
	}
}
