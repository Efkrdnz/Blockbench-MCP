import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { run, which } from './run.ts';
import type { Env, Setup } from './setup.ts';

/** Under this name the tools appear in an AI program. */
export const NAME = 'blockbench-mcp';

export interface ClientState {
	client: string;
	state: 'added' | 'already there' | 'removed' | 'missing' | 'failed';
	note?: string;
}
interface Entry {
	command?: string;
	args?: string[];
	env?: Record<string, string>;
}

const homeOf = (env: Env) => (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
const claudeFile = (env: Env) => (env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homeOf(env), '.claude.json'));
const claudeProgram = (env: Env) => which('claude', env, [join(homeOf(env), '.local', 'bin'), env.APPDATA ? join(env.APPDATA, 'npm') : '']);
const codexFile = (env: Env) => join(env.CODEX_HOME || join(homeOf(env), '.codex'), 'config.toml');
const codexProgram = (env: Env) => which('codex', env, [env.APPDATA ? join(env.APPDATA, 'npm') : '']);

/** What a program needs besides the command: only settings that differ from the defaults. */
const extra = (env: Env) => Object.fromEntries(['BBMCP_HOME', 'BBMCP_PORT'].flatMap((name) => (env[name] ? [[name, env[name]!]] : [])));

function claudeServers(env: Env): Record<string, Entry> {
	const file = claudeFile(env);
	if (!existsSync(file)) return {};
	return (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, Entry> }).mcpServers ?? {};
}
const fits = (entry: Entry | undefined, setup: Setup) => entry?.command === setup.node && entry.args?.length === 1 && entry.args[0] === setup.server;
const others = (names: string[]) => names.filter((name) => /blockbench/i.test(name) && name !== NAME);

export function checkClaude(setup: Setup, env: Env): ClientState | null {
	if (!claudeProgram(env) && !existsSync(claudeFile(env))) return null;
	try {
		const servers = claudeServers(env);
		const rival = others(Object.keys(servers));
		const note = rival.length ? `Another Blockbench server is set up too (${rival.join(', ')}). With both, the AI may mix up the tools. To remove it: claude mcp remove ${rival[0]}` : undefined;
		return { client: 'Claude Code', state: fits(servers[NAME], setup) ? 'already there' : 'missing', note };
	} catch (error) {
		return { client: 'Claude Code', state: 'failed', note: `${claudeFile(env)} cannot be read: ${(error as Error).message}` };
	}
}

export function addToClaude(setup: Setup, env: Env): ClientState | null {
	const before = checkClaude(setup, env);
	if (!before || before.state !== 'missing') return before;
	const old = claudeServers(env)[NAME];
	// Settings the user added by hand survive an update.
	const settings = { ...old?.env, ...extra(env) };
	const program = claudeProgram(env);
	if (program) {
		if (old) run(program, ['mcp', 'remove', '--scope', 'user', NAME], env);
		const flags = Object.entries(settings).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
		const { ok, text } = run(program, ['mcp', 'add', '--scope', 'user', NAME, ...flags, '--', setup.node, setup.server], env);
		if (ok && checkClaude(setup, env)?.state === 'already there') return { ...before, state: 'added' };
		if (!existsSync(claudeFile(env))) return { ...before, state: 'failed', note: text };
	}
	// The desktop app brings Claude Code without the command. Both read this file.
	const file = claudeFile(env);
	const all = JSON.parse(readFileSync(file, 'utf8'));
	all.mcpServers = { ...all.mcpServers, [NAME]: { type: 'stdio', command: setup.node, args: [setup.server], env: settings } };
	save(file, `${JSON.stringify(all, null, 2)}\n`);
	return { ...before, state: 'added' };
}

export function checkCodex(setup: Setup, env: Env): ClientState | null {
	const file = codexFile(env);
	if (!codexProgram(env) && !existsSync(file)) return null;
	const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
	const names = [...text.matchAll(/^\s*\[mcp_servers\.(?:"([^"]+)"|([\w-]+))\]/gm)].map((match) => match[1] ?? match[2]);
	const rival = others(names);
	// TOML may hold a Windows path as 'C:\x' or "C:\\x".
	const there = names.includes(NAME) && text.replaceAll('\\\\', '\\').includes(setup.server) && text.replaceAll('\\\\', '\\').includes(setup.node);
	return { client: 'Codex', state: there ? 'already there' : 'missing', note: rival.length ? `Another Blockbench server is set up too (${rival.join(', ')}). To remove it: codex mcp remove ${rival[0]}` : undefined };
}

export function addToCodex(setup: Setup, env: Env): ClientState | null {
	const before = checkCodex(setup, env);
	if (!before || before.state !== 'missing') return before;
	const program = codexProgram(env);
	if (program) {
		const settings = Object.entries(extra(env)).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
		run(program, ['mcp', 'add', NAME, ...settings, '--', setup.node, setup.server], env);
		if (checkCodex(setup, env)?.state === 'already there') return { ...before, state: 'added' };
	}
	// The Codex app and the editor extension come without the command. All of them read this file.
	const file = codexFile(env);
	const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
	const settings = Object.entries(extra(env)).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
	const block = [`[mcp_servers.${NAME}]`, `command = ${JSON.stringify(setup.node)}`, `args = [${JSON.stringify(setup.server)}]`, ...(settings.length ? ['', `[mcp_servers.${NAME}.env]`, ...settings] : [])];
	mkdirSync(dirname(file), { recursive: true });
	save(file, `${[withoutUs(text).trimEnd(), block.join('\n')].filter(Boolean).join('\n\n')}\n`);
	return { ...before, state: 'added' };
}
/** The Codex settings without our tables. Everything else stays letter for letter. */
function withoutUs(text: string): string {
	let ours = false;
	return text.split('\n').filter((line) => {
		const table = /^\s*\[+\s*([^\]]+?)\s*\]/.exec(line)?.[1].replaceAll('"', '');
		if (table !== undefined) ours = table === `mcp_servers.${NAME}` || table.startsWith(`mcp_servers.${NAME}.`);
		return !ours;
	}).join('\n');
}

export function removeFromClients(setup: Setup, env: Env): ClientState[] {
	const out: ClientState[] = [];
	if (existsSync(claudeFile(env)) && claudeServers(env)[NAME]) {
		const program = claudeProgram(env);
		if (program) run(program, ['mcp', 'remove', '--scope', 'user', NAME], env);
		if (claudeServers(env)[NAME]) {
			const all = JSON.parse(readFileSync(claudeFile(env), 'utf8'));
			delete all.mcpServers[NAME];
			save(claudeFile(env), `${JSON.stringify(all, null, 2)}\n`);
		}
		out.push({ client: 'Claude Code', state: 'removed' });
	}
	if (existsSync(codexFile(env)) && new RegExp(`^\\s*\\[mcp_servers\\."?${NAME}"?\\]`, 'm').test(readFileSync(codexFile(env), 'utf8'))) {
		const program = codexProgram(env);
		if (program) run(program, ['mcp', 'remove', NAME], env);
		const text = readFileSync(codexFile(env), 'utf8');
		if (withoutUs(text) !== text) save(codexFile(env), withoutUs(text));
		out.push({ client: 'Codex', state: 'removed' });
	}
	return out;
}

const SKILL = 'blockbench-modeling';
/** Where each program looks for the user's own skills. Only for programs that are there. */
const skillFolders = (env: Env) => [
	...(claudeProgram(env) || existsSync(claudeFile(env)) ? [join(env.CLAUDE_CONFIG_DIR || join(homeOf(env), '.claude'), 'skills', SKILL)] : []),
	...(codexProgram(env) || existsSync(codexFile(env)) ? [join(dirname(codexFile(env)), 'skills', SKILL)] : []),
];
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const skillMark = (setup: Setup) => join(setup.app, 'skill.sha256');
const known = (setup: Setup) => (existsSync(skillMark(setup)) ? readFileSync(skillMark(setup), 'utf8') : '');

/** The working method for the AI. A copy the user rewrote is kept beside the new one. */
export function writeSkill(setup: Setup, env: Env, skill: string): { kept: string[] } {
	const kept: string[] = [];
	for (const folder of skillFolders(env)) {
		const file = join(folder, 'SKILL.md');
		const old = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
		if (old === skill) continue;
		if (old !== undefined && digest(old) !== known(setup)) {
			copyFileSync(file, join(folder, 'SKILL.mine.md'));
			kept.push(join(folder, 'SKILL.mine.md'));
		}
		mkdirSync(folder, { recursive: true });
		writeFileSync(file, skill);
	}
	writeFileSync(skillMark(setup), digest(skill));
	return { kept };
}
export const skillMissing = (env: Env, skill: string) => skillFolders(env).filter((folder) => !existsSync(join(folder, 'SKILL.md')) || readFileSync(join(folder, 'SKILL.md'), 'utf8') !== skill);

/** Only copies we wrote. */
export function removeSkill(setup: Setup, env: Env): void {
	for (const folder of skillFolders(env)) {
		const file = join(folder, 'SKILL.md');
		if (!existsSync(file) || digest(readFileSync(file, 'utf8')) !== known(setup)) continue;
		rmSync(file);
		if (!readdirSync(folder).length) rmdirSync(folder);
	}
}

/** Claude Desktop takes extensions only through its own window. */
export function hasClaudeDesktop(env: Env): boolean {
	if (process.platform === 'darwin') return existsSync('/Applications/Claude.app') || existsSync(join(homeOf(env), 'Applications', 'Claude.app'));
	if (process.platform !== 'win32') return false;
	const packages = env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Packages');
	return !!(env.APPDATA && existsSync(join(env.APPDATA, 'Claude'))) || !!(packages && existsSync(packages) && readdirSync(packages).some((name) => name.startsWith('Claude_')));
}

/** The old file stays beside it, and a crash in the middle leaves one of the two whole. */
function save(file: string, text: string): void {
	if (existsSync(file)) copyFileSync(file, `${file}.before-blockbench-mcp`);
	const partial = `${file}.${process.pid}.partial`;
	writeFileSync(partial, text, { mode: 0o600 });
	renameSync(partial, file);
}
