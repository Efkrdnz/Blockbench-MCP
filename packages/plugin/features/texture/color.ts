import { ToolError, type Palette } from '@bbmcp/contract';

export type Rgba = readonly [number, number, number, number];
export const CLEAR: Rgba = [0, 0, 0, 0];

export function parseHex(text: string): Rgba | null {
	const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(text.trim());
	if (!match) return null;
	const n = parseInt(match[1], 16);
	return [n >> 16, (n >> 8) & 255, n & 255, match[2] ? parseInt(match[2], 16) : 255];
}
export function toHex([r, g, b, a]: Rgba): string {
	const two = (v: number) => v.toString(16).padStart(2, '0');
	return `#${two(r)}${two(g)}${two(b)}${a === 255 ? '' : two(a)}`;
}
export const sameColor = (a: Rgba, b: Rgba) => (a[3] === 0 && b[3] === 0) || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]);

/** One number per colour, for maps. All fully transparent colours are the same. */
export const keyOf = ([r, g, b, a]: Rgba) => (a === 0 ? 0 : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0);

/** Letters stand for palette shades in pixel grids: ramps in order, each from dark to light. */
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** For colours outside the palette when a picture is read back. */
const EXTRAS = '0123456789!$%&*+=?@';
export const KEEP = '.';
export const ERASE = '_';

export interface Shade {
	ramp: string;
	/** 1 is the darkest. */
	step: number;
	color: Rgba;
	letter?: string;
}

/** What the project's palette means for painting: names, letters, and which shade a pixel is. */
export class Colors {
	readonly shades: Shade[] = [];
	readonly #palette: Palette;
	readonly #byKey = new Map<number, Shade>();
	readonly #translucent: boolean;

	constructor(palette: Palette | undefined, options: { translucent?: boolean } = {}) {
		this.#palette = palette ?? { ramps: [], locked: false };
		this.#translucent = !!options.translucent;
		for (const { name, colors } of this.#palette.ramps) {
			colors.forEach((hex, i) => {
				const shade: Shade = { ramp: name, step: i + 1, color: parseHex(hex) ?? CLEAR };
				const letter = LETTERS[this.shades.length];
				if (letter) shade.letter = letter;
				this.shades.push(shade);
				// A colour shared by two ramps belongs to the first.
				if (!this.#byKey.has(keyOf(shade.color))) this.#byKey.set(keyOf(shade.color), shade);
			});
		}
	}

	ramp(name: string): Shade[] {
		const lower = name.toLowerCase();
		const shades = this.shades.filter((shade) => shade.ramp.toLowerCase() === lower);
		if (!shades.length) throw new ToolError('NOT_FOUND', `The palette has no ramp "${name}".`, this.#palette.ramps.length ? `Ramps: ${this.#palette.ramps.map((r) => r.name).join(', ')}.` : 'Set up the palette first with bb_palette.');
		return shades;
	}

	/** `#rrggbb`, `bark.2` (second darkest shade of ramp bark) or `none`. */
	parse(token: string): Rgba {
		if (token === 'none') return CLEAR;
		const hex = parseHex(token);
		if (hex) return this.#allow(hex, token);
		const letter = [...token].length === 1 && this.shades.find((shade) => shade.letter === token);
		if (letter) return letter.color;
		const match = /^(.+)\.(\d+)$/.exec(token);
		if (!match) throw new ToolError('BAD_INPUT', `"${token}" is not a colour.`, 'Use a palette shade such as bark.2 (1 is the darkest), its letter, #rrggbb, or none.');
		const shades = this.ramp(match[1]);
		const shade = shades[Number(match[2]) - 1];
		if (!shade) throw new ToolError('BAD_INPUT', `Ramp ${shades[0].ramp} has shades 1 to ${shades.length}, not ${match[2]}.`);
		return shade.color;
	}

	#allow(color: Rgba, token: string): Rgba {
		if (color[3] !== 0 && color[3] !== 255 && !this.#translucent) throw new ToolError('BAD_INPUT', `${token} is half transparent. Minecraft cutout textures need pixels that are fully there or not there.`, 'Use #rrggbb. Only for glass, ice or slime: pass translucent: true.');
		if (this.#palette.locked && color[3] !== 0 && !this.#byKey.has(keyOf(color))) {
			const near = this.nearest(color);
			throw new ToolError('BAD_INPUT', `${token} is not in the locked palette.`, `${near ? `Closest shade: ${near.ramp}.${near.step} ${toHex(near.color)}. ` : ''}Use palette shades, or add the colour with bb_palette if the design needs it.`);
		}
		return color;
	}

	shadeOf(color: Rgba): Shade | undefined {
		return this.#byKey.get(keyOf(color));
	}
	nearest(color: Rgba): Shade | undefined {
		let best: Shade | undefined, distance = Infinity;
		for (const shade of this.shades) {
			const d = (shade.color[0] - color[0]) ** 2 + (shade.color[1] - color[1]) ** 2 + (shade.color[2] - color[2]) ** 2;
			if (d < distance) [best, distance] = [shade, d];
		}
		return best;
	}
	/**
	 * The same material, some steps lighter or darker. Stops at the ends of the ramp. null when the colour is in no ramp.
	 * `spare`: the lightest shade of a ramp with four or more is left for accents.
	 */
	step(color: Rgba, by: number, spare = false): Rgba | null {
		const shade = this.shadeOf(color);
		if (!shade) return null;
		const shades = this.ramp(shade.ramp);
		const now = shade.step - 1, top = spare && shades.length > 3 ? Math.max(now, shades.length - 2) : shades.length - 1;
		return shades[Math.max(0, Math.min(top, now + by))].color;
	}

	/**
	 * What each character of a grid means. Without a legend the palette letters apply. A key with one character is one
	 * colour (`"o": "#d96a1c"`); a longer key spreads a whole ramp over its characters, dark to light (`"1234": "bark"`).
	 */
	legend(given: Record<string, string> = {}): Map<string, Rgba | null> {
		const out = new Map<string, Rgba | null>([[KEEP, null], [ERASE, CLEAR]]);
		for (const shade of this.shades) if (shade.letter) out.set(shade.letter, shade.color);
		for (const [key, value] of Object.entries(given)) {
			const chars = [...key];
			for (const char of chars) if (char === KEEP || char === ERASE || /\s/.test(char)) throw new ToolError('BAD_INPUT', `"${char}" cannot be used in a legend: "${KEEP}" keeps a pixel and "${ERASE}" clears it.`);
			if (chars.length === 1) out.set(key, this.parse(value));
			else {
				const shades = this.ramp(value);
				if (shades.length !== chars.length) throw new ToolError('BAD_INPUT', `Legend "${key}" has ${chars.length} characters, but ramp ${value} has ${shades.length} shades.`, 'Give one character per shade, dark to light.');
				chars.forEach((char, i) => out.set(char, shades[i].color));
			}
		}
		return out;
	}

	/** Characters for writing pixels down, and the legend that turns them back into the same pixels. */
	writer(): { char(color: Rgba): string; legend(): Record<string, string> } {
		const extra = new Map<number, { char: string; color: Rgba }>();
		const used = new Set<string>();
		return {
			char: (color) => {
				if (color[3] === 0) return ERASE;
				const shade = this.shadeOf(color);
				if (shade?.letter) {
					used.add(shade.ramp);
					return shade.letter;
				}
				const key = keyOf(color);
				let entry = extra.get(key);
				if (!entry) {
					const char = EXTRAS[extra.size];
					if (!char) return '~';
					extra.set(key, (entry = { char, color }));
				}
				return entry.char;
			},
			legend: () => {
				const out: Record<string, string> = {};
				for (const { name } of this.#palette.ramps) if (used.has(name)) out[this.ramp(name).map((s) => s.letter ?? '').join('')] = name;
				for (const { char, color } of extra.values()) out[char] = toHex(color);
				return out;
			},
		};
	}
}
