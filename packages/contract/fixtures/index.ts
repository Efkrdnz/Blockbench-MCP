import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Snapshot } from '../src/index.ts';

export * from './build.ts';

/**
 * Real models, read out of a real Blockbench by `npm run fixtures`. Each exists twice: as a snapshot with pixels and
 * sampled motion for unit tests, and as a .bbmodel for live tests (`rig.open('creature')`).
 */
export const FIXTURES = ['creature', 'block', 'item'] as const;
export type FixtureName = (typeof FIXTURES)[number];

export const fixturePath = (name: FixtureName, extension: 'json' | 'bbmodel') => fileURLToPath(new URL(`./${name}.${extension}`, import.meta.url));

/** A fresh copy every time, so tests may damage it. */
export function fixture(name: FixtureName): Snapshot {
	const { pixels, ...rest } = JSON.parse(readFileSync(fixturePath(name, 'json'), 'utf8')) as Omit<Snapshot, 'pixels'> & { pixels: Record<string, string> };
	return { ...rest, pixels: Object.fromEntries(Object.entries(pixels).map(([ref, data]) => [ref, new Uint8Array(Buffer.from(data, 'base64'))])) };
}

export function serialise(snapshot: Snapshot): string {
	const pixels = Object.fromEntries(Object.entries(snapshot.pixels ?? {}).map(([ref, data]) => [ref, Buffer.from(data).toString('base64')]));
	return `${JSON.stringify({ ...snapshot, epoch: 'fixture', rev: 0, pixels }, null, '\t').replace(/\[\s+([-\d.,\s]+?)\s+\]/g, (_all, list: string) => `[${list.replace(/\s+/g, ' ')}]`)}\n`;
}
