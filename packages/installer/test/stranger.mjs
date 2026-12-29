#!/usr/bin/env node
// Follows README.md word for word, as someone would who opens the page for the first time, and looks for everything it
// promises. For throw-away machines only: it installs and removes things in the real home folder.
//
//   node packages/installer/test/stranger.mjs <folder with the release files>
//
// Blockbench, Claude Code and Codex must be there. Neither AI program is signed in: both can start a server and list its
// tools without an account. The one thing changed in the commands is the address, so that nothing has to be published.
// With --public nothing is changed: the files come from the release on GitHub, and must be the ones in the folder.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

if (!process.env.GITHUB_ACTIONS && !process.argv.includes('--here')) throw new Error('This changes the home folder. On a machine that may be changed: --here');
const windows = process.platform === 'win32';
const dist = resolve(process.argv[2]);
const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const RELEASE = 'https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download';
const home = homedir();
const app = join(home, '.blockbench-mcp', 'app');

const asked = [];
const server = createServer((request, response) => {
	const file = join(dist, request.url.slice(1));
	asked.push(request.url);
	if (!/^\/[\w.-]+$/.test(request.url) || !existsSync(file)) return response.writeHead(404).end();
	// What GitHub sends for release files.
	response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const isPublic = process.argv.includes('--public');
const local = isPublic ? RELEASE : `http://127.0.0.1:${server.address().port}`;
const env = { ...process.env, ...(isPublic ? {} : { BBMCP_FROM: local }) };

let problems = 0;
const check = (what, fine, detail = '') => {
	console.log(`${fine ? 'ok  ' : 'FAIL'}  ${what}${fine || !detail ? '' : `\n      ${detail}`}`);
	if (!fine) problems++;
};
/** Asynchronous, because the file server above lives in this process. */
function run(file, args, options = {}) {
	return new Promise((done) => {
		const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...options });
		let text = '';
		const timer = setTimeout(() => child.kill(), 240_000);
		for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (text += data));
		child.on('error', (error) => (text += error.message));
		// Blockbench stays open and may hold the pipe.
		child.on('exit', (code) => setTimeout(() => (clearTimeout(timer), done({ code, text })), 300));
	});
}
const block = (language) => new RegExp(`\`\`\`${language}\\n([^\`]+)\n\`\`\``).exec(readme)[1];
const here = (command) => {
	if (!command.includes(RELEASE)) throw new Error(`No release address in: ${command}`);
	return command.replaceAll(RELEASE, local);
};
const shell = (command, program = 'powershell.exe') => (windows ? run(program, ['-NoProfile', '-Command', command]) : run('sh', ['-c', command]));
const tool = (name, ...args) => (windows ? run('cmd.exe', ['/d', '/s', '/c', `"${[name, ...args].join(' ')}"`], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true }) : run(name, args));
const closeBlockbench = async () => {
	if (windows) spawnSync('taskkill.exe', ['/IM', 'Blockbench.exe', '/T', '/F']);
	else spawnSync('pkill', ['-f', process.platform === 'darwin' ? 'Blockbench.app/Contents' : '/opt/Blockbench/blockbench']);
	await new Promise((done) => setTimeout(done, 2500));
};

/** What Codex itself says about its servers and skills, over the protocol its editor extensions use. */
async function askCodex() {
	const [file, args] = windows ? ['cmd.exe', ['/d', '/s', '/c', 'codex app-server']] : ['codex', ['app-server']];
	const mod = mkdtempSync(join(tmpdir(), 'mod-'));
	const child = spawn(file, args, { env, cwd: mod, stdio: ['pipe', 'pipe', 'ignore'] });
	const waiting = new Map();
	let next = 1;
	createInterface({ input: child.stdout }).on('line', (line) => {
		const message = JSON.parse(line);
		waiting.get(message.id)?.(message.result ?? message);
	});
	const ask = (method, params) => new Promise((done) => {
		const id = next++;
		waiting.set(id, done);
		setTimeout(() => done({}), 40_000).unref();
		child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
	});
	await ask('initialize', { clientInfo: { name: 'stranger', version: '1' } });
	child.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`);
	const skills = (await ask('skills/list', { cwds: [mod] })).data?.flatMap((entry) => entry.skills.map((skill) => skill.name)) ?? [];
	const mine = (await ask('mcpServerStatus/list', {})).data?.find((entry) => entry.name === 'blockbench-mcp');
	child.stdin.end();
	if (windows) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F']);
	else child.kill();
	return { skills, tools: Object.keys(mine?.tools ?? {}) };
}

async function installed(first) {
	check('Blockbench is connected', first.code === 0 && first.text.includes('Blockbench is connected'), first.text);
	check('Claude Code and Codex are set up', /Claude Code: (added|set up)/.test(first.text) && /Codex: (added|set up)/.test(first.text));
	check('nothing is marked X', !/^ {2}X/m.test(first.text));
	const claude = await tool('claude', 'mcp', 'list');
	check('Claude Code itself says connected', /blockbench-mcp:.*Connected/.test(claude.text), claude.text);
	check('Claude Code has the skill', existsSync(join(home, '.claude/skills/blockbench-modeling/SKILL.md')));
	const codex = await askCodex();
	check(`Codex itself lists the tools (${codex.tools.length})`, codex.tools.includes('bb_status') && codex.tools.includes('bb_build'), JSON.stringify(codex));
	check('Codex itself lists the skill', codex.skills.includes('blockbench-modeling'), JSON.stringify(codex.skills));
}
/** Unpacks the extension and starts it as Claude Desktop does, with a folder the user chose. */
async function desktop() {
	const file = readFileSync(join(app, 'Blockbench-MCP.mcpb'));
	const folder = mkdtempSync(join(tmpdir(), 'extension-'));
	for (let at = 0; file.readUInt32LE(at) === 0x04034b50; ) {
		const [size, name] = [file.readUInt32LE(at + 18), file.readUInt16LE(at + 26)];
		writeFileSync(join(folder, file.toString('utf8', at + 30, at + 30 + name)), file.subarray(at + 30 + name, at + 30 + name + size));
		at += 30 + name + size;
	}
	const { mcp_config } = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')).server;
	const child = spawn(process.execPath, mcp_config.args.map((arg) => arg.replace('${__dirname}', folder)), { cwd: tmpdir(), env: { ...env, BBMCP_ROOTS: folder }, stdio: ['pipe', 'pipe', 'inherit'] });
	const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const ask = async (id, method, params) => {
		child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
		return JSON.parse((await answers.next()).value).result;
	};
	await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desktop', version: '1' } });
	child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
	const { isError, content } = await ask(2, 'tools/call', { name: 'bb_status', arguments: {} });
	child.kill();
	return { fine: !isError, text: content?.[0]?.text };
}
async function gone(answer) {
	check('uninstall says so', answer.text.includes('Program and plugin removed'), answer.text);
	const claude = await tool('claude', 'mcp', 'list');
	const codex = await tool('codex', 'mcp', 'list');
	check('neither program knows the server any more', !/blockbench-mcp/.test(claude.text + codex.text), claude.text + codex.text);
	const left = [join(home, '.blockbench-mcp'), join(home, '.claude/skills/blockbench-modeling'), join(home, '.codex/skills/blockbench-modeling')].filter((path) => existsSync(path));
	check('no file is left', left.length === 0, left.join(', '));
}
const uninstall = async () => {
	await closeBlockbench();
	if (!windows) return shell(here(block('sh')).replace(/\| sh$/, '| sh -s uninstall'));
	// What Settings > Apps starts.
	const entry = spawnSync('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\BlockbenchMCP', '/v', 'UninstallString'], { encoding: 'utf8' }).stdout;
	const command = /REG_SZ\s+(.+?)\s*$/m.exec(entry)?.[1];
	check('Windows lists it under Settings > Apps', !!command, entry);
	return run('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { env: { ...env, BBMCP_NO_PAUSE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true });
};
const part = (title) => console.log(`\n== ${title}`);

// Both programs make their files at the first start. A person also says there that they trust the folder.
await tool('claude', 'mcp', 'list');
const settings = join(home, '.claude.json');
const claude = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {};
for (const folder of new Set([process.cwd(), process.cwd().replaceAll('\\', '/')])) (claude.projects ??= {})[folder] = { ...claude.projects[folder], hasTrustDialogAccepted: true };
writeFileSync(settings, JSON.stringify(claude));
mkdirSync(join(home, '.codex'), { recursive: true });
check('a clean machine', !existsSync(join(home, '.blockbench-mcp')));

part(`The line for ${windows ? 'Windows' : 'macOS and Linux'}`);
const line = here(block(windows ? 'powershell' : 'sh'));
console.log(line);
const first = await shell(line);
console.log(first.text);
await installed(first);

const extension = await desktop();
check('the extension for Claude Desktop reaches Blockbench', extension.fine, extension.text);

part('Update: the same line again, with Blockbench open');
const again = await shell(line);
check('nothing had to be closed', again.code === 0 && again.text.includes('Blockbench is open and connected'), again.text);
const update = windows
	? await run('cmd.exe', ['/d', '/s', '/c', `""${join(app, 'Update.cmd')}""`], { env: { ...env, BBMCP_NO_PAUSE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true })
	: await shell(line.replace(/\| sh$/, '| sh -s update'));
check('the update command works too', update.code === 0 && update.text.includes('is the newest'), update.text);

part('Check');
const doctor = windows
	? await run('cmd.exe', ['/d', '/s', '/c', `""${join(app, 'Check.cmd')}""`], { env: { ...env, BBMCP_NO_PAUSE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true })
	: await shell(line.replace(/\| sh$/, '| sh -s doctor'));
check('everything works', doctor.text.includes('Everything works.'), doctor.text);

part('Uninstall');
await gone(await uninstall());

if (windows) {
	part('The download, double-clicked');
	const name = /releases\/latest\/download\/(Install-[\w-]+\.cmd)/.exec(readme)[1];
	const file = join(mkdtempSync(join(tmpdir(), 'downloads-')), name);
	writeFileSync(file, Buffer.from(await (await fetch(`${local}/${name}`)).arrayBuffer()));
	await installed(await run('cmd.exe', ['/d', '/s', '/c', `""${file}""`], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true }));
	await gone(await uninstall());

	part('The line in PowerShell 7');
	const seven = await shell(line, 'pwsh.exe');
	check('Blockbench is connected', seven.code === 0 && seven.text.includes('Blockbench is connected'), seven.text);
	await gone(await uninstall());
} else {
	part('A computer without Node');
	const bare = mkdtempSync(join(tmpdir(), 'bin-'));
	for (const name of ['curl', 'tar', 'gzip', 'uname', 'mktemp', 'rm', 'mkdir', 'mv', 'sha256sum', 'shasum', 'perl', 'ps', 'sh', 'cat', 'env']) {
		const path = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
		if (path.startsWith('/')) spawnSync('ln', ['-s', path, join(bare, name)]);
	}
	if (process.platform === 'linux') spawnSync('ln', ['-s', '/opt/Blockbench/blockbench', join(bare, 'blockbench')]);
	const own = await run('/bin/sh', ['-c', line], { env: { ...env, PATH: bare }, stdio: ['ignore', 'pipe', 'pipe'] });
	check('it fetches its own', own.text.includes('Fetching a copy') && own.text.includes('Blockbench is connected') && own.code === 0, own.text);
	await gone(await uninstall());
}

part('Pages and files the README points to');
for (const [, name] of readme.matchAll(/releases\/latest\/download\/([\w.-]+)/g)) if (!existsSync(join(dist, name))) check(`${name} is in the release`, false);
for (const [, path] of readme.matchAll(/\]\((?!https?:)([^)]+)\)/g)) if (!existsSync(new URL(`../../../${path}`, import.meta.url))) check(`${path} exists`, false);
if (isPublic) {
	for (const name of ['Install-Blockbench-MCP.cmd', 'blockbench-mcp.mjs', 'install.ps1', 'install.sh', 'Blockbench-MCP.mcpb', 'SHA256SUMS.txt']) {
		const answer = await fetch(`${RELEASE}/${name}`);
		check(`${name} on GitHub is the tested one`, answer.ok && Buffer.from(await answer.arrayBuffer()).equals(readFileSync(join(dist, name))), `status ${answer.status}`);
	}
	for (const address of new Set([...readme.matchAll(/\]\((https:[^)]+)\)/g)].map((match) => match[1]))) {
		const answer = await fetch(address).catch((error) => ({ ok: false, status: error.message }));
		// blockbench.net draws its pages in the browser and answers 404 for every address but the first one.
		const drawn = answer.status === 404 && new URL(answer.url).host === 'blockbench.net' && (await answer.text()).includes('Blockbench');
		check(`${address} opens`, answer.ok || drawn, `status ${answer.status}`);
	}
} else check('fetched only release files', asked.every((url) => ['/install.ps1', '/install.sh', '/Install-Blockbench-MCP.cmd', '/blockbench-mcp.mjs'].includes(url)), asked.join(' '));

await closeBlockbench();
server.close();
console.log(problems ? `\n${problems} problems` : '\nThe README is true on this machine.');
process.exit(problems ? 1 : 0);
