import { deflateSync, inflateSync } from 'node:zlib';

/** 8-bit RGBA PNG. Written here and not by a canvas, because a canvas may change colours of half transparent pixels. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Buffer {
	if (rgba.length !== width * height * 4) throw new Error(`${width}x${height} needs ${width * height * 4} bytes, got ${rgba.length}`);
	const rows = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 6, 0, 0, 0], 8);
	return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Reads what `encodePng` writes, to prove that the file on disk holds the pixels of the model. */
export function decodePng(file: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
	const data = Buffer.from(file);
	if (!data.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG');
	let width = 0, height = 0;
	const parts: Buffer[] = [];
	for (let at = 8; at < data.length; ) {
		const length = data.readUInt32BE(at);
		const type = data.toString('latin1', at + 4, at + 8);
		const body = data.subarray(at + 8, at + 8 + length);
		if (data.readUInt32BE(at + 8 + length) !== crc32(data.subarray(at + 4, at + 8 + length))) throw new Error(`Damaged ${type} chunk`);
		if (type === 'IHDR') {
			[width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
			if (body[8] !== 8 || body[9] !== 6 || body[12] !== 0) throw new Error('Not a plain RGBA PNG');
		}
		if (type === 'IDAT') parts.push(body);
		at += length + 12;
	}
	const rows = inflateSync(Buffer.concat(parts));
	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		const start = y * (width * 4 + 1);
		if (rows[start] !== 0) throw new Error('Filtered PNG rows are not supported');
		rgba.set(rows.subarray(start + 1, start + 1 + width * 4), y * width * 4);
	}
	return { width, height, rgba };
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
	return n >>> 0;
});
export function crc32(data: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of data) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, body: Buffer): Buffer {
	const out = Buffer.alloc(body.length + 12);
	out.writeUInt32BE(body.length, 0);
	out.write(type, 4, 'latin1');
	out.set(body, 8);
	out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8);
	return out;
}
