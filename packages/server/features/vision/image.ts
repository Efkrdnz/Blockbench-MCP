import { deflateSync } from 'node:zlib';
import { ADVANCE, GLYPH_HEIGHT, glyph } from './font.ts';

export type Rgb = readonly [number, number, number];

export function hex(color: string): Rgb {
	const n = parseInt(color.replace('#', ''), 16);
	return [n >> 16, (n >> 8) & 255, n & 255];
}
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const luminance = (c: Rgb) => (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;

/** An opaque RGB picture with the few drawing operations a contact sheet needs. Everything clips. */
export class Image {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8Array;
	constructor(width: number, height: number, fill: Rgb = [255, 255, 255]) {
		this.width = Math.max(1, Math.round(width));
		this.height = Math.max(1, Math.round(height));
		this.data = new Uint8Array(this.width * this.height * 3);
		this.rect(0, 0, this.width, this.height, fill);
	}

	at(x: number, y: number): Rgb {
		const i = (y * this.width + x) * 3;
		return [this.data[i], this.data[i + 1], this.data[i + 2]];
	}
	set(x: number, y: number, color: Rgb, alpha = 1): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
		const i = (y * this.width + x) * 3;
		const { data } = this;
		if (alpha >= 1) {
			data[i] = color[0];
			data[i + 1] = color[1];
			data[i + 2] = color[2];
			return;
		}
		data[i] += (color[0] - data[i]) * alpha;
		data[i + 1] += (color[1] - data[i + 1]) * alpha;
		data[i + 2] += (color[2] - data[i + 2]) * alpha;
	}
	rect(x: number, y: number, width: number, height: number, color: Rgb, alpha = 1): void {
		const [x1, y1] = [Math.max(0, Math.round(x)), Math.max(0, Math.round(y))];
		const [x2, y2] = [Math.min(this.width, Math.round(x + width)), Math.min(this.height, Math.round(y + height))];
		for (let py = y1; py < y2; py++) for (let px = x1; px < x2; px++) this.set(px, py, color, alpha);
	}
	frame(x: number, y: number, width: number, height: number, color: Rgb, thick = 1, alpha = 1): void {
		this.rect(x, y, width, thick, color, alpha);
		this.rect(x, y + height - thick, width, thick, color, alpha);
		this.rect(x, y + thick, thick, height - 2 * thick, color, alpha);
		this.rect(x + width - thick, y + thick, thick, height - 2 * thick, color, alpha);
	}
	line(x1: number, y1: number, x2: number, y2: number, color: Rgb, options: { thick?: number; alpha?: number; dash?: number } = {}): void {
		const { thick = 1, alpha = 1, dash = 0 } = options;
		const clipped = clipLine(x1, y1, x2, y2, -thick, -thick, this.width + thick, this.height + thick);
		if (!clipped) return;
		const [ax, ay, bx, by] = clipped;
		const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
		const half = Math.floor(thick / 2);
		const steep = Math.abs(by - ay) > Math.abs(bx - ax);
		for (let i = 0; i <= steps; i++) {
			if (dash && Math.floor(i / dash) % 2) continue;
			const x = Math.round(ax + ((bx - ax) * i) / steps), y = Math.round(ay + ((by - ay) * i) / steps);
			for (let k = 0; k < thick; k++) this.set(steep ? x + k - half : x, steep ? y : y + k - half, color, alpha);
		}
	}
	disc(cx: number, cy: number, radius: number, color: Rgb, alpha = 1): void {
		for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
			for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
				if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius + 0.3) this.set(x, y, color, alpha);
			}
		}
	}
	/** Letters are drawn in capitals. Returns the width. */
	text(x: number, y: number, text: string, color: Rgb, scale = 2): number {
		let at = Math.round(x);
		for (const char of text) {
			glyph(char).forEach((row, dy) => {
				for (let dx = 0; dx < 5; dx++) if (row & (16 >> dx)) this.rect(at + dx * scale, Math.round(y) + dy * scale, scale, scale, color);
			});
			at += ADVANCE * scale;
		}
		return at - Math.round(x);
	}
	/** Text on a plate, so that it stays readable on top of a model. */
	tag(x: number, y: number, text: string, color: Rgb, plate: Rgb, scale = 2): void {
		const pad = scale;
		const width = textWidth(text, scale) + 2 * pad, height = GLYPH_HEIGHT * scale + 2 * pad;
		const left = Math.max(0, Math.min(Math.round(x), this.width - width)), top = Math.max(0, Math.min(Math.round(y), this.height - height));
		this.rect(left, top, width, height, plate);
		this.text(left + pad, top + pad, text, color, scale);
	}
	blit(source: Image, x: number, y: number): void {
		for (let sy = 0; sy < source.height; sy++) {
			const ty = y + sy;
			if (ty < 0 || ty >= this.height) continue;
			const from = Math.max(0, -x), to = Math.min(source.width, this.width - x);
			if (to <= from) continue;
			this.data.set(source.data.subarray((sy * source.width + from) * 3, (sy * source.width + to) * 3), (ty * this.width + x + from) * 3);
		}
	}
	/** Hard-edged enlargement by a whole factor. */
	enlarge(factor: number): Image {
		const out = new Image(this.width * factor, this.height * factor);
		for (let y = 0; y < out.height; y++) {
			for (let x = 0; x < out.width; x++) {
				const i = (Math.floor(y / factor) * this.width + Math.floor(x / factor)) * 3;
				const o = (y * out.width + x) * 3;
				out.data[o] = this.data[i];
				out.data[o + 1] = this.data[i + 1];
				out.data[o + 2] = this.data[i + 2];
			}
		}
		return out;
	}
	/** The rectangle must lie inside. */
	crop(x: number, y: number, width: number, height: number): Image {
		const out = new Image(width, height);
		out.blit(this, -x, -y);
		return out;
	}
}

export const textWidth = (text: string, scale = 2) => [...text].length * ADVANCE * scale - scale;
export const textHeight = (scale = 2) => GLYPH_HEIGHT * scale;
/** Shortens from the end. */
export function fitText(text: string, width: number, scale = 2): string {
	const room = Math.floor((width + scale) / (ADVANCE * scale));
	return text.length <= room ? text : `${text.slice(0, Math.max(0, room - 2))}..`;
}

export function clipLine(x1: number, y1: number, x2: number, y2: number, left: number, top: number, right: number, bottom: number): [number, number, number, number] | null {
	let t0 = 0, t1 = 1;
	const dx = x2 - x1, dy = y2 - y1;
	for (const [p, q] of [[-dx, x1 - left], [dx, right - x1], [-dy, y1 - top], [dy, bottom - y1]]) {
		if (!Number.isFinite(p) || !Number.isFinite(q)) return null;
		if (p === 0) {
			if (q < 0) return null;
			continue;
		}
		const r = q / p;
		if (p < 0) t0 = Math.max(t0, r);
		else t1 = Math.min(t1, r);
		if (t0 > t1) return null;
	}
	return [x1 + dx * t0, y1 + dy * t0, x1 + dx * t1, y1 + dy * t1];
}

const CRC = new Int32Array(256).map((_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c;
});
function crc(bytes: Uint8Array): number {
	let c = -1;
	for (const byte of bytes) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
	return ~c >>> 0;
}
function chunk(type: string, body: Uint8Array): Buffer {
	const out = Buffer.alloc(body.length + 12);
	out.writeUInt32BE(body.length, 0);
	out.write(type, 4, 'latin1');
	out.set(body, 8);
	out.writeUInt32BE(crc(out.subarray(4, body.length + 8)), body.length + 8);
	return out;
}

/** The same picture always gives the same bytes. */
export function encodePng(image: Image): Uint8Array {
	const { width, height, data } = image;
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const stride = width * 3;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 7 })), chunk('IEND', new Uint8Array(0))]));
}
