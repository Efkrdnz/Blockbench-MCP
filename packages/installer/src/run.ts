import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Env } from './setup.ts';

export interface Ran {
	ok: boolean;
	text: string;
}

/** First match in PATH, then in the places the programs' own installers use. */
export function which(name: string, env: Env, more: string[] = []): string | undefined {
	const windows = process.platform === 'win32';
	const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name];
	const folders = [...(env.PATH ?? env.Path ?? '').split(delimiter), ...more].filter(Boolean);
	return folders.flatMap((folder) => names.map((file) => join(folder, file))).find((file) => existsSync(file));
}

/** Windows' own programs by their full path, so that nothing else in PATH answers to the name. */
export const system = (name: string) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name);

/** Runs a program. npm's `.cmd` files need cmd.exe, which wants the whole line in one more pair of quotes. */
export function run(file: string, args: string[], env: Env, timeout = 60_000): Ran {
	const options = { env: env as NodeJS.ProcessEnv, timeout, encoding: 'utf8' as const, windowsHide: true };
	const done = /\.(cmd|bat)$/i.test(file)
		? spawnSync(system('cmd.exe'), ['/d', '/s', '/c', `"${[file, ...args].map((part) => `"${part}"`).join(' ')}"`], { ...options, windowsVerbatimArguments: true })
		: spawnSync(file, args, options);
	return { ok: done.status === 0, text: [done.stdout, done.stderr, done.error?.message].filter(Boolean).join('\n').trim() };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
