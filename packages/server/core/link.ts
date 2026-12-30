import { CONTRACT_VERSION, decode, encode, ToolError, type ClientInfo, type Message, type OpenProject, type Peer, type Request, type Response } from '@bbmcp/contract';
import { WebSocket } from 'ws';
import type { Config } from './config.ts';
import { Hub, MAX_FRAME } from './hub.ts';

export type OutgoingRequest = Omit<Request, 't' | 'id' | 'client'>;
export interface Bridge {
	readonly peers: readonly Peer[];
	/** Why the newest Blockbench window was turned away, if it was. */
	readonly refused?: string;
	/** Resolves with the raw answer. Rejects with a ToolError only when there is no answer at all. */
	request(request: OutgoingRequest, timeout?: number): Promise<Response>;
	/** Waits until a Blockbench window is connected. */
	ready(): Promise<void>;
	onEvent(listener: (name: string, data: unknown, instance?: string) => void): void;
}

interface Pending {
	resolve(response: Response): void;
	reject(error: Error): void;
	timer: NodeJS.Timeout;
}

const RETRY = 250;

/**
 * This process's line to Blockbench. Hosts the hub when the port is free, otherwise joins the running one, and takes
 * over when that process ends. Even the hosting process talks to its hub over the socket, so there is one code path.
 */
export class Link implements Bridge {
	peers: Peer[] = [];
	refused: string | undefined;
	readonly #config: Config;
	readonly #client: ClientInfo;
	readonly #pending = new Map<number, Pending>();
	readonly #listeners: ((name: string, data: unknown, instance?: string) => void)[] = [];
	readonly #waiters = new Set<() => void>();
	#hub: Hub | undefined;
	#socket: WebSocket | undefined;
	#next = 1;
	#closed = false;
	#problem: string | undefined;

	constructor(config: Config, client: ClientInfo) {
		this.#config = config;
		this.#client = client;
	}
	get hosting(): boolean {
		return this.#hub !== undefined;
	}
	/** Shown to the user in Blockbench. The MCP client's name is only known after the handshake. */
	rename(name: string): void {
		if (name === this.#client.name) return;
		this.#client.name = name;
		if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(encode({ t: 'event', name: 'client.name', data: name }));
	}

	start(): void {
		void this.#connect();
	}
	async close(): Promise<void> {
		this.#closed = true;
		this.#socket?.terminate();
		await this.#hub?.close();
	}

	async #connect(): Promise<void> {
		if (this.#closed) return;
		if (!this.#hub) {
			try {
				this.#hub = await Hub.listen(this.#config.port, this.#config.token);
			} catch (error) {
				const { code, message } = error as NodeJS.ErrnoException;
				// In use is the normal case of a second AI session.
				if (code !== 'EADDRINUSE') this.#problem = `Port ${this.#config.port} cannot be opened: ${message}.`;
			}
			if (this.#closed) return void this.#hub?.close();
		}
		const socket = new WebSocket(`ws://127.0.0.1:${this.#config.port}`, { maxPayload: MAX_FRAME });
		this.#socket = socket;
		socket.on('open', () => {
			socket.send(encode({ t: 'hello', role: 'client', contract: CONTRACT_VERSION, token: this.#config.token, client: this.#client }));
		});
		socket.on('message', (data, binary) => {
			try {
				this.#receive(decode(binary ? new Uint8Array(data as Buffer) : data.toString()));
			} catch {
				socket.terminate();
			}
		});
		socket.on('error', (error) => {
			if (!this.#hub && (error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') this.#problem = `Port ${this.#config.port} is used by another program (${error.message}). Set BBMCP_PORT to a free port here and in Blockbench.`;
		});
		socket.on('close', () => {
			this.peers = [];
			for (const pending of this.#pending.values()) {
				clearTimeout(pending.timer);
				pending.reject(new ToolError('NO_BLOCKBENCH', 'The connection to Blockbench was lost during the call.', 'The change may or may not have been made: call bb_context before repeating it.'));
			}
			this.#pending.clear();
			if (!this.#closed) setTimeout(() => void this.#connect(), RETRY + Math.random() * RETRY);
		});
	}

	#receive(message: Message): void {
		switch (message.t) {
			case 'welcome':
				this.#problem = undefined;
				break;
			case 'reject':
				this.#problem = message.message;
				break;
			case 'peers':
				this.peers = message.peers;
				this.refused = message.refused;
				if (this.peers.length) for (const wake of [...this.#waiters]) wake();
				break;
			case 'projects': {
				const peer = this.peers.find((p) => p.instance === message.instance);
				if (peer) peer.projects = message.projects;
				break;
			}
			case 'event':
				for (const listener of this.#listeners) listener(message.name, message.data, message.instance);
				break;
			case 'res': {
				const pending = this.#pending.get(message.id);
				if (!pending) break;
				this.#pending.delete(message.id);
				clearTimeout(pending.timer);
				pending.resolve(message);
			}
		}
	}

	onEvent(listener: (name: string, data: unknown, instance?: string) => void): void {
		this.#listeners.push(listener);
	}

	async ready(): Promise<void> {
		if (this.peers.length) return;
		await new Promise<void>((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				this.#waiters.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, this.#config.patience);
			this.#waiters.add(wake);
		});
		if (this.peers.length) return;
		const reason = this.#problem ?? this.refused;
		throw new ToolError(
			'NO_BLOCKBENCH',
			reason ?? 'Blockbench is not connected.',
			reason ? 'Run the blockbench-mcp doctor, or ask the user to check the plugin settings.' : 'Ask the user to open Blockbench with the Blockbench MCP plugin installed, then try again.',
		);
	}

	request(request: OutgoingRequest, timeout = 30_000): Promise<Response> {
		const socket = this.#socket;
		if (!socket || socket.readyState !== WebSocket.OPEN) {
			return Promise.reject(new ToolError('NO_BLOCKBENCH', 'Not connected to Blockbench.', 'Try again in a moment.'));
		}
		const id = this.#next++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(new ToolError('NO_BLOCKBENCH', `Blockbench did not answer within ${Math.round(timeout / 1000)} seconds. It is probably still working on this call, and the change will still be made.`, 'Do not send it again. Wait a moment, then call bb_context: it shows whether the change has arrived. Only if that gets no answer either, something in Blockbench may be blocking it: ask the user to look.'));
			}, timeout);
			this.#pending.set(id, { resolve, reject, timer });
			socket.send(encode({ ...request, t: 'req', id }));
		});
	}
}

export function openProjects(peers: readonly Peer[]): (OpenProject & { instance: string })[] {
	return peers.flatMap((peer) => peer.projects.map((project) => ({ ...project, instance: peer.instance })));
}
