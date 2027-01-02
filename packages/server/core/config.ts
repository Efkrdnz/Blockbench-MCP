import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from '@bbmcp/contract';

export interface Config {
	/** Holds the pairing token. Default `~/.blockbench-mcp`, override with BBMCP_HOME. */
	home: string;
	port: number;
	token: string;
	/** Folders the server may read models from and write to. Default: the folder it was started in. */
	roots: string[];
	/** Offers bb_script. The user must also allow it inside Blockbench. */
	script: boolean;
	/** Adds the raw envelope to every result as `_meta["bbmcp/envelope"]`. For tests. */
	debug: boolean;
	/** How long a call waits for Blockbench to appear, in ms. */
	patience: number;
}

export const homeOf = (env: NodeJS.ProcessEnv = process.env): string => env.BBMCP_HOME || join(homedir(), '.blockbench-mcp');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const home = homeOf(env);
	const port = env.BBMCP_PORT ? Number(env.BBMCP_PORT) : DEFAULT_PORT;
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`BBMCP_PORT is not a port number: ${env.BBMCP_PORT}`);
	const separator = process.platform === 'win32' ? ';' : ':';
	return {
		home,
		port,
		token: env.BBMCP_TOKEN || loadToken(home),
		roots: env.BBMCP_ROOTS ? env.BBMCP_ROOTS.split(separator).filter(Boolean) : [process.cwd()],
		script: env.BBMCP_ALLOW_SCRIPT === '1',
		debug: env.BBMCP_DEBUG === '1',
		patience: env.BBMCP_PATIENCE ? Number(env.BBMCP_PATIENCE) : 8000,
	};
}

/** Shared by every server process of this user; created once, readable by this user only. */
export function loadToken(home: string): string {
	const file = join(home, 'token');
	const read = () => readFileSync(file, 'utf8').trim();
	try {
		const token = read();
		if (token) return token;
	} catch {
		// first run
	}
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const token = randomBytes(24).toString('base64url');
	try {
		// `wx` makes two servers starting together agree on one token.
		writeFileSync(file, `${token}\n`, { mode: 0o600, flag: 'wx' });
		return token;
	} catch {
		return read() || token;
	}
}
