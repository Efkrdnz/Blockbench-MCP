import type { Vec2 } from '@bbmcp/contract';
import type { Creation, Update } from '../modeling/wire.ts';

/** Pixels to put on a texture, first frame coordinates. Alpha 0 empties. */
export interface Patch {
	x: number;
	y: number;
	w: number;
	h: number;
	/** RGBA as base64. */
	rgba: string;
	/** Pixels in `rgba` per model pixel, 1 when left out. x, y, w and h are model pixels all the same. */
	fine?: number;
	/** Only this frame, from 0. Left out: all of them. */
	frame?: number;
}
export interface Sketch {
	label: string;
	/** The state this was worked out from. If the model has moved on, nothing happens and `stale` comes back. */
	basis: { epoch: string; rev: number };
	/** Parents before children. */
	create: Creation[];
	update: Update[];
	remove: string[];
	/** The texture that is drawn on: an existing one, or a new one. Faces name it by this uuid. */
	texture: { uuid: string; create?: { name: string; width: number; height: number } };
	/** New UV space in model pixels, for every texture of the project. Everything keeps its place. */
	size?: Vec2;
	patches: Patch[];
}
export type Sketched = { stale: true } | { stale: false; texture: string };
