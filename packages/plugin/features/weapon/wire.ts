import type { ProjectMeta } from '@bbmcp/contract';

/** What the plugin and the server say to each other about weapons made from a file. */
export interface Ask {
	name: string;
	/** sketch.py, weapon.py, attacks.py as they stand. */
	files: Record<string, string>;
	/** A command of packages/kit/python/run.py. */
	line?: string;
	want?: ('model' | 'game')[];
	/** With every picture of its moving paint. Takes long, so only for the user and the game. */
	full?: boolean;
}
export interface Begin {
	/** Of the kit. A room with another one is closed. */
	version: string;
	/** Base64, the way it lies in kit.pack. Only when the last answer was `need`. */
	parts?: Record<string, { data: string; gzip: boolean }>;
	ask: Ask;
	/** Seconds after which it is stopped. */
	patience: number;
}
export interface Begun {
	/** There is no Python with this kit yet: send its parts. */
	need?: true;
	job?: number;
}
/** The binary parts of an answer travel as attachments, in the order of `labels`. */
export interface Done {
	busy?: true;
	problem?: string;
	answer?: {
		ok: boolean;
		said: string;
		files: Record<string, string>;
		ideas?: string[];
		model?: string;
		/** Moving picture: RGB, all frames one after the other. */
		size?: [number, number];
		ms?: number;
	};
	labels?: string[];
}
export interface Place {
	label: string;
	name: string;
	/** The .bbmodel. */
	content: string;
	note: Omit<Note, 'form'>;
	/** The user's changes in Blockbench may go. */
	over?: boolean;
}
/** Lies in the project as `ext.weapon` and so in the .bbmodel: what the model was built from. */
export interface Note {
	v: 1;
	name: string;
	files: Record<string, string>;
	/** Milliseconds, so that the newer of two copies is known. */
	at: number;
	/** The model as it was built. Another one now: somebody has changed it in Blockbench. */
	form: string;
}
export const noteOf = (meta: ProjectMeta): Note | undefined => meta.ext?.weapon as unknown as Note | undefined;
