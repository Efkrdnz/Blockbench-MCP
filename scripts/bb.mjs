#!/usr/bin/env node
// A Blockbench to play with while you develop.
//   npm run bb -- start [fixture]       build, boot on an invisible screen, stay running (Ctrl+C ends it)
//   npm run bb -- tool bb_look '{"yaw":90}'   call a tool like an AI would; pictures go to .cache/
//   npm run bb -- eval 'Cube.all.length'      run JavaScript inside Blockbench
//   npm run bb -- shot                  picture of the whole window
//   npm run bb -- reload                rebuild and reload the plugin
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { bakePlugin } from '../tests/live/harness/install.mjs';
import { connect } from '../tests/live/harness/cdp.mjs';
import { launchBlockbench } from '../tests/live/harness/launch.mjs';
import { buildAll, ROOT } from './build.mjs';

const cache = join(ROOT, '.cache');
const stateFile = join(cache, 'bb.json');
mkdirSync(join(cache, 'work'), { recursive: true });
const [command = 'start', ...rest] = process.argv.slice(2);

function state() {
	try {
		return JSON.parse(readFileSync(stateFile, 'utf8'));
	} catch {
		console.error('No Blockbench is running. Start one with: npm run bb -- start');
		process.exit(1);
	}
}
async function tool(name, args) {
	const { hubPort, token, server } = state();
	const client = new Client({ name: 'bb-shell', version: '1.0.0' });
	await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: join(cache, 'work'), env: { ...process.env, BBMCP_PORT: String(hubPort), BBMCP_TOKEN: token, BBMCP_HOME: join(cache, 'home'), BBMCP_ALLOW_SCRIPT: '1' }, stderr: 'inherit' }));
	const result = await client.callTool({ name, arguments: args });
	let pictures = 0;
	for (const part of result.content) {
		if (part.type === 'text') console.log(part.text);
		else {
			const file = join(cache, `${name}-${++pictures}.png`);
			writeFileSync(file, Buffer.from(part.data, 'base64'));
			console.log(`picture: ${file}`);
		}
	}
	await client.close();
	return !result.isError;
}

switch (command) {
	case 'start': {
		const paths = await buildAll();
		const running = await launchBlockbench({ plugin: paths.plugin });
		writeFileSync(stateFile, JSON.stringify({ debugPort: running.debugPort, hubPort: running.hubPort, token: running.token, home: running.home, server: paths.server }));
		const stop = async () => {
			rmSync(stateFile, { force: true });
			await running.stop();
			process.exit(0);
		};
		process.on('SIGINT', stop);
		process.on('SIGTERM', stop);
		if (rest[0]) {
			copyFileSync(join(ROOT, 'packages/contract/fixtures', `${rest[0]}.bbmodel`), join(cache, 'work', `${rest[0]}.bbmodel`));
			await tool('bb_project', { action: 'open', path: `${rest[0]}.bbmodel` });
		}
		console.log('Blockbench is running. In another shell: npm run bb -- tool bb_status');
		setInterval(() => {}, 1 << 30);
		break;
	}
	case 'tool':
		process.exit((await tool(rest[0], rest[1] ? JSON.parse(rest[1]) : {})) ? 0 : 1);
		break;
	case 'eval': {
		const session = await connect(state().debugPort);
		console.log(JSON.stringify(await session.eval(rest.join(' ')), null, 2));
		session.close();
		break;
	}
	case 'shot': {
		const session = await connect(state().debugPort);
		const file = join(cache, 'window.png');
		writeFileSync(file, await session.windowShot());
		console.log(file);
		session.close();
		break;
	}
	case 'reload': {
		const { home, token, hubPort, debugPort } = state();
		const { plugin } = await buildAll();
		bakePlugin(plugin, join(home, 'plugin'), { token, port: hubPort });
		const session = await connect(debugPort);
		await session.eval(`Plugins.all.find((p) => p.id === 'blockbench_mcp').reload(); 0`);
		console.log('Reloaded', session.errors);
		session.close();
		break;
	}
	default:
		console.error(`Unknown command ${command}`);
		process.exit(1);
}
