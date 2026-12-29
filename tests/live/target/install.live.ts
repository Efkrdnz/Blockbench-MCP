import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildInstaller } from '../../../packages/installer/build.mjs';
import { connect } from '../harness/cdp.mjs';
import { installBlockbench } from '../harness/install.mjs';
import { freePort } from '../harness/launch.mjs';

// The whole installer against a real Blockbench, in a home folder of its own.
const root = mkdtempSync(join(tmpdir(), 'bbmcp install é '));
const home = join(root, 'home');
const app = join(home, '.blockbench-mcp', 'app');
let env: Record<string, string>, program: string, screen: ChildProcess;

beforeAll(async () => {
	program = (await buildInstaller(join(root, 'dist'))).any;
	screen = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
	const display = await new Promise<string>((resolve) => screen.stdio[3]!.on('data', (data) => resolve(`:${data.toString().trim()}`)));
	mkdirSync(join(home, 'bin'), { recursive: true });
	// Stands in for Codex and writes what the real one writes.
	const codex = join(home, 'bin', 'codex');
	writeFileSync(codex, `#!/bin/sh
mkdir -p "$HOME/.codex"
if [ "$2" = remove ]; then : > "$HOME/.codex/config.toml"; exit 0; fi
name="$3"
while [ "$1" != -- ]; do shift; done
printf '[mcp_servers.%s]\\ncommand = "%s"\\nargs = ["%s"]\\n' "$name" "$2" "$3" > "$HOME/.codex/config.toml"
`);
	chmodSync(codex, 0o755);
	writeFileSync(join(home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { type: 'stdio', command: 'x', args: [] } } }));
	env = {
		HOME: home,
		// Without it Chromium on Linux cannot keep its storage in a folder with letters like é.
		LC_ALL: 'C.UTF-8',
		PATH: `${join(home, 'bin')}:/usr/bin:/bin`,
		DISPLAY: display,
		BBMCP_PORT: String(await freePort()),
		BBMCP_BLOCKBENCH: installBlockbench(),
		BBMCP_BLOCKBENCH_ARGS: JSON.stringify(['--userData', join(root, 'user data'), '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage']),
	};
});
afterAll(async () => {
	await stopBlockbench();
	screen?.kill();
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** Only the one of this test: its data folder is in the command line. Returns when it is really gone. */
async function stopBlockbench() {
	for (let i = 0; i < 60; i++) {
		const lines = execFileSync('ps', ['-Ao', 'pid,args'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C.UTF-8' } }).split('\n').filter((line) => line.includes(join(root, 'user data')));
		if (!lines.length) return;
		for (const line of lines) {
			try {
				process.kill(Number.parseInt(line), i < 30 ? 'SIGTERM' : 'SIGKILL');
			} catch {
				// a child that ended with its parent
			}
		}
		await wait(200);
	}
	throw new Error('Blockbench does not stop');
}
function cli(file: string, ...args: string[]): { code: number | null; text: string } {
	try {
		return { code: 0, text: execFileSync(process.execPath, [file, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 }) };
	} catch (error) {
		const { status, stdout, stderr } = error as { status: number | null; stdout: string; stderr: string };
		return { code: status, text: `${stdout}${stderr}` };
	}
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('install, repeat, check, repair, remove', async () => {
	const first = cli(program, 'install', '--yes');
	expect(first.text).not.toMatch(/^ {2}X/m);
	expect(first.text).toContain('Plugin added to Blockbench 5.2.4');
	expect(first.text).toContain('Claude Code: added');
	expect(first.text).toContain('Codex: added');
	// Blockbench was closed and opened again in between: the plugin is there to stay.
	expect(first.text).toContain('Blockbench is connected');
	expect(first.code).toBe(0);
	const claude = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'));
	expect(claude).toMatchObject({ theme: 'dark', mcpServers: { other: { command: 'x' }, 'blockbench-mcp': { command: process.execPath, args: [join(app, 'server.mjs')] } } });

	// Again, with Blockbench open and connected: nothing to close, nothing added twice.
	const second = cli(program, '--yes');
	expect(second.text).toContain('Blockbench is open and connected');
	expect(second.text).toContain('Claude Code: set up');
	expect(second.code).toBe(0);

	const kept = join(app, 'blockbench-mcp.mjs');
	const fine = cli(kept, 'doctor');
	expect(fine.text).toContain('Everything works.');
	expect(fine.code).toBe(0);

	// Things that go wrong are found and named, and installing again repairs them.
	await stopBlockbench();
	writeFileSync(join(home, '.blockbench-mcp', 'token'), 'another\n');
	const broken = cli(kept, 'doctor');
	expect(broken.text).toContain('The plugin does not belong to this server.');
	expect(broken.text).toContain('No connection to Blockbench');
	expect(broken.code).toBe(1);
	const repaired = cli(kept, 'install', '--yes');
	expect(repaired.text).toContain('Blockbench is connected');
	expect(repaired.code).toBe(0);

	await stopBlockbench();
	const gone = cli(kept, 'uninstall', '--yes');
	expect(gone.code).toBe(0);
	expect(existsSync(join(home, '.blockbench-mcp'))).toBe(false);
	expect(JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers).toEqual({ other: { type: 'stdio', command: 'x', args: [] } });
	expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toBe('');

	// Blockbench takes the missing plugin off its list by itself, without a word to the user.
	const port = await freePort();
	const child = spawn(env.BBMCP_BLOCKBENCH, [...JSON.parse(env.BBMCP_BLOCKBENCH_ARGS), `--remote-debugging-port=${port}`], { env, stdio: 'ignore', detached: true });
	const page = await connect(port);
	const list = () => page.eval(() => localStorage.getItem('StateMemory.installed_plugins') ?? '[]');
	for (let i = 0; i < 50 && (await list()).includes('blockbench_mcp'); i++) await wait(300);
	expect(await list()).not.toContain('blockbench_mcp');
	expect(page.dialogs).toEqual([]);
	page.close();
	child.unref();
	await stopBlockbench();
}, 240_000);

test('an open Blockbench without the plugin is not closed under the user', async () => {
	const child = spawn(env.BBMCP_BLOCKBENCH, JSON.parse(env.BBMCP_BLOCKBENCH_ARGS), { env, stdio: 'ignore', detached: true });
	await wait(4000);
	const answer = cli(program, '--yes');
	expect(answer.text).toContain('Save your work, close Blockbench and run this again');
	expect(answer.code).toBe(1);
	expect(child.exitCode).toBe(null);
	await stopBlockbench();
}, 60_000);
