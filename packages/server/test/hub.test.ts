import { CONTRACT_VERSION, decode, encode, type Message, type Peer } from '@bbmcp/contract';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { Hub } from '../core/hub.ts';
import { Link, openProjects } from '../core/link.ts';

const TOKEN = 'correct-horse';
let port = 0;
let open: { close(): unknown }[] = [];
beforeEach(() => {
	port = 41000 + Math.floor(Math.random() * 8000);
	open = [];
});
afterEach(async () => {
	for (const thing of open.reverse()) await thing.close();
});

const config = (patience = 1500) => ({ port, token: TOKEN, patience, home: '', roots: [], script: false, debug: false });
const link = (id: string, patience?: number) => {
	const made = new Link(config(patience), { id, name: id });
	open.push(made);
	made.start();
	return made;
};
const peer = (instance = 'window-1'): Peer => ({ instance, blockbench: '5.2.4', plugin: '0.1.0', methods: ['x.echo'], projects: [{ ref: 'frog~abcdef', uuid: 'abcdef00', name: 'frog', format: 'free', active: true, epoch: 'e', rev: 0 }] });

/** A socket that says whatever the test wants. */
async function raw(hello: object | string, headers: Record<string, string> = {}) {
	const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers });
	open.push(socket);
	const messages: Message[] = [];
	const closed = new Promise<number>((resolve) => socket.on('close', resolve));
	socket.on('message', (data, binary) => messages.push(decode(binary ? new Uint8Array(data as Buffer) : data.toString())));
	const failed = await new Promise<string | null>((resolve) => {
		socket.on('open', () => resolve(null));
		socket.on('error', (error) => resolve(error.message));
	});
	if (!failed) socket.send(typeof hello === 'string' ? hello : JSON.stringify(hello));
	return { socket, messages, closed, failed };
}
const plugin = (extra: object = {}) => ({ t: 'hello', role: 'plugin', contract: CONTRACT_VERSION, token: TOKEN, peer: peer(), ...extra });
async function until(check: () => boolean) {
	for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
	expect(check()).toBe(true);
}
/** Answers every request with its own parameters. */
function echo({ socket }: Awaited<ReturnType<typeof raw>>) {
	socket.on('message', (data) => {
		const message = decode(data.toString());
		if (message.t === 'req') socket.send(encode({ t: 'res', id: message.id, ok: true, result: { got: message.params, client: message.client }, files: [{ mime: 'x/y', data: new Uint8Array([1, 2, 3]) }] }));
	});
}

test('web pages, foreign hosts and wrong tokens stay outside', async () => {
	open.push(await Hub.listen(port, TOKEN));
	expect((await raw(plugin(), { origin: 'https://evil.example' })).failed).toContain('403');
	expect((await raw(plugin(), { origin: 'null' })).failed).toContain('403');
	expect((await raw(plugin(), { host: `evil.example:${port}` })).failed).toContain('403');
	for (const [hello, code] of [[plugin({ token: 'wrong' }), 4000], [plugin({ contract: '2.0.0' }), 4001], ['garbage', 4002], [{ t: 'req', id: 1, method: 'x' }, 4002]] as const) {
		expect(await (await raw(hello)).closed).toBe(code);
	}
	const good = await raw(plugin(), { origin: 'file://' });
	await until(() => good.messages.some((m) => m.t === 'welcome'));
});

test('requests reach the window and binary answers come back', async () => {
	const client = link('ai-1');
	await until(() => client.hosting);
	echo(await raw(plugin()));
	await client.ready();
	expect(openProjects(client.peers).map((p) => p.ref)).toEqual(['frog~abcdef']);
	const response = await client.request({ instance: 'window-1', method: 'x.echo', params: { a: 1 }, client: { id: 'forged' } } as never);
	expect(response).toMatchObject({ ok: true, result: { got: { a: 1 }, client: { id: 'ai-1' } } });
	expect((response as any).files[0].data).toEqual(new Uint8Array([1, 2, 3]));
	// The name of the MCP client is known only after its handshake.
	client.rename('Claude Code');
	expect(await client.request({ instance: 'window-1', method: 'x.echo', params: 0 })).toMatchObject({ result: { client: { id: 'ai-1', name: 'Claude Code' } } });
});

test('a second server joins the first and takes over when it ends', async () => {
	const first = link('first');
	await until(() => first.hosting);
	const second = link('second');
	const keepAlive = async () => echo(await raw(plugin()));
	await keepAlive();
	await second.ready();
	expect(second.hosting).toBe(false);
	await first.close();
	await until(() => second.hosting);
	await keepAlive();
	await second.ready();
	expect(await second.request({ instance: 'window-1', method: 'x.echo', params: 2 })).toMatchObject({ result: { got: 2 } });
});

test('Blockbench closing in the middle of a call is an answer, not a hang', async () => {
	const client = link('ai');
	await until(() => client.hosting);
	const window = await raw(plugin());
	await client.ready();
	const call = client.request({ instance: 'window-1', method: 'x.slow', params: {} });
	setTimeout(() => window.socket.terminate(), 30);
	expect(await call).toMatchObject({ ok: false, error: { code: 'NO_BLOCKBENCH', next: expect.stringContaining('bb_context') } });
});

test('textures that are too large to send are named, instead of a window that seems to have closed', async () => {
	open.push(await Hub.listen(port, TOKEN, 1024 * 1024));
	const client = link('ai'), window = await raw(plugin());
	await client.ready();
	window.socket.on('message', (data) => {
		const message = decode(data.toString());
		if (message.t === 'req') window.socket.send(encode({ t: 'res', id: message.id, ok: true, result: 1, files: [{ mime: 'x/y', data: new Uint8Array(2 * 1024 * 1024) }] }));
	});
	expect(await client.request({ instance: 'window-1', method: 'x.large', params: {} })).toMatchObject({ ok: false, error: { message: expect.stringContaining('too large'), next: expect.stringContaining('Fewer frames') } });
});

test('without Blockbench the message says why', async () => {
	const client = link('ai', 200);
	await until(() => client.hosting);
	await expect(client.ready()).rejects.toMatchObject({ code: 'NO_BLOCKBENCH', message: 'Blockbench is not connected.' });
	await raw(plugin({ token: 'old' }));
	await until(() => client.refused !== undefined);
	await expect(client.ready()).rejects.toMatchObject({ message: expect.stringContaining('not paired') });
});

test('a call that takes long is told to wait, not to repeat the change or to look for a dialog first', async () => {
	const client = link('ai');
	await until(() => client.hosting);
	await raw(plugin());
	await client.ready();
	await expect(client.request({ instance: 'window-1', method: 'x.slow', params: {} }, 40)).rejects.toMatchObject({
		code: 'NO_BLOCKBENCH', message: expect.stringContaining('still working'), next: expect.stringMatching(/^Do not send it again.*bb_context/),
	});
});
