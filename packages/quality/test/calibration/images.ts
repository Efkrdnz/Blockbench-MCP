import { inflateSync } from 'node:zlib';

export interface Picture {
	width: number;
	height: number;
	rgba: Uint8Array;
}

/** Small PNG reader for calibration: 1 to 8 bits (and the high byte of 16), every colour type, no interlacing. */
export function decodePng(file: Uint8Array): Picture {
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
	let width = 0, height = 0, depth = 8, type = 6;
	let palette: Uint8Array = new Uint8Array(), alpha: Uint8Array = new Uint8Array();
	const parts: Uint8Array[] = [];
	for (let at = 8; at < file.length; ) {
		const size = view.getUint32(at);
		const name = String.fromCharCode(...file.subarray(at + 4, at + 8));
		const body = file.subarray(at + 8, at + 8 + size);
		if (name === 'IHDR') {
			width = view.getUint32(at + 8);
			height = view.getUint32(at + 12);
			[depth, type] = [body[8], body[9]];
			if (body[12]) throw new Error('interlaced PNG');
		} else if (name === 'PLTE') palette = body;
		else if (name === 'tRNS') alpha = body;
		else if (name === 'IDAT') parts.push(body);
		at += size + 12;
	}
	const raw = inflateSync(Buffer.concat(parts));
	const channels = [1, 0, 3, 1, 2, 0, 4][type];
	const step = Math.max(1, (channels * depth) >> 3);
	const line = Math.ceil((width * channels * depth) / 8);
	const rows = new Uint8Array(line * height);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (line + 1)];
		for (let x = 0; x < line; x++) {
			const a = x >= step ? rows[y * line + x - step] : 0;
			const b = y ? rows[(y - 1) * line + x] : 0;
			const c = x >= step && y ? rows[(y - 1) * line + x - step] : 0;
			let guess = 0;
			if (filter === 1) guess = a;
			else if (filter === 2) guess = b;
			else if (filter === 3) guess = (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
				guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			rows[y * line + x] = raw[y * (line + 1) + 1 + x] + guess;
		}
	}
	const sample = (x: number, y: number, channel: number): number => {
		const index = x * channels + channel;
		if (depth === 8) return rows[y * line + index];
		if (depth === 16) return rows[y * line + index * 2];
		const bits = index * depth;
		return (rows[y * line + (bits >> 3)] >> (8 - depth - (bits & 7))) & ((1 << depth) - 1);
	};
	const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const o = (y * width + x) * 4;
			if (type === 3) {
				const i = sample(x, y, 0);
				rgba.set([palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2], alpha[i] ?? 255], o);
			} else if (type === 0 || type === 4) {
				const v = sample(x, y, 0) * scale;
				rgba.set([v, v, v, type === 4 ? sample(x, y, 1) : alpha.length && alpha[1] === sample(x, y, 0) ? 0 : 255], o);
			} else rgba.set([sample(x, y, 0), sample(x, y, 1), sample(x, y, 2), type === 6 ? sample(x, y, 3) : 255], o);
			if (!rgba[o + 3]) rgba.fill(0, o, o + 3);
		}
	}
	return { width, height, rgba };
}

/** True colour TGA, plain or run-length encoded. */
export function decodeTga(file: Uint8Array): Picture {
	const kind = file[2], width = file[12] | (file[13] << 8), height = file[14] | (file[15] << 8), bytes = file[16] >> 3, topDown = !!(file[17] & 32);
	if (kind !== 2 && kind !== 10) throw new Error(`TGA type ${kind}`);
	const rgba = new Uint8Array(width * height * 4);
	let at = 18 + file[0], n = 0;
	const put = (from: number) => {
		const x = n % width, y = Math.floor(n / width);
		const o = ((topDown ? y : height - 1 - y) * width + x) * 4;
		const a = bytes === 4 ? file[from + 3] : 255;
		if (a) rgba.set([file[from + 2], file[from + 1], file[from], a], o);
		n++;
	};
	while (n < width * height) {
		if (kind === 2) {
			put(at);
			at += bytes;
			continue;
		}
		const head = file[at++], count = (head & 127) + 1;
		if (head & 128) {
			for (let i = 0; i < count; i++) put(at);
			at += bytes;
		} else for (let i = 0; i < count; i++, at += bytes) put(at);
	}
	return { width, height, rgba };
}
