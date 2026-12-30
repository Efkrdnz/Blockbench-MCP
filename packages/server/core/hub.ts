import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { CONTRACT_VERSION, decode, encode, sameMajor, type ClientInfo, type Message, type Peer, type Response } from '@bbmcp/contract';
import { helloSchema } from '@bbmcp/contract/schemas';
import { WebSocketServer, type WebSocket } from 'ws';

/** A snapshot carries every texture unpacked. An animated sheet of 1024x8960 with its glow mask is 74 MB. */
export const MAX_FRAME = 256 * 1024 * 1024;
const HELLO_TIMEOUT = 5000;

interface PluginConnection {
	socket: WebSocket;
	peer: Peer;
}
interface Waiting {
	client: WebSocket;
	id: number;
	instance: string;
}

/**
 * Meeting point on 127.0.0.1. Blockbench windows and MCP servers dial in; requests go from a server to the window it
 * names, answers go back. The hub keeps no model state, so whichever server process starts first can host it.
 */
export class Hub {
	readonly #http: Server;
	readonly #ws: WebSocketServer;
	readonly #token: string;
	readonly #limit: number;
	readonly #plugins = new Map<string, PluginConnection>();
	readonly #clients = new Map<WebSocket, ClientInfo>();
	readonly #waiting = new Map<number, Waiting>();
	/** Closed because one message was larger than the limit. */
	readonly #flooded = new WeakSet<WebSocket>();
	#next = 1;
	#refused: string | undefined;

	private constructor(token: string, limit: number) {
		this.#token = token;
		this.#limit = limit;
		this.#http = createServer((_request, response) => {
			response.writeHead(426, { 'content-type': 'text/plain' }).end('Blockbench MCP hub. WebSocket only.\n');
		});
		this.#ws = new WebSocketServer({ noServer: true, maxPayload: limit });
		this.#http.on('upgrade', (request, socket, head) => {
			if (!allowed(request)) {
				socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
				return;
			}
			this.#ws.handleUpgrade(request, socket, head, (ws) => this.#accept(ws));
		});
	}

	/** Rejects with EADDRINUSE when another process already hosts the hub. */
	static listen(port: number, token: string, limit = MAX_FRAME): Promise<Hub> {
		const hub = new Hub(token, limit);
		return new Promise((resolve, reject) => {
			hub.#http.once('error', reject);
			hub.#http.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
				hub.#http.off('error', reject);
				hub.#http.on('error', () => {});
				resolve(hub);
			});
		});
	}

	close(): Promise<void> {
		for (const socket of this.#ws.clients) socket.terminate();
		return new Promise((resolve) => this.#http.close(() => resolve()));
	}

	#accept(socket: WebSocket): void {
		const timer = setTimeout(() => socket.terminate(), HELLO_TIMEOUT);
		socket.on('error', (error) => {
			if ((error as NodeJS.ErrnoException).code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') this.#flooded.add(socket);
			socket.terminate();
		});
		socket.once('message', (data, binary) => {
			clearTimeout(timer);
			let hello;
			try {
				hello = helloSchema.parse(decode(binary ? new Uint8Array(data as Buffer) : data.toString()));
			} catch {
				return this.#reject(socket, 'protocol', 'The first message was not a valid hello.');
			}
			const who = hello.role === 'plugin' ? 'Blockbench plugin' : 'MCP server';
			if (!sameMajor(hello.contract, CONTRACT_VERSION)) {
				const message = `The ${who} speaks contract ${hello.contract}, this server speaks ${CONTRACT_VERSION}. Update the older one and restart it.`;
				if (hello.role === 'plugin') this.#refuse(message);
				return this.#reject(socket, 'version', message);
			}
			if (!sameToken(hello.token, this.#token)) {
				if (hello.role === 'plugin') {
					this.#refuse('Blockbench is open, but its plugin is not paired with this server: the pairing token is missing or different.');
				}
				return this.#reject(socket, 'token', 'The pairing token does not match.');
			}
			send(socket, { t: 'welcome', contract: CONTRACT_VERSION, hub: String(process.pid) });
			if (hello.role === 'plugin') this.#addPlugin(socket, hello.peer as Peer);
			else this.#addClient(socket, hello.client);
		});
	}

	#reject(socket: WebSocket, reason: 'token' | 'version' | 'protocol', message: string): void {
		send(socket, { t: 'reject', reason, message });
		socket.close(4000 + ['token', 'version', 'protocol'].indexOf(reason), reason);
	}
	#refuse(message: string): void {
		this.#refused = message;
		this.#announce();
	}

	#addPlugin(socket: WebSocket, peer: Peer): void {
		const { instance } = peer;
		// The same window dialled in again before we noticed the old socket was dead.
		this.#plugins.get(instance)?.socket.terminate();
		this.#plugins.set(instance, { socket, peer });
		this.#refused = undefined;
		socket.on('message', (data, binary) => {
			const message = read(socket, data as Buffer, binary);
			if (!message) return;
			if (message.t === 'res') this.#answer(message, instance);
			else if (message.t === 'projects') {
				peer.projects = message.projects;
				this.#broadcast({ t: 'projects', instance, projects: message.projects });
			} else if (message.t === 'event') this.#broadcast({ ...message, instance });
		});
		socket.on('close', () => {
			if (this.#plugins.get(instance)?.socket !== socket) return;
			this.#plugins.delete(instance);
			for (const [id, waiting] of this.#waiting) {
				if (waiting.instance !== instance) continue;
				if (this.#flooded.has(socket)) this.#fail(id, `The textures of this project are too large to send: more than ${Math.round(this.#limit / 1024 / 1024)} MB unpacked.`, 'Fewer frames, or a smaller texture. The change itself may have been made: call bb_context.');
				else this.#fail(id, 'Blockbench closed or reloaded while the call was running.', 'The change may or may not have been made: call bb_context before repeating it.');
			}
			this.#announce();
		});
		this.#announce();
	}

	#addClient(socket: WebSocket, client: ClientInfo): void {
		this.#clients.set(socket, client);
		socket.on('message', (data, binary) => {
			const message = read(socket, data as Buffer, binary);
			if (message?.t === 'event' && message.name === 'client.name') client.name = String(message.data).slice(0, 80);
			if (message?.t !== 'req') return;
			const id = this.#next++;
			this.#waiting.set(id, { client: socket, id: message.id, instance: message.instance ?? '' });
			const plugin = message.instance ? this.#plugins.get(message.instance) : undefined;
			if (!plugin) return this.#fail(id, 'That Blockbench window is not connected any more.', 'Call bb_status.');
			const { instance: _drop, ...rest } = message;
			send(plugin.socket, { ...rest, id, client });
		});
		socket.on('close', () => {
			this.#clients.delete(socket);
			for (const [id, waiting] of this.#waiting) if (waiting.client === socket) this.#waiting.delete(id);
		});
		send(socket, this.#peers());
	}

	#answer(message: Response, instance: string): void {
		const waiting = this.#waiting.get(message.id);
		// A window may only answer what it was asked.
		if (!waiting || waiting.instance !== instance) return;
		this.#waiting.delete(message.id);
		send(waiting.client, { ...message, id: waiting.id });
	}
	#fail(id: number, message: string, next: string): void {
		const waiting = this.#waiting.get(id)!;
		this.#waiting.delete(id);
		send(waiting.client, { t: 'res', id: waiting.id, ok: false, error: { code: 'NO_BLOCKBENCH', message, next } });
	}

	#peers(): Message {
		const message: Message = { t: 'peers', peers: [...this.#plugins.values()].map((plugin) => plugin.peer) };
		if (this.#refused) message.refused = this.#refused;
		return message;
	}
	#announce(): void {
		this.#broadcast(this.#peers());
	}
	#broadcast(message: Message): void {
		for (const socket of this.#clients.keys()) send(socket, message);
	}
}

/**
 * Browsers always send Origin, so a web page can never get in. Blockbench on the desktop sends `file://`;
 * our own servers send none. The Host check stops DNS rebinding.
 */
function allowed(request: IncomingMessage): boolean {
	const { origin, host = '' } = request.headers;
	if (origin !== undefined && origin !== 'file://') return false;
	return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
}

function sameToken(a: string, b: string): boolean {
	const x = Buffer.from(a), y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}
function send(socket: WebSocket, message: Message): void {
	if (socket.readyState === socket.OPEN) socket.send(encode(message));
}
function read(socket: WebSocket, data: Buffer, binary: boolean): Message | null {
	try {
		return decode(binary ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data.toString());
	} catch {
		socket.close(4002, 'protocol');
		return null;
	}
}
