import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Envelope } from '@bbmcp/contract';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { inject } from 'vitest';
import { connect } from './cdp.mjs';

export interface ToolAnswer {
	/** Exactly what the AI reads. */
	text: string;
	images: { data: Buffer; mime: string }[];
	envelope: Omit<Envelope, 'images'>;
	isError: boolean;
}
export type Blockbench = Awaited<ReturnType<typeof connect>>;

export interface Session {
	client: Client;
	/** Calls a tool the way Claude Code does and fails the test if the tool fails. */
	tool(name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
	/** Same, but failure is an answer. */
	attempt(name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
	close(): Promise<void>;
}

export interface Rig extends Session {
	/** Blockbench from the inside. */
	bb: Blockbench;
	/** Folder the server may write to. */
	folder: string;
	/** Runs an edit as the user: outside our plugin, as one normal undo step. The function sees Blockbench's globals. */
	user(label: string, edit: (...args: any[]) => void, ...args: unknown[]): Promise<void>;
	/** Another AI session with its own server process. */
	another(name?: string): Promise<Session>;
	/** Closes all projects. */
	reset(): Promise<void>;
}

async function session(folder: string, name: string, extra: Record<string, string>): Promise<Session> {
	const { hubPort, token, server } = inject('blockbench');
	const client = new Client({ name, version: '1.0.0' });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [server],
		cwd: folder,
		env: { ...(process.env as Record<string, string>), BBMCP_PORT: String(hubPort), BBMCP_TOKEN: token, BBMCP_HOME: join(folder, '.home'), BBMCP_DEBUG: '1', BBMCP_PATIENCE: '15000', ...extra },
		stderr: 'inherit',
	});
	await client.connect(transport);
	const attempt = async (tool: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> => {
		const result: any = await client.callTool({ name: tool, arguments: args });
		return {
			text: result.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n'),
			images: result.content.filter((part: any) => part.type === 'image').map((part: any) => ({ data: Buffer.from(part.data, 'base64'), mime: part.mimeType })),
			envelope: result._meta?.['bbmcp/envelope'],
			isError: !!result.isError,
		};
	};
	return {
		client,
		attempt,
		async tool(tool, args) {
			const answer = await attempt(tool, args);
			if (answer.isError) throw new Error(`${tool} failed: ${answer.text}`);
			return answer;
		},
		close: () => client.close(),
	};
}

export async function openRig(options: { env?: Record<string, string> } = {}): Promise<Rig> {
	const folder = mkdtempSync(join(tmpdir(), 'bbmcp-work-'));
	const bb = await connect(inject('blockbench').debugPort);
	const reset = () =>
		bb.eval(async () => {
			const { ModelProject } = window as any;
			for (const project of [...ModelProject.all]) await project.close(true);
		});
	await reset();
	const main = await session(folder, 'live-test', options.env ?? {});
	const others: Session[] = [];
	return {
		...main,
		bb,
		folder,
		reset: async () => void (await reset()),
		async user(label, edit, ...args) {
			await bb.eval(`(() => {
				const animations = window.Animation.all.slice();
				const before = { elements: Outliner.elements.slice(), groups: Group.all.slice(), outliner: true, textures: Texture.all.slice(), bitmap: true, animations };
				Undo.initEdit(before);
				(${edit})(...${JSON.stringify(args)});
				Undo.finishEdit(${JSON.stringify(label)}, { ...before, elements: Outliner.elements.slice(), groups: Group.all.slice(), textures: Texture.all.slice(), animations: window.Animation.all.slice() });
				Canvas.updateAll();
			})()`);
		},
		async another(name = 'second-ai') {
			const other = await session(folder, name, {});
			others.push(other);
			return other;
		},
		async close() {
			for (const other of others) await other.close();
			await main.close();
			await reset();
			bb.close();
			rmSync(folder, { recursive: true, force: true });
		},
	};
}
