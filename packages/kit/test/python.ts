import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { loadPyodide } from 'pyodide';
import { buildPack } from '../pack.mjs';
import { Pack } from '../read.ts';
import { furnish } from '../room.js';
import * as fast from '../fast.js';

export interface Made {
	ok: boolean;
	said: string;
	files: Record<string, string>;
	pictures?: Uint8Array[];
	ideas?: string[];
	model?: string;
	game?: Record<string, Uint8Array>;
	frames?: Uint8Array;
	size?: [number, number];
	ms?: number;
}
export interface Ask {
	name: string;
	files: Record<string, string>;
	line?: string;
	want?: ('model' | 'game')[];
	full?: boolean;
}
/** The kit as it runs in Blockbench, here in Node. */
export async function openKit(): Promise<(ask: Ask) => Made> {
	const pack = new Pack(buildPack());
	const P = await loadPyodide({ indexURL: `${dirname(createRequire(import.meta.url).resolve('pyodide/package.json'))}/`, stdout: () => {}, stderr: () => {} });
	return furnish(P, { numpy: new Uint8Array(pack.bytes('numpy.zip')), python: pack.json('python.json'), fast });
}
