#!/usr/bin/env node
// A Blockbench to play with while you develop.
//   npm run bb -- start [fixture]       build, boot on an invisible screen, stay running (Ctrl+C ends it)
//   npm run bb -- tool bb_look '{"yaw":90}'   call a tool like an AI would; pictures go to .cache/pictures
//                                       arguments may also be a file: @step.json. All calls are one AI session.
//   npm run bb -- tools                 what an AI reads about the tools
// BB_AS=name makes the calls another AI session. BB_CACHE=folder keeps several Blockbenches apart.
//   npm run bb -- eval 'Cube.all.length'      run JavaScript inside Blockbench
//   npm run bb -- shot                  picture of the whole window
//   npm run bb -- reload                rebuild and reload the plugin
import { createServer } from 'node:http';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { bakePlugin } from '../tests/live/harness/install.mjs';
import { connect } from '../tests/live/harness/cdp.mjs';
import { launchBlockbench } from '../tests/live/harness/launch.mjs';
import { buildAll, ROOT } from './build.mjs';

const cache = resolve(process.env.BB_CACHE ?? join(ROOT, '.cache'));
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
/** AI sessions by name. They live as long as the Blockbench: what an AI has seen and looked at belongs to its session. */
function sessions({ hubPort, token, server }) {
	const open = new Map();
	const session = async (name) => {
		if (!open.has(name)) {
			const client = new Client({ name, version: '1.0.0' });
			await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: join(cache, 'work'), env: { ...process.env, BBMCP_PORT: String(hubPort), BBMCP_TOKEN: token, BBMCP_HOME: join(cache, 'home') }, stderr: 'inherit' }));
			open.set(name, client);
		}
		return open.get(name);
	};
	let count = 0;
	mkdirSync(join(cache, 'pictures'), { recursive: true });
	return async ({ as, name, args }) => {
		const client = await session(as);
		if (!name) return { ok: true, text: `${client.getInstructions()}\n\n${(await client.listTools()).tools.map((t) => `## ${t.name}\n${t.description}\n${JSON.stringify(t.inputSchema)}`).join('\n\n')}` };
		const result = await client.callTool({ name, arguments: args });
		const text = result.content.map((part) => {
			if (part.type === 'text') return part.text;
			const file = join(cache, 'pictures', `${String(++count).padStart(3, '0')}-${name}.png`);
			writeFileSync(file, Buffer.from(part.data, 'base64'));
			return `picture: ${file}`;
		}).join('\n');
		appendFileSync(join(cache, 'calls.log'), `### ${as} ${name} ${JSON.stringify(args)}\n${text}\n\n`);
		return { ok: !result.isError, text };
	};
}
async function ask(name, args) {
	const { shell, token } = state();
	const answer = await fetch(`http://127.0.0.1:${shell}`, { method: 'POST', headers: { authorization: token }, body: JSON.stringify({ as: process.env.BB_AS ?? 'bb-shell', name, args }) });
	const { ok, text } = await answer.json();
	console.log(text);
	return ok;
}

switch (command) {
	case 'start': {
		const paths = await buildAll();
		const running = await launchBlockbench({ plugin: paths.plugin });
		const call = sessions({ ...running, server: paths.server });
		const shell = createServer(async (request, response) => {
			if (request.headers.authorization !== running.token) return void response.writeHead(403).end();
			let body = '';
			for await (const chunk of request) body += chunk;
			response.end(JSON.stringify(await call(JSON.parse(body)).catch((error) => ({ ok: false, text: String(error) }))));
		});
		await new Promise((done) => shell.listen(0, '127.0.0.1', done));
		writeFileSync(stateFile, JSON.stringify({ shell: shell.address().port, debugPort: running.debugPort, hubPort: running.hubPort, token: running.token, home: running.home, server: paths.server }));
		const stop = async () => {
			// A Blockbench started later may have taken over the file.
			if (existsSync(stateFile) && state().shell === shell.address().port) rmSync(stateFile);
			await running.stop();
			process.exit(0);
		};
		process.on('SIGINT', stop);
		process.on('SIGTERM', stop);
		if (rest[0]) {
			copyFileSync(join(ROOT, 'packages/contract/fixtures', `${rest[0]}.bbmodel`), join(cache, 'work', `${rest[0]}.bbmodel`));
			await ask('bb_project', { action: 'open', path: `${rest[0]}.bbmodel` });
		}
		console.log('Blockbench is running. In another shell: npm run bb -- tool bb_status');
		setInterval(() => {}, 1 << 30);
		break;
	}
	case 'tool':
		process.exit((await ask(rest[0], rest[1] ? JSON.parse(rest[1].startsWith('@') ? readFileSync(resolve(process.env.INIT_CWD ?? '.', rest[1].slice(1)), 'utf8') : rest[1]) : {})) ? 0 : 1);
		break;
	case 'tools':
		await ask();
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
