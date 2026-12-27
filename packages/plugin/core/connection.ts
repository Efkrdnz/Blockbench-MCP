import { CONTRACT_VERSION, decode, encode, type Message, type Peer, type Request, type Response } from '@bbmcp/contract';
import type { ConnectionStatus, Core } from './api.ts';
import { readConfig } from './config.ts';

/** Dials the hub and keeps dialling. Outgoing WebSocket only: listening would need a permission that opens a blocking dialog. */
export class Connection {
	status: ConnectionStatus = { state: 'searching', port: 0 };
	readonly #describe: () => Peer;
	readonly #handle: (request: Request) => Promise<Response>;
	readonly #changed: (status: ConnectionStatus) => void;
	readonly #timers: Core['timers'];
	#socket: WebSocket | undefined;
	#timer: any;
	#stopped = false;
	#failures = 0;

	constructor(timers: Core['timers'], describe: () => Peer, handle: (request: Request) => Promise<Response>, changed: (status: ConnectionStatus) => void) {
		this.#timers = timers;
		this.#describe = describe;
		this.#handle = handle;
		this.#changed = changed;
	}

	start(): void {
		if (this.#stopped) return;
		const { port, token } = readConfig();
		this.#set({ state: this.status.state === 'refused' ? 'refused' : 'searching', message: this.status.message, port });
		let socket: WebSocket;
		try {
			socket = new WebSocket(`ws://127.0.0.1:${port}`);
		} catch (error) {
			return this.#later(String(error));
		}
		this.#socket = socket;
		socket.binaryType = 'arraybuffer';
		let refused: string | undefined;
		socket.onopen = () => socket.send(encode({ t: 'hello', role: 'plugin', contract: CONTRACT_VERSION, token, peer: this.#describe() }) as string);
		socket.onmessage = (event) => {
			let message: Message;
			try {
				message = decode(event.data);
			} catch {
				return socket.close();
			}
			if (message.t === 'welcome') {
				this.#failures = 0;
				this.#set({ state: 'connected', port });
			} else if (message.t === 'reject') {
				refused = message.message;
			} else if (message.t === 'req') {
				void this.#handle(message).then((response) => {
					if (socket.readyState === WebSocket.OPEN) socket.send(encode(response) as string);
				});
			}
		};
		socket.onclose = () => {
			if (this.#socket !== socket) return;
			this.#later(refused);
		};
	}
	stop(): void {
		this.#stopped = true;
		this.#timers.clearTimeout(this.#timer);
		this.#socket?.close();
	}
	/** After the user changed port or token. */
	restart(): void {
		this.#timers.clearTimeout(this.#timer);
		this.status = { state: 'searching', port: 0 };
		this.#failures = 0;
		const old = this.#socket;
		this.#socket = undefined;
		old?.close();
		this.start();
	}
	send(message: Message): void {
		if (this.status.state === 'connected' && this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(encode(message) as string);
	}

	#later(refused?: string): void {
		if (this.#stopped) return;
		this.#set(refused ? { state: 'refused', message: refused, port: this.status.port } : { state: 'searching', port: this.status.port });
		// Local and cheap, so stay quick: the user has just started the AI and expects it to work.
		const wait = refused ? 5000 : Math.min(400 * 1.5 ** this.#failures++, 2500);
		this.#timer = this.#timers.setTimeout(() => this.start(), wait);
	}
	#set(status: ConnectionStatus): void {
		if (!status.message) delete status.message;
		const same = JSON.stringify(status) === JSON.stringify(this.status);
		this.status = status;
		if (!same) this.#changed(status);
	}
}
