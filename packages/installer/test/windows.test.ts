import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { buildInstaller } from '../build.mjs';
import { findBlockbench } from '../src/blockbench.ts';

// The double-click file against the real Blockbench for Windows. Only on GitHub's throw-away machines, because it
// installs Blockbench there.
const BLOCKBENCH = {
	url: 'https://github.com/JannisX11/blockbench/releases/download/v5.2.4/Blockbench_x64_5.2.4.exe',
	// From the release's own latest.yml.
	sha512: '4kFrVFeCzK7n4SNV1L7/5+tjOjh8t8hwMKNj2FtDZCoZXB1EHR478BjqnmqTlV18SqEyyLaNh2AOdcqI61uBpw==',
};
const close = () => spawnSync('taskkill.exe', ['/IM', 'Blockbench.exe', '/T', '/F']);
afterAll(() => {
	if (process.platform === 'win32' && process.env.GITHUB_ACTIONS) close();
});

describe.runIf(process.platform === 'win32' && process.env.GITHUB_ACTIONS)('on a real Windows', () => {
	test('one file, started once', async () => {
		const root = mkdtempSync(join(tmpdir(), 'bbmcp-'));
		const home = join(root, 'Işık & Öğün');
		mkdirSync(home);
		const setup = join(root, 'blockbench-setup.exe');
		execFileSync('curl.exe', ['-fsSL', '--retry', '3', '-o', setup, BLOCKBENCH.url]);
		expect(createHash('sha512').update(readFileSync(setup)).digest('base64')).toBe(BLOCKBENCH.sha512);
		execFileSync(setup, ['/S'], { timeout: 120_000 });
		console.log('Blockbench is in', findBlockbench(process.env));
		expect(findBlockbench(process.env)).toMatch(/Blockbench\.exe$/);

		const file = join(home, 'Install-Blockbench-MCP.cmd');
		copyFileSync((await buildInstaller(join(root, 'dist'))).windows, file);
		writeFileSync(join(home, '.claude.json'), '{}');
		// Not USERPROFILE: Blockbench itself does not start when that folder is not the account's own.
		const env = { ...process.env, BBMCP_HOME: join(home, '.blockbench-mcp'), CLAUDE_CONFIG_DIR: home, BBMCP_NO_PAUSE: '1' };
		const cmd = (path: string, args: string[], more: NodeJS.ProcessEnv = {}) => {
			const line = `""${path}" ${args.join(' ')}"`;
			const { status, stdout, stderr } = spawnSync('cmd.exe', ['/d', '/s', '/c', line], { env: { ...env, ...more }, encoding: 'utf8', timeout: 170_000, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true });
			console.log(stdout + stderr);
			return { status, text: stdout + stderr };
		};

		const first = cmd(file, ['--yes']);
		expect(first.text).toContain('Plugin added to Blockbench 5.2.4');
		expect(first.text).toContain('GeckoLib plugin added');
		expect(first.text).toContain('Claude Code: added');
		expect(first.text).toContain('Blockbench is connected');
		expect(first.status).toBe(0);

		const app = join(home, '.blockbench-mcp', 'app');
		expect(cmd(join(app, 'Check.cmd'), []).text).toContain('Everything works.');

		// A computer without Node: the file fetches its own copy.
		close();
		const system = process.env.SystemRoot!;
		const bare = [join(system, 'System32'), join(system, 'System32', 'WindowsPowerShell', 'v1.0')].join(';');
		const second = cmd(file, ['--yes'], { PATH: bare, Path: bare });
		expect(second.text).toContain('Node.js 20 or newer was not found');
		expect(second.text).toContain('Blockbench is connected');
		expect(second.status).toBe(0);
		const own = join(home, '.blockbench-mcp', 'node', 'node.exe');
		expect(existsSync(own)).toBe(true);
		expect(JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers['blockbench-mcp'].command.toLowerCase()).toBe(own.toLowerCase());

		close();
		const gone = cmd(join(app, 'Uninstall.cmd'), []);
		expect(gone.text).toContain('Program and plugin removed');
		expect(existsSync(app)).toBe(false);
	}, 400_000);
});
