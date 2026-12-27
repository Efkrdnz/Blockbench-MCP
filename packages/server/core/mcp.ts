import type { Envelope } from '@bbmcp/contract';
import { CLIENT_INFO_META_KEY, Server } from '@modelcontextprotocol/server';
import { z, type ToolDefinition } from './api.ts';
import { INSTRUCTIONS } from './instructions.ts';
import { renderEnvelope } from './render.ts';
import { inputSchema, type Runner } from './runner.ts';

export const SERVER_NAME = 'blockbench';

export function describeTool(tool: ToolDefinition) {
	// Shared pieces are written out in place: `$ref` breaks some clients.
	const { $schema: _drop, ...schema } = z.toJSONSchema(inputSchema(tool), { reused: 'inline', io: 'input' }) as Record<string, unknown>;
	return {
		name: tool.name,
		title: tool.title,
		description: tool.description,
		inputSchema: schema as { type: 'object' },
		annotations: {
			title: tool.title,
			readOnlyHint: tool.effect === 'read',
			destructiveHint: tool.effect === 'destructive',
			openWorldHint: false,
		},
	};
}

export function toResult(envelope: Envelope, debug = false) {
	const content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[] = [{ type: 'text', text: renderEnvelope(envelope) }];
	for (const image of envelope.images ?? []) {
		if (image.label) content.push({ type: 'text', text: image.label });
		content.push({ type: 'image', data: Buffer.from(image.data).toString('base64'), mimeType: image.mime });
	}
	const result: { content: typeof content; isError?: boolean; _meta?: Record<string, unknown> } = { content };
	if (!envelope.ok) result.isError = true;
	if (debug) {
		const { images, ...rest } = envelope;
		result._meta = { 'bbmcp/envelope': { ...rest, images: images?.map(({ data, ...info }) => ({ ...info, bytes: data.length })) } };
	}
	return result;
}

/** The low-level server, so that bad arguments come back as readable tool errors instead of protocol errors. */
export function createMcpServer(runner: Runner, options: { version: string; debug?: boolean; onClient?: (name: string) => void }): Server {
	const server = new Server({ name: SERVER_NAME, title: 'Blockbench', version: options.version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
	const tools = [...runner.registry.tools.values()].map(describeTool);
	server.setRequestHandler('tools/list', async () => ({ tools }));
	server.setRequestHandler('tools/call', async (request, ctx) => {
		const client = ((ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_INFO_META_KEY] ?? server.getClientVersion()) as { name?: string; version?: string } | undefined;
		if (client?.name) options.onClient?.(`${client.name}${client.version ? ` ${client.version}` : ''}`);
		const envelope = await runner.run(request.params.name, request.params.arguments ?? {});
		return toResult(envelope, options.debug);
	});
	return server;
}
