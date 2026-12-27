// Starts a real, isolated Blockbench on an invisible screen.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bakePlugin, installBlockbench, installGeckolib } from './install.mjs';
import { connect, sleep } from './cdp.mjs';

export function freePort() {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.on('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

/** Own virtual screen. Falls back to Electron's headless mode where Xvfb is not installed. */
async function startScreen() {
	const child = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
	const display = await new Promise((resolve) => {
		child.on('error', () => resolve(null));
		child.on('exit', () => resolve(null));
		child.stdio[3].on('data', (data) => resolve(`:${data.toString().trim()}`));
	});
	return { child, display };
}

/**
 * @param {{ plugin: string, geckolib?: boolean, hubPort?: number, token?: string }} options
 * @returns {Promise<{ debugPort: number, hubPort: number, token: string, home: string, pid: number, stop(): Promise<void>, log(): string }>}
 */
export async function launchBlockbench({ plugin, geckolib = true, hubPort, token = randomBytes(12).toString('hex') }) {
	const binary = installBlockbench();
	const gecko = geckolib ? installGeckolib() : null;
	const home = mkdtempSync(join(tmpdir(), 'bbmcp-'));
	const debugPort = await freePort();
	hubPort ??= await freePort();
	const baked = bakePlugin(plugin, join(home, 'plugin'), { token, port: hubPort });

	const screen = await startScreen();
	const args = ['--userData', join(home, 'user-data'), `--remote-debugging-port=${debugPort}`, '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'];
	// Chromium's sandbox needs either a normal user with namespaces or a setuid helper; test machines often have neither.
	args.push('--no-sandbox');
	if (!screen.display) args.push('--ozone-platform=headless');
	const env = { ...process.env };
	if (screen.display) env.DISPLAY = screen.display;
	delete env.NODE_OPTIONS;
	delete env.WAYLAND_DISPLAY;
	const logFile = join(home, 'blockbench.log');
	const log = openSync(logFile, 'w');
	const child = spawn(binary, args, { env, stdio: ['ignore', log, log], detached: true });
	const readLog = () => readFileSync(logFile, 'utf8');

	const stop = async () => {
		for (const signal of ['SIGTERM', 'SIGKILL']) {
			try {
				process.kill(-child.pid, signal);
			} catch {
				break;
			}
			for (let i = 0; i < 20 && child.exitCode === null && child.signalCode === null; i++) await sleep(100);
		}
		screen.child.kill();
		rmSync(home, { recursive: true, force: true, maxRetries: 3 });
	};

	try {
		const session = await connect(debugPort);
		const until = Date.now() + 60_000;
		while (!(await session.eval(`document.readyState === 'complete' && typeof BBPlugin === 'function' && typeof MediaPreview === 'object' && !!MediaPreview`).catch(() => false))) {
			if (Date.now() > until) throw new Error('Blockbench started but never finished loading');
			await sleep(200);
		}
		for (const path of [gecko, baked].filter(Boolean)) {
			// `false` means "not the first installation": no confirmation box.
			await session.eval(async (file) => {
				await new BBPlugin().loadFromFile({ path: file, name: file, content: '' }, false);
			}, path);
		}
		const missing = await session.eval((wantGecko) => [window.__bbmcp ? '' : 'our plugin', wantGecko && !Formats.geckolib_model ? 'the GeckoLib plugin' : ''].filter(Boolean).join(' and '), !!gecko);
		if (missing) throw new Error(`Blockbench runs, but ${missing} did not load: ${session.errors.join('\n')}`);
		session.close();
	} catch (error) {
		const text = readLog();
		await stop();
		throw new Error(`${error.message}\n--- Blockbench log ---\n${text.slice(-3000)}`);
	}
	return { debugPort, hubPort, token, home, pid: child.pid, stop, log: readLog };
}
