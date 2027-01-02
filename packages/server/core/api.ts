import type { Attachment, Diff, Envelope, Finding, OpenProject, Peer, Ref, Seen, Snap, Snapshot, StageId, Sync } from '@bbmcp/contract';
import { z } from 'zod';
import type { FileAccess } from './files.ts';

export { z };

/** One look at the model, recorded by whichever tool showed it. The stage gates read this. */
export interface Look {
	/** Project uuid. */
	project: string;
	epoch: string;
	rev: number;
	kind: 'sheet' | 'silhouette' | 'compare' | 'filmstrip';
	views: string[];
	at: number;
}

/** Lives as long as the MCP connection, i.e. one AI session. Lost on restart: keep durable things in the project meta. */
export interface Session {
	readonly id: string;
	/** Per project uuid: the newest state this AI has been told about. */
	readonly seen: Map<string, Seen>;
	readonly looks: Look[];
	/** A feature's own memory, keyed by feature id. */
	readonly data: Map<string, unknown>;
}

export interface CallOptions {
	/** Handle or uuid. Default: the project of this tool call. `null`: the method concerns no project. */
	project?: string | null;
	/** Which window, for calls without a project. */
	instance?: string;
	/** ms, default 30000. */
	timeout?: number;
}
export interface CallResult<T> {
	value: T;
	files: Attachment[];
	sync?: Sync;
}

export interface SnapshotOptions {
	/** Fetch RGBA pixels: all textures, or only these. */
	pixels?: true | Ref[];
	/** Sample these animations tick by tick in Blockbench. */
	motion?: true | Ref[];
}

export interface ToolContext {
	readonly tool: string;
	readonly session: Session;
	readonly files: FileAccess;
	readonly peers: readonly Peer[];
	/** The project this call works on. Throws NO_PROJECT or AMBIGUOUS. Only for `scope: 'project'` tools. */
	project(): OpenProject & { instance: string };
	/**
	 * Calls a plugin method. User edits, new revision and this call's own diff are collected from every answer and
	 * end up in the envelope by themselves. One tool call may contain only one changing method call: that is what
	 * makes one tool call one undo step.
	 */
	call<T = unknown>(method: string, params?: unknown, options?: CallOptions): Promise<CallResult<T>>;
	/** The current model. Cached per revision, so call it freely. */
	snapshot(options?: SnapshotOptions): Promise<Snapshot>;
	log(message: string): void;
}

export interface ToolOutput {
	/** Written for the AI: short, concrete, handles included. The diff is added automatically, do not repeat it. */
	text?: string;
	/** The text is a thing to be read to its end and has a sensible length: never cut it. Default: long texts are cut and say so. */
	whole?: boolean;
	/** The text says what this call changed: leave the list of hundreds of cubes out. */
	quiet?: boolean;
	images?: Attachment[];
	snapped?: Snap[];
	next?: string;
}

export type Shape = z.ZodRawShape;
export interface ToolDefinition<S extends Shape = Shape> {
	/** `bb_` plus one word. */
	name: string;
	title: string;
	/** What it does, when to use it, what comes back. Aim for under 900 characters. */
	description: string;
	/** Flat zod shape. Every field gets a `.describe()`. `project` and `rev` are added automatically. */
	input: S;
	/** `project` tools get a `project` argument and work on one model. */
	scope: 'project' | 'global';
	/** `write` tools also get a `rev` argument for optimistic locking. `destructive` additionally warns the client. */
	effect: 'read' | 'write' | 'destructive';
	/** false: the tool checks its work by rules of its own, so the usual review of every change stays out. */
	review?: boolean;
	/** Hide the tool unless this returns true. */
	enabled?: (config: { script: boolean }) => boolean;
	run(input: z.infer<z.ZodObject<S>>, ctx: ToolContext): Promise<ToolOutput>;
}

export interface ToolCall {
	tool: ToolDefinition;
	input: Record<string, unknown>;
}
export interface Review {
	/** New since the last review of this project in this session. */
	findings?: Finding[];
	/** How many more there are. */
	more?: number;
	/** Rule ids that no longer fire. */
	resolved?: string[];
	next?: string;
}

/** Each folder in `packages/server/features` default-exports one of these. Nothing else needs to be registered. */
export interface ServerFeature {
	id: string;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	tools: ToolDefinition<any>[];
	/** Runs before every tool call that works on a project. Throw a ToolError('GATE', ...) to stop it. */
	before?(call: ToolCall, ctx: ToolContext): Promise<void> | void;
	/** Runs after every successful call that changed the model. */
	after?(call: ToolCall, ctx: ToolContext, changed: Diff): Promise<Review | void> | Review | void;
}

export function defineTool<S extends Shape>(tool: ToolDefinition<S>): ToolDefinition<S> {
	return tool;
}
export function defineFeature(feature: ServerFeature): ServerFeature {
	return feature;
}

export type { Attachment, Diff, Envelope, Finding, OpenProject, Peer, Ref, Snap, Snapshot, StageId, FileAccess };
