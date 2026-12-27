import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';
import { findBlockbench } from '../src/blockbench.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
describe.runIf(process.platform === 'win32')('debug', () => {
	test('x', async () => {
		const root = mkdtempSync(join(tmpdir(), 'bbdbg-'));
		const setup = join(root, 's.exe');
		execFileSync('curl.exe', ['-fsSL', '-o', setup, 'https://github.com/JannisX11/blockbench/releases/download/v5.2.4/Blockbench_x64_5.2.4.exe']);
		execFileSync(setup, ['/S'], { timeout: 120_000 });
		const bb = findBlockbench(process.env)!;
		mkdirSync(join(root, 'home'));
		for (const [name, env, args] of [
			['plain', process.env, []],
			['home', { ...process.env, USERPROFILE: join(root, 'home') }, []],
			['nogpu', process.env, ['--disable-gpu']],
		] as [string, NodeJS.ProcessEnv, string[]][]) {
			let out = '';
			const child = spawn(bb, [`--remote-debugging-port=45${100 + name.length}`, '--enable-logging', ...args], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
			child.stdout.on('data', (d) => (out += d));
			child.stderr.on('data', (d) => (out += d));
			child.on('error', (e) => (out += `ERR ${e}`));
			for (let i = 0; i < 8; i++) {
				await sleep(2500);
				const list = await fetch(`http://127.0.0.1:45${100 + name.length}/json/list`).then((r) => r.text(), (e) => `${e} ${e.cause}`);
				console.log(name, i, child.exitCode, list.replace(/\s+/g, ' ').slice(0, 400));
				if (list.includes('index.html')) break;
			}
			console.log(name, 'OUT', out.slice(0, 1500), spawnSync('tasklist.exe', ['/FI', 'IMAGENAME eq Blockbench.exe'], { encoding: 'utf8' }).stdout);
			spawnSync('taskkill.exe', ['/IM', 'Blockbench.exe', '/T', '/F']);
			await sleep(1500);
		}
		const data = join(process.env.APPDATA!, 'Blockbench');
		console.log(existsSync(data) && readdirSync(data));
	}, 200_000);
});
void readFileSync;
