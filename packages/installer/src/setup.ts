import { copyFileSync, existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
	/** The installer itself, kept for later checks. */
	tool: string;
	/** The Node that runs the server. */
	node: string;
}

export function setupOf(env: Env, port: number, node = process.execPath): Setup {
	const home = env.BBMCP_HOME || join(homedir(), '.blockbench-mcp');
	const app = join(home, 'app');
	return { home, port, app, node, server: join(app, 'server.mjs'), plugin: join(app, 'blockbench_mcp.js'), tool: join(app, 'blockbench-mcp.mjs') };
}

/** Pairs the plugin with this machine's server: both marks appear exactly once in the built file. */
export function bake(plugin: string, token: string, port: number): string {
	for (const [mark, value] of [['__BBMCP_TOKEN__', token], ['__BBMCP_PORT__', String(port)]]) {
		if (plugin.split(mark).length !== 2) throw new Error(`${mark} must appear exactly once in the plugin.`);
		plugin = plugin.replace(mark, () => value);
	}
	return plugin;
}

export function writeProgram(setup: Setup, payload: { server: string; plugin: string }, self: string): void {
	mkdirSync(setup.app, { recursive: true });
	writeFileSync(setup.server, payload.server);
	writeFileSync(setup.plugin, bake(payload.plugin, loadToken(setup.home), setup.port), { mode: 0o600 });
	if (self !== setup.tool) copyFileSync(self, setup.tool);
	if (process.platform !== 'win32') return;
	// Something to double-click later. %~dp0 is the folder of the script itself, so no path with letters cmd cannot read.
	// All on one line: the uninstaller deletes this file while it runs.
	const node = existsSync(join(setup.home, 'node', 'node.exe')) ? '"%~dp0..\\node\\node.exe"' : 'node';
	for (const [name, command] of [['Check', 'doctor'], ['Uninstall', 'uninstall']]) {
		writeFileSync(join(setup.app, `${name}.cmd`), ['@echo off', 'title Blockbench MCP', `${node} "%~dp0blockbench-mcp.mjs" ${command} & pause & exit /b`, ''].join('\r\n'));
	}
}

/** Removes only what the installer wrote. Other files in the folder may be the user's. */
export function removeProgram(setup: Setup): string[] {
	const left: string[] = [];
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
