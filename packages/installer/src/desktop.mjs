// Started by Claude Desktop. The server itself is the one the installer put on this computer.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const server = join(process.env.BBMCP_HOME || join(homedir(), '.blockbench-mcp'), 'app', 'server.mjs');
if (!existsSync(server)) {
	console.error(`Blockbench MCP is not installed: ${server} is missing. Install it from https://github.com/Efkrdnz/Blockbench-MCP and restart Claude Desktop.`);
	process.exit(1);
}
await import(pathToFileURL(server).href);
