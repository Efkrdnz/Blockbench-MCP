import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../target/png.ts';

/** A plain zip file. Names with / lie in folders. */
export function zip(files: Record<string, string | Uint8Array>): Buffer {
	const bodies: Buffer[] = [], list: Buffer[] = [];
	let at = 0;
	for (const [name, content] of Object.entries(files)) {
		const data = Buffer.from(content as string), packed = deflateRawSync(data), title = Buffer.from(name), head = Buffer.alloc(26);
		// Version 2.0, names in UTF-8, deflate, 1 January 2026: the same files give the same zip.
		head.writeUInt16LE(20, 0);
		head.writeUInt16LE(0x0800, 2);
		head.writeUInt16LE(8, 4);
		head.writeUInt16LE(0, 6);
		head.writeUInt16LE((46 << 9) | (1 << 5) | 1, 8);
		head.writeUInt32LE(crc32(data) >>> 0, 10);
		head.writeUInt32LE(packed.length, 14);
		head.writeUInt32LE(data.length, 18);
		head.writeUInt16LE(title.length, 22);
		const entry = Buffer.alloc(46);
		entry.write('PK\x01\x02', 'latin1');
		entry.writeUInt16LE(20, 4);
		head.copy(entry, 6);
		entry.writeUInt32LE(at, 42);
		list.push(entry, title);
		const body = [Buffer.from('PK\x03\x04', 'latin1'), head, title, packed];
		bodies.push(...body);
		at += body.reduce((sum, { length }) => sum + length, 0);
	}
	const index = Buffer.concat(list), end = Buffer.alloc(22), count = Object.keys(files).length;
	end.write('PK\x05\x06', 'latin1');
	end.writeUInt16LE(count, 8);
	end.writeUInt16LE(count, 10);
	end.writeUInt32LE(index.length, 12);
	end.writeUInt32LE(at, 16);
	return Buffer.concat([...bodies, index, end]);
}
