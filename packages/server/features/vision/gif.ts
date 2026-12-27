import type { Image } from './image.ts';

/**
 * An animated GIF that repeats for ever. One palette for all pictures, no dithering: pixel art has few colours, and noise would flicker.
 * `delays` are hundredths of a second. Every picture after the first holds only what changed.
 */
export function encodeGif(frames: readonly Image[], delays: readonly number[]): Uint8Array {
	const { width, height } = frames[0];
	const { colors, indexOf } = palette(frames);
	const clear = colors.length;
	const bits = Math.max(2, Math.ceil(Math.log2(clear + 1)));
	const out = new Bytes();
	out.text('GIF89a').short(width).short(height).add(0xf0 | (bits - 1), 0, 0);
	for (let i = 0; i < 1 << bits; i++) out.add(...(colors[i] ?? [0, 0, 0]));
	out.add(0x21, 0xff, 11).text('NETSCAPE2.0').add(3, 1).short(0).add(0);
	let before: Uint8Array | undefined;
	frames.forEach(({ data }, f) => {
		const now = new Uint8Array(width * height);
		for (let i = 0; i < now.length; i++) now[i] = indexOf((data[i * 3] << 16) | (data[i * 3 + 1] << 8) | data[i * 3 + 2]);
		const [x, y, w, h] = before ? changed(before, now, width, height) : [0, 0, width, height];
		const part = new Uint8Array(w * h);
		for (let row = 0, o = 0; row < h; row++) {
			for (let i = (y + row) * width + x, end = i + w; i < end; i++, o++) part[o] = before && before[i] === now[i] ? clear : now[i];
		}
		// Leave the picture standing, and let the colour behind the last one be a hole.
		out.add(0x21, 0xf9, 4, 0b101).short(delays[f]).add(clear, 0);
		out.add(0x2c).short(x).short(y).short(w).short(h).add(0, bits);
		const packed = lzw(part, bits);
		for (let i = 0; i < packed.length; i += 255) out.add(Math.min(255, packed.length - i)).put(packed.subarray(i, i + 255));
		out.add(0);
		before = now;
	});
	return out.add(0x3b).done();
}

class Bytes {
	#data = new Uint8Array(1 << 16);
	#size = 0;
	#room(more: number): void {
		if (this.#size + more <= this.#data.length) return;
		const bigger = new Uint8Array(Math.max(this.#data.length * 2, this.#size + more));
		bigger.set(this.#data);
		this.#data = bigger;
	}
	put(bytes: ArrayLike<number>): this {
		this.#room(bytes.length);
		this.#data.set(bytes, this.#size);
		this.#size += bytes.length;
		return this;
	}
	add(...bytes: number[]): this {
		return this.put(bytes);
	}
	short(value: number): this {
		return this.add(value & 255, value >> 8);
	}
	text(value: string): this {
		return this.put(Buffer.from(value, 'latin1'));
	}
	done(): Uint8Array {
		return this.#data.slice(0, this.#size);
	}
}

/** Smallest rectangle that holds every difference, at least one pixel. */
function changed(a: Uint8Array, b: Uint8Array, width: number, height: number): [number, number, number, number] {
	let [x1, y1, x2, y2] = [width, height, -1, -1];
	for (let i = 0; i < a.length; i++) {
		if (a[i] === b[i]) continue;
		const x = i % width, y = (i - x) / width;
		x1 = Math.min(x1, x), x2 = Math.max(x2, x), y1 = Math.min(y1, y), y2 = y;
	}
	return x2 < 0 ? [0, 0, 1, 1] : [x1, y1, x2 - x1 + 1, y2 - y1 + 1];
}

/** Median cut down to 255 colours. With fewer than that in the pictures nothing changes. */
function palette(frames: readonly Image[]): { colors: [number, number, number][]; indexOf: (color: number) => number } {
	const counts = new Map<number, number>();
	for (const { data } of frames) for (let i = 0; i < data.length; i += 3) {
		const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
		counts.set(color, (counts.get(color) ?? 0) + 1);
	}
	const channel = (color: number, k: number) => (color >> (16 - 8 * k)) & 255;
	interface Box { list: number[]; axis: number; weight: number }
	const box = (list: number[]): Box => {
		const spans = [0, 1, 2].map((k) => {
			const values = list.map((color) => channel(color, k));
			return values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b));
		});
		const axis = spans.indexOf(Math.max(...spans));
		// Rare colours may be the eyes: how far a box reaches counts more than how often it is used.
		return { list, axis, weight: spans[axis] * list.reduce((sum, color) => sum + counts.get(color)!, 0) ** 0.25 };
	};
	const boxes = [box([...counts.keys()])];
	while (boxes.length < 255) {
		const widest = boxes.reduce((best, b, i) => (b.weight > boxes[best].weight ? i : best), 0);
		const { list, axis, weight } = boxes[widest];
		if (!weight) break;
		list.sort((a, b) => channel(a, axis) - channel(b, axis));
		const half = list.reduce((sum, color) => sum + counts.get(color)!, 0) / 2;
		let cut = 0;
		for (let sum = 0; cut < list.length - 1 && sum < half; cut++) sum += counts.get(list[cut])!;
		boxes.splice(widest, 1, box(list.slice(0, Math.max(1, cut))), box(list.slice(Math.max(1, cut))));
	}
	const index = new Map<number, number>();
	const colors = boxes.map(({ list }, i): [number, number, number] => {
		const total = list.reduce((sum, color) => sum + counts.get(color)!, 0);
		for (const color of list) index.set(color, i);
		return [0, 1, 2].map((k) => Math.round(list.reduce((sum, color) => sum + channel(color, k) * counts.get(color)!, 0) / total)) as [number, number, number];
	});
	return { colors, indexOf: (color) => index.get(color)! };
}

/** GIF's own LZW: codes grow from `bits` + 1 to 12 bits, then the table starts over. */
function lzw(pixels: Uint8Array, bits: number): Uint8Array {
	const out = new Bytes();
	const clear = 1 << bits;
	let size = bits + 1, next = clear + 2, buffer = 0, filled = 0;
	let table = new Map<number, number>();
	const write = (code: number) => {
		buffer |= code << filled;
		for (filled += size; filled >= 8; filled -= 8, buffer >>>= 8) out.add(buffer & 255);
	};
	write(clear);
	let run = pixels[0];
	for (let i = 1; i < pixels.length; i++) {
		const key = (run << 8) | pixels[i], known = table.get(key);
		if (known !== undefined) {
			run = known;
			continue;
		}
		write(run);
		if (next < 4096) {
			if (next === 1 << size) size++;
			table.set(key, next++);
		} else {
			write(clear);
			[size, next, table] = [bits + 1, clear + 2, new Map()];
		}
		run = pixels[i];
	}
	write(run);
	write(clear + 1);
	if (filled) out.add(buffer & 255);
	return out.done();
}
