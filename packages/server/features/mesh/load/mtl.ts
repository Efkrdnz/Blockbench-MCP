import type { Material } from '../source.ts';
import { plain, toByte, toSrgb } from './build.ts';
import { Scanner } from './text.ts';

export interface MtlMaterial {
	material: Material;
	/** Colour to multiply the picture with, in case it is found. */
	tinted: Material['color'];
	picture: string | null;
	glowPicture: string | null;
	/** It has a light colour of its own, not only a picture of one. */
	glows: boolean;
	/** Scale and offset of the uv: u, v, u, v. */
	move: [number, number, number, number] | null;
}

/** How many words follow an option of a map. -o, -s and -t take one to three numbers. */
const OPTIONS: Record<string, number> = { '-blendu': 1, '-blendv': 1, '-boost': 1, '-mm': 2, '-texres': 1, '-clamp': 1, '-bm': 1, '-imfchan': 1, '-type': 1, '-cc': 1, '-colorspace': 1 };
const VECTORS = ['-o', '-s', '-t'];

/** `-s 2 2 1 -clamp on C:\art\my skin.png`: the name is everything after the options and may hold blanks. */
export function readMap(line: string): { path: string; move: MtlMaterial['move'] } {
	let rest = line.trim();
	const move: [number, number, number, number] = [1, 1, 0, 0];
	const take = () => {
		const [word] = rest.split(/\s+/, 1);
		rest = rest.slice(word.length).trimStart();
		return word;
	};
	while (rest.startsWith('-')) {
		const option = /^\S+/.exec(rest)![0].toLowerCase();
		if (VECTORS.includes(option)) {
			take();
			const numbers: number[] = [];
			while (numbers.length < 3 && /^[-+]?[\d.]+(e[-+]?\d+)?\s/i.test(rest)) numbers.push(Number(take()));
			if (option === '-s') [move[0], move[1]] = [numbers[0] ?? 1, numbers[1] ?? 1];
			if (option === '-o') [move[2], move[3]] = [numbers[0] ?? 0, numbers[1] ?? 0];
		} else if (option in OPTIONS) {
			take();
			for (let i = 0; i < OPTIONS[option]; i++) take();
		} else break;
	}
	return { path: rest, move: move.join() === '1,1,0,0' || !move.every(Number.isFinite) ? null : move };
}

export function readMtl(bytes: Uint8Array, into: Map<string, MtlMaterial>) {
	const text = new Scanner(bytes);
	// Blender writes the colours as light, everybody else as they look on the screen.
	const fromBlender = /blender/i.test(new TextDecoder().decode(bytes.subarray(0, 200)));
	const level = fromBlender ? toSrgb : toByte;
	let now: MtlMaterial | null = null, raw = [1, 1, 1];
	const colour = (): [number, number, number] => {
		const r = text.number(), g = text.lineEnds() ? r : text.number(), b = text.lineEnds() ? r : text.number();
		return [r, g, b];
	};
	const close = () => {
		if (!now) return;
		const { color } = now.material;
		// Most programs leave a meaningless grey or black next to a picture. A real tint has a hue.
		const hue = Math.max(...raw) - Math.min(...raw) > 0.02;
		now.tinted = hue ? [...color] : [255, 255, 255, color[3]];
	};
	for (; !text.done; text.nextLine()) {
		const word = text.word().toLowerCase();
		if (text.lineEnds()) continue;
		if (word === 'newmtl') {
			close();
			const from = text.at, name = text.line();
			text.at = from;
			raw = [1, 1, 1];
			now = { material: plain(name), tinted: [255, 255, 255, 255], picture: null, glowPicture: null, glows: false, move: null };
			into.set(name, now);
		}
		if (!now) continue;
		const { material } = now;
		if (word === 'kd' || word === 'ke') {
			if (/[a-z]/i.test(String.fromCharCode(bytes[text.at]))) continue; // "Kd spectral file" and "Kd xyz"
			const value = colour(), seen = value.map(level) as [number, number, number];
			if (word === 'ke') material.glow = Math.max(...seen) > 0 ? seen : null;
			else {
				raw = value;
				material.color = [...seen, material.color[3]];
			}
		} else if (word === 'd' || word === 'tr') {
			if (bytes[text.at] === 45) text.word(); // -halo
			const value = text.number();
			// Several programs write 0 for "not transparent" in either field. Nobody exports what cannot be seen.
			const alpha = toByte(word === 'd' ? value : 1 - value);
			if (alpha) material.color[3] = alpha;
		} else if (word === 'map_kd' || word === 'map_ke' || word === 'map_d') {
			const from = text.at, { path, move } = readMap(text.line());
			text.at = from;
			if (!path) continue;
			if (word === 'map_ke') now.glowPicture = path;
			else if (word === 'map_d') material.cutout = true;
			else [now.picture, now.move] = [path, move];
		}
	}
	close();
	for (const mtl of into.values()) {
		mtl.glows ||= mtl.material.glow !== null && !mtl.glowPicture;
		if (mtl.glowPicture) mtl.material.glow ??= [255, 255, 255];
	}
}
