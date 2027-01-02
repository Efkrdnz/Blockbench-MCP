import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { windowsFile, zip } from '../build.mjs';
import { older } from '../src/blockbench.ts';
import { addToClaude, addToCodex, checkClaude, checkCodex, NAME, removeFromClients, removeSkill, skillMissing, writeSkill } from '../src/clients.ts';
import { bake, removeProgram, setupOf, writeProgram, type Env, type Setup } from '../src/setup.ts';

// Letters and signs that real user folders have.
let root: string, env: Env, setup: Setup;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'bbmcp Işık & Öğün '));
	env = { ...process.env, HOME: root, USERPROFILE: root, APPDATA: join(root, 'AppData'), PATH: '', Path: '', CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined, BBMCP_HOME: join(root, '.blockbench-mcp'), BBMCP_PORT: undefined };
	setup = setupOf(env, 39741);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const claude = () => JSON.parse(readFileSync(join(root, '.claude.json'), 'utf8'));
const plugin = 'const token = "__BBMCP_TOKEN__", port = "__BBMCP_PORT__";';

test('the plugin is paired with the token the server reads', () => {
	const self = join(root, 'installer.mjs');
	writeFileSync(self, '// installer');
	writeProgram(setup, { server: '// server', plugin, desktop: 'UEs=', kit: 'S0lU' }, self, '1.2.3');
	const token = readFileSync(join(setup.home, 'token'), 'utf8').trim();
	expect(token.length).toBeGreaterThan(20);
	expect(readFileSync(setup.plugin, 'utf8')).toBe(`const token = "${token}", port = "39741";`);
	expect(existsSync(setup.tool)).toBe(true);
	expect(readFileSync(setup.kit, 'utf8')).toBe('KIT');
	expect(existsSync(join(setup.app, 'Check.cmd'))).toBe(process.platform === 'win32');
	expect(() => bake('no marks', 'x', 1)).toThrow('__BBMCP_TOKEN__');

	// Something of the user's in the same folder stays.
	writeFileSync(join(setup.home, 'mine.json'), '{}');
	expect(removeProgram(setup)).toEqual([]);
	expect(existsSync(setup.app)).toBe(false);
	expect(existsSync(join(setup.home, 'mine.json'))).toBe(true);
});

test('Claude Code without its command: the settings file is changed, the rest of it stays', () => {
	expect(addToClaude(setup, env)).toBe(null);
	writeFileSync(join(root, '.claude.json'), JSON.stringify({ projects: { a: 1 }, mcpServers: { blockbench: { command: 'npx', args: ['rival'] }, [NAME]: { command: 'old', args: ['x'], env: { BBMCP_ROOTS: 'D:\\mods' } } } }));
	const state = addToClaude(setup, env)!;
	expect(state.state).toBe('added');
	expect(state.note).toContain('claude mcp remove blockbench');
	expect(claude().projects).toEqual({ a: 1 });
	expect(claude().mcpServers.blockbench).toEqual({ command: 'npx', args: ['rival'] });
	expect(claude().mcpServers[NAME]).toEqual({ type: 'stdio', command: setup.node, args: [setup.server], env: { BBMCP_ROOTS: 'D:\\mods', BBMCP_HOME: env.BBMCP_HOME } });
	expect(addToClaude(setup, env)!.state).toBe('already there');
	expect(removeFromClients(setup, env)).toEqual([{ client: 'Claude Code', state: 'removed' }]);
	expect(Object.keys(claude().mcpServers)).toEqual(['blockbench']);

	writeFileSync(join(root, '.claude.json'), '{ broken');
	expect(checkClaude(setup, env)!.state).toBe('failed');
	expect(readFileSync(join(root, '.claude.json'), 'utf8')).toBe('{ broken');
});

test('the claude command gets every path whole, also through a .cmd file', () => {
	const bin = join(root, 'my programs');
	mkdirSync(bin);
	// Stands in for the real command and does what it does to the file.
	writeFileSync(join(bin, 'claude.mjs'), `
		import { existsSync, readFileSync, writeFileSync } from 'node:fs';
		const file = ${JSON.stringify(join(root, '.claude.json'))};
		const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { mcpServers: {} };
		const args = process.argv.slice(2), cut = args.indexOf('--');
		if (args[1] === 'remove') delete all.mcpServers[args.at(-1)];
		else all.mcpServers[args[4]] = { command: args[cut + 1], args: args.slice(cut + 2), env: Object.fromEntries(args.slice(5, cut).filter((arg) => arg !== '-e').map((arg) => arg.split('='))) };
		writeFileSync(file, JSON.stringify(all));
	`);
	if (process.platform === 'win32') writeFileSync(join(bin, 'claude.cmd'), `@"${process.execPath}" "%~dp0claude.mjs" %*\r\n`);
	else {
		writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'claude.mjs')}" "$@"\n`);
		chmodSync(join(bin, 'claude'), 0o755);
	}
	env.PATH = env.Path = [bin, dirname(process.execPath)].join(delimiter);
	expect(addToClaude(setup, env)).toEqual({ client: 'Claude Code', state: 'added', note: undefined });
	expect(existsSync(join(root, '.claude.json.before-blockbench-mcp'))).toBe(false);
	expect(claude().mcpServers[NAME]).toEqual({ command: setup.node, args: [setup.server], env: { BBMCP_HOME: env.BBMCP_HOME } });
	expect(removeFromClients(setup, env)[0].state).toBe('removed');
});

test('Codex settings are read in both ways TOML writes a path', () => {
	mkdirSync(join(root, '.codex'));
	const file = join(root, '.codex', 'config.toml');
	const windows: Setup = { ...setup, node: 'C:\\Program Files\\nodejs\\node.exe', server: 'C:\\Users\\Işık\\.blockbench-mcp\\app\\server.mjs' };
	writeFileSync(file, `[mcp_servers.${NAME}]\ncommand = "${windows.node.replaceAll('\\', '\\\\')}"\nargs = ['${windows.server}']\n`);
	expect(checkCodex(windows, env)!.state).toBe('already there');
	writeFileSync(file, '[mcp_servers."old-blockbench"]\ncommand = "x"\n');
	expect(checkCodex(windows, env)).toMatchObject({ state: 'missing', note: expect.stringContaining('old-blockbench') });
});

test('Codex without its command: our tables are added, replaced and removed, the rest stays letter for letter', () => {
	expect(addToCodex(setup, env)).toBe(null);
	mkdirSync(join(root, '.codex'));
	const file = join(root, '.codex', 'config.toml');
	const mine = 'model = "x" # mine\n\n[mcp_servers.other]\ncommand = \'y\'\nargs = ["a", "[b]"]\n';
	writeFileSync(file, `${mine}\n[mcp_servers.${NAME}]\ncommand = "old"\n\n[mcp_servers.${NAME}.env]\nA = "1"\n`);
	expect(addToCodex(setup, env)!.state).toBe('added');
	const text = readFileSync(file, 'utf8');
	expect(text.startsWith(mine)).toBe(true);
	expect(text.match(new RegExp(`\\[mcp_servers.${NAME}\\]`, 'g'))).toHaveLength(1);
	expect(text).not.toContain('"old"');
	expect(addToCodex(setup, env)!.state).toBe('already there');
	expect(removeFromClients(setup, env)).toEqual([{ client: 'Codex', state: 'removed' }]);
	expect(readFileSync(file, 'utf8').trimEnd()).toBe(mine.trimEnd());
});

test('the skill goes to the programs that are there, and a changed copy is kept', () => {
	mkdirSync(setup.app, { recursive: true });
	writeFileSync(join(root, '.claude.json'), '{}');
	mkdirSync(join(root, '.codex'));
	writeFileSync(join(root, '.codex', 'config.toml'), '');
	const at = (program: string, name = 'SKILL.md') => join(root, program, 'skills', 'blockbench-modeling', name);
	expect(writeSkill(setup, env, 'one').kept).toEqual([]);
	expect([at('.claude'), at('.codex')].map((file) => readFileSync(file, 'utf8'))).toEqual(['one', 'one']);
	// An update replaces ours without a word.
	expect(writeSkill(setup, env, 'two').kept).toEqual([]);
	expect(skillMissing(env, 'two')).toEqual([]);
	writeFileSync(at('.claude'), 'two, my way');
	expect(skillMissing(env, 'two')).toEqual([join(root, '.claude', 'skills', 'blockbench-modeling')]);
	expect(writeSkill(setup, env, 'three').kept).toEqual([at('.claude', 'SKILL.mine.md')]);
	expect(readFileSync(at('.claude', 'SKILL.mine.md'), 'utf8')).toBe('two, my way');
	removeSkill(setup, env);
	expect([existsSync(at('.claude')), existsSync(at('.claude', 'SKILL.mine.md')), existsSync(join(root, '.codex', 'skills', 'blockbench-modeling'))]).toEqual([false, true, false]);
});

test('the zip of the desktop extension is one others can read', () => {
	const file = zip({ 'a.txt': Buffer.from('hello'), 'b.txt': Buffer.from('') });
	// CRC-32 of "hello".
	expect(file.readUInt32LE(14)).toBe(0x3610a686);
	expect(file.subarray(-22, -18).toString('latin1')).toBe('PK\x05\x06');
	expect(file.readUInt16LE(file.length - 12)).toBe(2);
});

test('versions', () => {
	expect(['5.1.4', '4.12.6', '5.2.0-beta.1', '5.2.0', '5.2.4', '5.10.0', '6.0'].map((version) => older(version, '5.2.0'))).toEqual([true, true, false, false, false, false, false]);
});

test('the Windows file: plain letters, Windows line ends, the program untouched behind it', () => {
	const header = readFileSync(new URL('../src/Install.cmd', import.meta.url), 'utf8');
	const program = 'const a = ":PROGRAM";\nconsole.log("ş");\n';
	const file = windowsFile(header, program);
	const at = file.indexOf(':PROGRAM\n');
	expect(file.slice(at + 9)).toBe(program);
	expect(file.slice(0, at)).toMatch(/^[\x20-\x7e\r\n]+$/);
	expect(file.slice(0, at)).not.toMatch(/[^\r]\n/);
	expect(file.slice(0, at)).not.toContain('__NODE_');
	// cmd stops here and never reads the program.
	expect(file.slice(0, at).trimEnd()).toMatch(/exit \/b %BBMCP_CODE%$/);
});
