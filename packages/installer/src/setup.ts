import { copyFileSync, existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { run, system } from './run.ts';
import { loadToken } from '../../server/core/config.ts';

export interface Env {
	[name: string]: string | undefined;
}
export interface Setup {
	/** Token and program. The server looks in the same place. */
	home: string;
	port: number;
	app: string;
	server: string;
	plugin: string;
	/** The weapon kit with its Python. The server looks for it beside itself. */
	kit: string;
	/** The installer itself, kept for later checks. */
	tool: string;
	/** The extension for Claude Desktop, to double-click. */
	desktop: string;
	/** The Node that runs the server. */
	node: string;
}

export function setupOf(env: Env, port: number, node = process.execPath): Setup {
	const home = env.BBMCP_HOME || join(homedir(), '.blockbench-mcp');
	const app = join(home, 'app');
	return { home, port, app, node, server: join(app, 'server.mjs'), plugin: join(app, 'blockbench_mcp.js'), kit: join(app, 'kit.pack'), tool: join(app, 'blockbench-mcp.mjs'), desktop: join(app, 'Blockbench-MCP.mcpb') };
}

/** Pairs the plugin with this machine's server: both marks appear exactly once in the built file. */
export function bake(plugin: string, token: string, port: number): string {
	for (const [mark, value] of [['__BBMCP_TOKEN__', token], ['__BBMCP_PORT__', String(port)]]) {
		if (plugin.split(mark).length !== 2) throw new Error(`${mark} must appear exactly once in the plugin.`);
		plugin = plugin.replace(mark, () => value);
	}
	return plugin;
}

export function writeProgram(setup: Setup, payload: { server: string; plugin: string; desktop: string; kit: string }, self: string, version: string): void {
	mkdirSync(setup.app, { recursive: true });
	writeFileSync(setup.server, payload.server);
	writeFileSync(setup.plugin, bake(payload.plugin, loadToken(setup.home), setup.port), { mode: 0o600 });
	writeFileSync(setup.desktop, Buffer.from(payload.desktop, 'base64'));
	writeFileSync(setup.kit, Buffer.from(payload.kit, 'base64'));
	if (self !== setup.tool) copyFileSync(self, setup.tool);
	if (process.platform !== 'win32') return;
	// Something to double-click later. %~dp0 is the folder of the script itself, so no path with letters cmd cannot read.
	// All on one line: the uninstaller deletes this file while it runs.
	const own = existsSync(join(setup.home, 'node', 'node.exe'));
	const node = own ? '"%~dp0..\\node\\node.exe"' : /^[\x20-\x24\x26-\x7e]+$/.test(setup.node) ? `"${setup.node}"` : 'node';
	// Node cannot delete itself while it runs, so the last bit is left to cmd.
	const rest = '(if not exist "%~dp0blockbench-mcp.mjs" rmdir /s /q "%~dp0..\\node" 2>nul)';
	for (const [name, command] of [['Check', 'doctor'], ['Update', 'update'], ['Uninstall', 'uninstall']]) {
		const line = [`${node} "%~dp0blockbench-mcp.mjs" ${command} %*`, ...(command === 'uninstall' ? [rest] : []), '(if not defined BBMCP_NO_PAUSE pause)', 'exit /b'].join(' & ');
		writeFileSync(join(setup.app, `${name}.cmd`), ['@echo off', 'title Blockbench MCP', line, ''].join('\r\n'));
	}
	// Shows up in Windows under Settings > Apps, where people look for a way to remove something.
	const uninstall = join(setup.app, 'Uninstall.cmd');
	const values = { DisplayName: 'Blockbench MCP', DisplayVersion: version, Publisher: 'Efkrdnz', InstallLocation: setup.app, UninstallString: `"${uninstall}"`, URLInfoAbout: 'https://github.com/Efkrdnz/Blockbench-MCP' };
	for (const [name, value] of Object.entries(values)) registry('add', APPS, '/v', name, '/t', 'REG_SZ', '/d', value, '/f');
	for (const name of ['NoModify', 'NoRepair']) registry('add', APPS, '/v', name, '/t', 'REG_DWORD', '/d', '1', '/f');
}

const APPS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\BlockbenchMCP';
const registry = (...args: string[]) => run(system('reg.exe'), args, process.env).ok;

/** Removes only what the installer wrote. Other files in the folder may be the user's. */
export function removeProgram(setup: Setup): string[] {
	const left: string[] = [];
	if (process.platform === 'win32') registry('delete', APPS, '/f');
	for (const path of [setup.app, join(setup.home, 'token'), join(setup.home, 'node')]) {
		try {
			rmSync(path, { recursive: true, force: true, maxRetries: 3 });
		} catch {
			// Windows does not delete a program that is running, like the Node that runs this.
			left.push(path);
		}
	}
	if (existsSync(setup.home) && !readdirSync(setup.home).length) rmdirSync(setup.home);
	return left;
}
