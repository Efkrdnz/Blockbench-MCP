import type { Vec2 } from '@bbmcp/contract';
import type { Patch } from '../flat/wire.ts';
import type { Creation, Update } from '../modeling/wire.ts';

/** A texture that is made, or gets frames, or is only drawn on. */
export interface Strip {
	uuid: string;
	/** Not there yet. Sizes in texture pixels, height of one frame. */
	create?: { name: string; width: number; height: number };
	/** An effect's own texture that is drawn again from nothing, in this size. */
	renew?: { width: number; height: number };
	/** How many frames it has afterwards. New ones are copies of the last one. */
	frames: number;
	/** Ticks per frame. Left out: as it is. */
	frametime?: number;
	/** Everything in texture pixels. */
	patches: Patch[];
}
export interface Scene {
	label: string;
	/** The state this was worked out from. If the model has moved on, nothing happens and `stale` comes back. */
	basis: { epoch: string; rev: number };
	create: Creation[];
	update: Update[];
	remove: string[];
	/** New UV space, for every texture of the project. */
	size?: Vec2;
	strips: Strip[];
	/** Kept in the project: what the export has to know. */
	notes: Record<string, unknown>;
}
export type Staged = { stale: true } | { stale: false };
