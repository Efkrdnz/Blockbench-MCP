import type { Attachment, ClientInfo, Motion, OpenProject, ProjectMeta, Seen, Snapshot } from '@bbmcp/contract';
import type { Entry, Journal, ProjectState } from './journal.ts';
import type { TransactOptions, Transaction } from './transact.ts';

export interface MethodContext {
	/** Who asked. */
	readonly client: ClientInfo;
	/** Tool that asked, e.g. `bb_build`. */
	readonly tool: string;
	/** The project is already the active one when a method with `project: true` runs. */
	readonly project: BB.Project;
	readonly state: ProjectState;
	/** The model right now. Cheap: this is the journal's own copy, do not modify it. */
	snapshot(): Snapshot;
	/** The only way to change the model. See core/transact.ts. */
	transact<T>(options: TransactOptions, edit: () => T): Transaction<T>;
	/** Our own notes in the project (brief, stage, palette, ext...). Not an undo step; locks are the user's and refused here. */
	setMeta(patch: Partial<ProjectMeta>, label: string): void;
	/**
	 * Writes down, in this AI's name, a change made without `transact`. Only for what the undo history cannot hold:
	 * undo itself, saving, project settings such as name or java_block_version.
	 */
	record(label: string): void;
	/** Handle, uuid or unique name to the live Blockbench object. Throw NOT_FOUND or AMBIGUOUS. */
	node(ref: string): BB.Node;
	bone(ref: string): BB.Group;
	cube(ref: string): BB.Cube;
	texture(ref: string): BB.Texture;
	animation(ref: string): BB.Animation;
	/** Handle of a live object. */
	ref(item: { name: string; uuid: string }): string;
	/** Attach binary data to the answer, in order. */
	attach(file: Attachment): void;
	/** Tick-by-tick poses computed by Blockbench. */
	motion(animations: BB.Animation[], step?: number): Motion[];
}

export interface Method<P = any, R = unknown> {
	/** `write` methods wait until the user is not dragging or painting. */
	mode: 'read' | 'write';
	/** true: needs a project, which is made active for the duration of the call. */
	project: boolean;
	run(params: P, ctx: MethodContext): R | Promise<R>;
}

/** Live services for a feature's own user interface and listeners. */
export interface Core {
	readonly journal: Journal;
	readonly connection: ConnectionStatus;
	/** Milliseconds timers that are not throttled while the window is hidden. */
	readonly timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;
	/** While paused every write is answered with USER_BUSY. */
	paused: boolean;
	/** Compares now instead of at the next event. Use it when you know who changed something the undo history does not see. */
	record(actor: 'user' | 'external', label: string): Entry | null;
	/** Locks set by the user. The panel is the only caller. */
	setLocks(uuids: string[]): void;
	/** Tells every connected AI session something. */
	emit(name: string, data?: unknown): void;
	on(event: 'call', listener: (call: ActiveCall) => void): () => void;
	on(event: 'connection', listener: (status: ConnectionStatus) => void): () => void;
	on(event: 'entry', listener: (entry: Entry, state: ProjectState) => void): () => void;
	projects(): OpenProject[];
}
export interface ConnectionStatus {
	state: 'connected' | 'searching' | 'refused';
	message?: string;
	port: number;
}
export interface ActiveCall {
	id: number;
	phase: 'start' | 'end';
	client: ClientInfo;
	tool: string;
	method: string;
	/** uuid of the project it worked on. Known at the end, and only for methods that need one. */
	project?: string;
	ok?: boolean;
	error?: string;
	seen?: Seen;
}

/** Each folder in `packages/plugin/features` default-exports one of these. Method names start with the feature id. */
export interface PluginFeature {
	id: string;
	methods: Record<string, Method>;
	/** Panels, menus and listeners. Return a function that removes all of it. */
	setup?(core: Core): void | (() => void);
}

export function defineMethod<P, R>(method: Method<P, R>): Method<P, R> {
	return method;
}
export function defineFeature(feature: PluginFeature): PluginFeature {
	return feature;
}

export { BBAnimation } from './globals.ts';
export { createTexture, expectReload, settleTextures, texturesOf, writePixels, type NewTexture } from './textures.ts';
export { readDisplay, toSeconds, toTicks, readPixels } from './snapshot.ts';
export type { Attachment, ClientInfo, Entry, Journal, ProjectState, Transaction, TransactOptions };
