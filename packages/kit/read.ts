import { gunzipSync } from 'node:zlib';

const MAGIC = 'BBKIT1\n';
/** What the plugin needs to run Python. */
export const ENGINE = ['loader.mjs', 'engine.mjs', 'engine.wasm', 'stdlib.zip', 'numpy.zip', 'lock.json', 'worker.js', 'room.js', 'fast.js', 'python.json'] as const;

/** kit.pack, see pack.mjs. */
export class Pack {
	readonly version: string;
	readonly #files: Record<string, { at: number; size: number; gzip: boolean }>;
	readonly #data: Buffer;
	constructor(data: Buffer) {
		if (data.toString('latin1', 0, MAGIC.length) !== MAGIC) throw new Error('kit.pack is damaged');
		const from = MAGIC.length + 4, length = data.readUInt32LE(MAGIC.length), head = JSON.parse(data.toString('utf8', from, from + length));
		this.version = head.version;
		this.#files = head.files;
		this.#data = data.subarray(from + length);
	}
	/** As it lies in the pack. */
	packed(name: string): { data: Buffer; gzip: boolean } {
		const file = this.#files[name];
		if (!file) throw new Error(`kit.pack has no ${name}`);
		return { data: this.#data.subarray(file.at, file.at + file.size), gzip: file.gzip };
	}
	bytes(name: string): Buffer {
		const { data, gzip } = this.packed(name);
		return gzip ? gunzipSync(data) : data;
	}
	text(name: string): string {
		return this.bytes(name).toString('utf8');
	}
	json<T>(name: string): T {
		return JSON.parse(this.text(name));
	}
}
