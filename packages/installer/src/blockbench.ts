import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { run, sleep, system, which } from './run.ts';
import type { Env } from './setup.ts';

export const OLDEST = '5.2.0';
export const PLUGIN = 'blockbench_mcp';

/** Extra start arguments, for tests and portable installations: a JSON list. */
const startArgs = (env: Env): string[] => (env.BBMCP_BLOCKBENCH_ARGS ? JSON.parse(env.BBMCP_BLOCKBENCH_ARGS) : []);

export function findBlockbench(env: Env): string | undefined {
	if (env.BBMCP_BLOCKBENCH) return existsSync(env.BBMCP_BLOCKBENCH) ? env.BBMCP_BLOCKBENCH : undefined;
	if (process.platform === 'win32') {
		const usual = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']].flatMap((folder) => (folder ? [join(folder, 'Blockbench', 'Blockbench.exe')] : []));
		return usual.find((file) => existsSync(file)) ?? registered(env);
	}
	const home = env.HOME ?? '';
	if (process.platform === 'darwin') return ['/Applications', join(home, 'Applications')].map((folder) => join(folder, 'Blockbench.app/Contents/MacOS/Blockbench')).find((file) => existsSync(file));
	const installed = which('blockbench', env, ['/opt/Blockbench']);
	// The menu starts the real file, a terminal the link to it.
	if (installed) return realpathSync(installed);
	return ['Applications', 'Downloads', 'Desktop', '.local/bin', ''].flatMap((folder) => images(join(home, folder)))[0];
}
/** The newest AppImage in a folder. */
function images(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder).filter((name) => /^blockbench.*\.appimage$/i.test(name)).sort().reverse().map((name) => join(folder, name));
}
/** Where its own installer says it is, for another drive or folder. */
function registered(env: Env): string | undefined {
	for (const root of ['HKCU', 'HKLM']) {
		const { text } = run(system('reg.exe'), ['query', `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, '/s', '/v', 'DisplayIcon'], env);
		const file = [...text.matchAll(/REG_SZ\s+"?(.+?\\Blockbench\.exe)"?(?:,\d+)?\s*$/gim)].map((match) => match[1]).find((path) => existsSync(path));
		if (file) return file;
	}
	return undefined;
}

export function isRunning(binary: string, env: Env): boolean {
	if (process.platform === 'win32') return /"Blockbench\.exe"/i.test(run(system('tasklist.exe'), ['/FI', 'IMAGENAME eq Blockbench.exe', '/NH', '/FO', 'CSV'], env).text);
	// One Blockbench per data folder can run.
	const data = startArgs(env)[startArgs(env).indexOf('--userData') + 1];
	// Without a UTF-8 locale ps writes ? for letters like é.
	const { stdout } = spawnSync('ps', ['-Ao', 'args'], { encoding: 'utf8', env: { ...env, LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' } as NodeJS.ProcessEnv });
	// An AppImage runs from a folder it mounts for itself.
	const runs = (line: string) => line.startsWith(binary) || (/\.appimage$/i.test(binary) && /^\/tmp\/\.mount_\S+\/blockbench( |$)/i.test(line));
	return stdout.split('\n').some((line) => runs(line) && !line.includes('--type=') && (!data || line.includes(data)));
}

export function start(binary: string, env: Env, args: string[] = []): ChildProcess {
	const clean: Env = { ...env };
	// Set by editors and AI programs that are Electron themselves; Blockbench would start as a bare Node.
	for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'BBMCP_SELF']) delete clean[name];
	const child = spawn(binary, [...startArgs(env), ...args], { env: clean as NodeJS.ProcessEnv, detached: true, stdio: 'ignore' });
	child.on('error', () => {});
	child.unref();
	return child;
}

export interface PluginResult {
	version: string;
	/** Too old for the plugin: nothing was changed. */
	old?: boolean;
	geckolib: 'already there' | 'added' | 'skipped' | string;
}

/**
 * Blockbench has no command for adding a plugin and keeps its list in its own storage. So it is started once with a
 * debugging port on this machine only, told to load the file the way its menu does, and closed again.
 */
export async function installPlugin(binary: string, file: string, env: Env, options: { geckolib: boolean }): Promise<PluginResult> {
	const port = await freePort();
	const child = start(binary, env, [`--remote-debugging-port=${port}`]);
	const page = await attach(port, child);
	try {
		await until(() => page.eval(`document.readyState === 'complete' && typeof BBPlugin === 'function' && typeof MediaPreview === 'object' && !!MediaPreview`).catch(() => false), 60_000, 'Blockbench started but did not finish loading.');
		const version = (await page.eval('Blockbench.version')) as string;
		if (older(version, OLDEST)) return { version, old: true, geckolib: 'skipped' };
		const loaded = await page.eval(addPlugin, file, PLUGIN);
		if (loaded !== 'ok') throw new Error(`Blockbench did not take the plugin: ${loaded}`);
		const geckolib = options.geckolib ? ((await page.eval(addGeckolib)) as string) : 'skipped';
		// Its storage reaches the disk a moment later.
		await sleep(500);
		return { version, geckolib };
	} finally {
		await page.closeBrowser();
		await until(() => !isRunning(binary, env), 15_000, 'Blockbench did not close again. Close it by hand.');
	}
}

/* These two run inside Blockbench. */
declare const Plugins: any, BBPlugin: any, Formats: any;
async function addPlugin(path: string, id: string): Promise<string> {
	const known = Plugins.all.find((plugin: any) => plugin.id === id && plugin.installed);
	if (known && known.source === 'file' && known.path === path) {
		if (known.disabled) known.toggleDisabled();
	} else {
		if (known) known.uninstall();
		// `false`: no confirmation box.
		await new BBPlugin().loadFromFile({ path, name: path, content: '' }, false);
	}
	if (!(window as any).__bbmcp) return 'it did not start';
	const saved = JSON.parse(localStorage.getItem('StateMemory.installed_plugins') ?? '[]');
	return saved.some((entry: any) => entry.id === id && entry.path === path && !entry.disabled) ? 'ok' : 'it is not in the list of installed plugins';
}
async function addGeckolib(): Promise<string> {
	if (Formats.geckolib_model) return 'already there';
	const wait = (promise: Promise<unknown>, ms: number) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);
	await wait(Promise.resolve(Plugins.loading_promise).catch(() => {}), 15_000);
	const plugin = Plugins.all.find((entry: any) => entry.id === 'geckolib' && entry.source === 'store');
	if (!plugin) return 'the plugin store could not be reached';
	if (plugin.isInstallable() !== true) return `${plugin.isInstallable()}`;
	await wait(plugin.install(), 40_000);
	return Formats.geckolib_model ? 'added' : 'its download did not finish';
}

export function older(version: string, than: string): boolean {
	const [a, b] = [version, than].map((text) => text.split(/[.-]/).map((part) => Number.parseInt(part) || 0));
	for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
	return false;
}

async function until(test: () => unknown, ms: number, problem: string): Promise<void> {
	const end = Date.now() + ms;
	while (!(await test())) {
		if (Date.now() > end) throw new Error(problem);
		await sleep(200);
	}
}
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.on('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});
}

/** The few words of the Chrome DevTools protocol this needs. */
async function attach(port: number, child: ChildProcess) {
	let address: string | undefined, browser: string | undefined;
	await until(async () => {
		if (child.exitCode !== null && child.exitCode !== 0) throw new Error(`Blockbench ended with code ${child.exitCode}.`);
		try {
			const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}/json/${path}`)).json() as any;
			address = (await get('list')).find((target: any) => target.type === 'page' && target.url.includes('index.html'))?.webSocketDebuggerUrl;
			browser = (await get('version')).webSocketDebuggerUrl;
		} catch {
			// not up yet
		}
		return address && browser;
	}, 60_000, 'Blockbench did not start, or another Blockbench is already open.');
	const page = await dial(address!), whole = await dial(browser!);
	return {
		async eval(code: string | ((...args: any[]) => unknown), ...args: unknown[]): Promise<unknown> {
			const expression = typeof code === 'function' ? `(${code})(...${JSON.stringify(args)})` : code;
			const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
			if (exceptionDetails) throw new Error(`In Blockbench: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
			return result.value;
		},
		closeBrowser: () => whole('Browser.close').catch(() => {}),
	};
}
async function dial(address: string) {
	const socket = new WebSocket(address);
	await new Promise<void>((resolve, reject) => socket.once('open', resolve).once('error', reject));
	const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
	let next = 1;
	socket.on('message', (data) => {
		const message = JSON.parse(data.toString());
		const waiting = pending.get(message.id);
		pending.delete(message.id);
		if (message.error) waiting?.reject(new Error(message.error.message));
		else waiting?.resolve(message.result);
	});
	socket.on('error', () => {});
	socket.on('close', () => {
		for (const { reject } of pending.values()) reject(new Error('Blockbench closed.'));
		pending.clear();
	});
	return (method: string, params: object = {}): Promise<any> => new Promise((resolve, reject) => {
		if (socket.readyState !== WebSocket.OPEN) return reject(new Error('Blockbench closed.'));
		const id = next++;
		pending.set(id, { resolve, reject });
		socket.send(JSON.stringify({ id, method, params }));
	});
}
