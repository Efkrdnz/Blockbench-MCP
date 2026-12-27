import { randomUUID } from 'node:crypto';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import features from 'virtual:server-features';
import { loadConfig } from './config.ts';
import { Link } from './link.ts';
import { createMcpServer } from './mcp.ts';
import { Runner } from './runner.ts';

declare const __VERSION__: string;

const config = loadConfig();
const link = new Link(config, { id: randomUUID(), name: 'AI session' });
const runner = new Runner(features, link, config);
link.start();

serveStdio(() => createMcpServer(runner, { version: __VERSION__, debug: config.debug, onClient: (name) => link.rename(name) }), {
	onerror: (error) => console.error('[bbmcp]', error.message),
});

let closing = false;
async function shutdown(): Promise<void> {
	if (closing) return;
	closing = true;
	// Leave the port quickly, so that another session can take over the hub.
	setTimeout(() => process.exit(0), 500).unref();
	await link.close();
	process.exit(0);
}
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
