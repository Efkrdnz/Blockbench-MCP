import type { Ask, Begin } from './wire.ts';

/**
 * The weapon kit is written in Python, and what an AI writes for it is Python too. It runs here, in the browser's own engine, so that nobody has
 * to install anything: in a worker inside a closed frame, without network, without files and without a way to this page.
 */
const FRAME = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src blob:"><script>
let worker;
onmessage = ({ data }) => {
	if (data.code) {
		worker = new Worker(URL.createObjectURL(new Blob([data.code], { type: 'text/javascript' })));
		worker.onmessage = (event) => parent.postMessage(event.data, '*');
		worker.onerror = (event) => parent.postMessage({ id: 0, problem: event.message }, '*');
	}
	worker.postMessage(data.to);
};
</script>`;
/** It takes a few hundred megabytes, and the next model may be one that does not need it. */
const IDLE = 300_000;

export interface Answer {
	id: number;
	value?: Record<string, unknown>;
	problem?: string;
}
type Timers = Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'>;

export class Room {
	readonly #timers: Timers;
	#frame: HTMLIFrameElement | undefined;
	#version = '';
	#next = 1;
	#idle: any;
	readonly #waiting = new Map<number, (answer: Answer) => void>();
	constructor(timers: Timers) {
		this.#timers = timers;
		window.addEventListener('message', this.#hear);
	}
	has(version: string): boolean {
		return !!this.#frame && this.#version === version;
	}
	close(reason = 'Python was stopped.'): void {
		this.#timers.clearTimeout(this.#idle);
		this.#frame?.remove();
		this.#frame = undefined;
		for (const [id, tell] of this.#waiting) tell({ id, problem: reason });
		this.#waiting.clear();
	}
	destroy(): void {
		this.close();
		window.removeEventListener('message', this.#hear);
	}

	async open(version: string, parts: NonNullable<Begin['parts']>): Promise<void> {
		this.close('A newer kit takes over.');
		const open: Record<string, Uint8Array> = {};
		for (const [name, { data, gzip }] of Object.entries(parts)) open[name] = await unpack(data, gzip);
		const frame = document.createElement('iframe');
		frame.hidden = true;
		frame.setAttribute('sandbox', 'allow-scripts');
		frame.srcdoc = FRAME;
		const loaded = new Promise((resolve) => (frame.onload = resolve));
		document.body.append(frame);
		await loaded;
		this.#frame = frame;
		this.#version = version;
		const code = new TextDecoder().decode(open['worker.js']);
		frame.contentWindow!.postMessage({ code, to: { parts: open } }, '*');
	}
	ask(ask: Ask, patience: number): Promise<Answer> {
		const id = this.#next++;
		this.#timers.clearTimeout(this.#idle);
		return new Promise((resolve) => {
			const clock = this.#timers.setTimeout(() => this.close(`It took longer than ${patience} seconds and was stopped. Look for a loop without an end, or a shape with very many points.`), patience * 1000);
			this.#waiting.set(id, (answer) => {
				this.#timers.clearTimeout(clock);
				if (!this.#waiting.size && this.#frame) this.#idle = this.#timers.setTimeout(() => this.close(), IDLE);
				resolve(answer);
			});
			this.#frame!.contentWindow!.postMessage({ to: { id, ask } }, '*');
		});
	}
	readonly #hear = ({ source, data }: MessageEvent): void => {
		if (!this.#frame || source !== this.#frame.contentWindow) return;
		if (!data.id) return this.close(`Python could not start: ${data.problem}`);
		const tell = this.#waiting.get(data.id);
		this.#waiting.delete(data.id);
		tell?.(data);
	};
}

async function unpack(text: string, gzip: boolean): Promise<Uint8Array> {
	const packed = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
	if (!gzip) return packed;
	return new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
