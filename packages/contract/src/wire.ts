import type { Diff } from './diff.ts';
import type { ErrorBody } from './errors.ts';
import type { Ref } from './handles.ts';

/**
 * One JSON message per WebSocket text frame. A message with binary attachments travels as one binary frame:
 * 4 bytes little-endian header length, the JSON header (with a `bin` list of sizes), then the raw bytes back to back.
 */
export interface Attachment {
	/** `image/png`, or `application/x-rgba` for raw pixels. */
	mime: string;
	data: Uint8Array;
	/** What it shows; goes next to the picture in the tool result. */
	label?: string;
	width?: number;
	height?: number;
}

export interface OpenProject {
	ref: Ref;
	uuid: string;
	name: string;
	format: string;
	/** The tab the user is looking at. */
	active: boolean;
	epoch: string;
	rev: number;
	savePath?: string;
	target?: string;
}

/** A connected Blockbench window. */
export interface Peer {
	instance: string;
	blockbench: string;
	plugin: string;
	projects: OpenProject[];
	methods: string[];
}

/** What a client last saw. The plugin answers with everything after it. */
export interface Seen {
	epoch: string;
	rev: number;
}

/** Attached to every answer that concerns a project. */
export interface Sync {
	project: Ref;
	epoch: string;
	rev: number;
	/** What this call changed. */
	mine?: Diff;
	/** What the user changed since `seen`, own undo included. */
	user?: Diff;
	/** Changes with no known author since `seen`: a texture file reloaded, project settings, another plugin. */
	external?: Diff;
	/** What other AI sessions changed since `seen`. */
	peers?: Diff;
	/** The journal no longer reaches back to `seen`: read the model again. */
	reset?: boolean;
}

export type Message =
	| { t: 'hello'; role: 'plugin'; contract: string; token: string; peer: Peer }
	| { t: 'hello'; role: 'client'; contract: string; token: string; client: ClientInfo }
	| { t: 'welcome'; contract: string; hub: string }
	/** Refused for good. The other side shows the reason and stops hammering. */
	| { t: 'reject'; reason: 'token' | 'version' | 'protocol'; message: string }
	| Request
	| Response
	/** Plugin to hub, then hub to every client. */
	| { t: 'projects'; instance?: string; projects: OpenProject[] }
	/** Hub to clients: everything that is connected. `refused` explains plugins that were turned away. */
	| { t: 'peers'; peers: Peer[]; refused?: string }
	/** Free-form notice from a plugin feature to the clients, e.g. `context.changed`. Clients may ignore it. */
	| { t: 'event'; name: string; instance?: string; data?: unknown };

export interface ClientInfo {
	id: string;
	/** e.g. `claude-code 2.1.358`. Shown to the user in Blockbench. */
	name: string;
}

export interface Request {
	t: 'req';
	id: number;
	/** Which window. Filled in by the client, used by the hub, ignored by the plugin. */
	instance?: string;
	method: string;
	params: unknown;
	/** Handle or uuid. Missing: the method does not need one. */
	project?: string;
	seen?: Seen;
	/** Label of the tool that asked, for undo entries and the panel. */
	tool?: string;
	/** Stamped by the hub, never trusted from the client. */
	client?: ClientInfo;
}

export type Response =
	| { t: 'res'; id: number; ok: true; result: unknown; sync?: Sync; files?: Attachment[] }
	| { t: 'res'; id: number; ok: false; error: ErrorBody; sync?: Sync };

const text = new TextEncoder();
const untext = new TextDecoder();

export function encode(message: Message): string | Uint8Array {
	const files = message.t === 'res' && message.ok ? message.files : undefined;
	if (!files?.length) return JSON.stringify(message);
	const bin = files.map(({ data, ...rest }) => ({ ...rest, bytes: data.byteLength }));
	const header = text.encode(JSON.stringify({ ...message, files: undefined, bin }));
	const out = new Uint8Array(4 + header.length + files.reduce((sum, file) => sum + file.data.byteLength, 0));
	new DataView(out.buffer).setUint32(0, header.length, true);
	out.set(header, 4);
	let at = 4 + header.length;
	for (const file of files) {
		out.set(file.data, at);
		at += file.data.byteLength;
	}
	return out;
}

/** Throws on anything malformed; the caller closes the connection. */
export function decode(frame: string | Uint8Array | ArrayBuffer): Message {
	if (typeof frame === 'string') return check(JSON.parse(frame));
	const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
	const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
	if (4 + length > bytes.byteLength) throw new Error('Truncated frame');
	const { bin, ...message } = JSON.parse(untext.decode(bytes.subarray(4, 4 + length)));
	const files: Attachment[] = [];
	let at = 4 + length;
	for (const { bytes: size, ...rest } of bin as ({ bytes: number } & Omit<Attachment, 'data'>)[]) {
		if (!(size >= 0) || at + size > bytes.byteLength) throw new Error('Truncated attachment');
		files.push({ ...rest, data: bytes.slice(at, at + size) });
		at += size;
	}
	return check({ ...message, files });
}

function check(message: unknown): Message {
	if (!message || typeof message !== 'object' || typeof (message as Message).t !== 'string') throw new Error('Not a message');
	return message as Message;
}
