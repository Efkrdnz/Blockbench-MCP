import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Snapshot } from '@bbmcp/contract';

/** Git ignores this folder. It holds snapshots of other people's models, which must never be committed. */
export const STORE = join(import.meta.dirname, '../../../../.cache/calibration');

export function save(set: string, name: string, snapshot: Snapshot): void {
	mkdirSync(join(STORE, set), { recursive: true });
	const pixels = Object.fromEntries(Object.entries(snapshot.pixels ?? {}).map(([ref, data]) => [ref, Buffer.from(data).toString('base64')]));
	writeFileSync(join(STORE, set, `${name}.json.gz`), gzipSync(JSON.stringify({ ...snapshot, pixels })));
}
export function load(set: string): { name: string; snapshot: Snapshot }[] {
	const folder = join(STORE, set);
	if (!existsSync(folder)) return [];
	return readdirSync(folder).filter((f) => f.endsWith('.gz')).sort().map((file) => {
		const { pixels, ...rest } = JSON.parse(gunzipSync(readFileSync(join(folder, file))).toString());
		return { name: file.replace('.json.gz', ''), snapshot: { ...rest, pixels: Object.fromEntries(Object.entries<string>(pixels).map(([ref, data]) => [ref, new Uint8Array(Buffer.from(data, 'base64'))])) } };
	});
}
