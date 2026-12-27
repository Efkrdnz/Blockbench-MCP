import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { Env, Setup } from './setup.ts';

export interface Probe {
	/** Tools the server offers, 0 when it did not start. */
	tools: number;
	connected: boolean;
	/** The answer of bb_status, or what went wrong. */
	text: string;
}

/** Talks to the installed server the way an AI program does, and asks whether it reaches Blockbench. */
export async function probe(setup: Setup, env: Env, patience: number): Promise<Probe> {
	const child = spawn(setup.node, [setup.server], { env: { ...env, BBMCP_HOME: setup.home, BBMCP_PORT: String(setup.port), BBMCP_PATIENCE: String(patience) } as NodeJS.ProcessEnv, cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
	const waiting = new Map<number, (message: any) => void>();
	let noise = '';
	child.stderr.on('data', (data) => (noise += data));
	child.stdin.on('error', () => {});
	const ended = new Promise<never>((_resolve, reject) => {
		child.on('error', reject);
		child.on('exit', (code) => reject(new Error(`The server ended with code ${code}. ${noise.trim().slice(-600)}`)));
	});
	ended.catch(() => {});
	createInterface({ input: child.stdout }).on('line', (line) => {
		try {
			const message = JSON.parse(line);
			waiting.get(message.id)?.(message);
		} catch {
			// not a message
		}
	});
	let next = 1;
	const ask = (method: string, params: object) => {
		const id = next++;
		const answer = new Promise<any>((resolve) => waiting.set(id, resolve));
		child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
		const late = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error(`The server did not answer ${method}.`)), patience + 15_000).unref());
		return Promise.race([answer, ended, late]);
	};
	let tools = 0;
	try {
		await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Installer', version: '1' } });
		child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
		tools = (await ask('tools/list', {})).result?.tools?.length ?? 0;
		const { result, error } = await ask('tools/call', { name: 'bb_status', arguments: {} });
		const text = result?.content?.map((part: { text?: string }) => part.text ?? '').join('\n') ?? error?.message ?? '';
		return { tools, connected: !!result && !result.isError && !/NO_BLOCKBENCH|not connected/i.test(text), text };
	} catch (error) {
		return { tools, connected: false, text: (error as Error).message };
	} finally {
		child.stdin.end();
		setTimeout(() => child.kill(), 1500).unref();
	}
}
