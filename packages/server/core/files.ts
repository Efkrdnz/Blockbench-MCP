import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { ToolError } from '@bbmcp/contract';

/**
 * Disk access for tools. It happens in the server, never in Blockbench, because a plugin that asks for `fs` opens a
 * blocking permission dialog. Only the folder the server was started in (or BBMCP_ROOTS) is reachable.
 */
export interface FileAccess {
	readonly roots: readonly string[];
	/** Absolute path inside a root, symlinks resolved. */
	resolve(path: string): Promise<string>;
	read(path: string): Promise<Buffer>;
	exists(path: string): Promise<boolean>;
	/** Atomic. Refuses to replace an existing file unless `overwrite` is set. Returns the absolute path. */
	write(path: string, data: string | Uint8Array, options?: { overwrite?: boolean }): Promise<string>;
}

const MAX_READ = 64 * 1024 * 1024;

export function fileAccess(roots: readonly string[]): FileAccess {
	const real = Promise.all(roots.map((root) => realpath(resolve(root)).catch(() => resolve(root))));

	async function locate(path: string): Promise<string> {
		const bases = await real;
		if (!path || path.includes('\0')) throw new ToolError('BAD_INPUT', 'The path is empty or malformed.');
		const wanted = isAbsolute(path) ? resolve(path) : resolve(bases[0], path);
		// The file may not exist yet: resolve links in the deepest folder that does.
		let existing = wanted;
		const missing: string[] = [];
		for (;;) {
			try {
				existing = await realpath(existing);
				break;
			} catch {
				const parent = dirname(existing);
				if (parent === existing) break;
				missing.unshift(basename(existing));
				existing = parent;
			}
		}
		const full = join(existing, ...missing);
		const inside = bases.some((base) => {
			const way = relative(base, full);
			return way === '' || (!way.startsWith('..') && !isAbsolute(way));
		});
		if (!inside) {
			throw new ToolError('BAD_INPUT', `"${path}" is outside the folders this server may use.`, `Use a path inside: ${bases.join(', ')}. The user can add folders with BBMCP_ROOTS.`);
		}
		return full;
	}

	const access: FileAccess = {
		roots,
		resolve: locate,
		async read(path) {
			const full = await locate(path);
			const info = await stat(full).catch(() => null);
			if (!info?.isFile()) throw new ToolError('NOT_FOUND', `There is no file at ${full}.`);
			if (info.size > MAX_READ) throw new ToolError('BAD_INPUT', `${full} is larger than ${MAX_READ / 1048576} MB.`);
			return readFile(full);
		},
		async exists(path) {
			return (await stat(await locate(path)).catch(() => null)) !== null;
		},
		async write(path, data, options = {}) {
			const full = await locate(path);
			if (!options.overwrite && (await stat(full).catch(() => null))) {
				throw new ToolError('BAD_INPUT', `${full} already exists.`, 'Pick another name, or pass overwrite: true if replacing it is intended.');
			}
			await mkdir(dirname(full), { recursive: true });
			const temporary = join(dirname(full), `.${basename(full)}.${randomBytes(4).toString('hex')}.tmp`);
			try {
				await writeFile(temporary, data);
				await rename(temporary, full);
			} catch (error) {
				await rm(temporary, { force: true });
				throw error;
			}
			return full;
		},
	};
	return access;
}
