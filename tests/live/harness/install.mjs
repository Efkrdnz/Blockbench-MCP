// Fetches what a live test needs into ~/.cache/blockbench-mcp: the official Blockbench release and the GeckoLib plugin.
// Both are pinned by version and checksum. Nothing is installed system-wide.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CACHE = process.env.BBMCP_CACHE || join(homedir(), '.cache', 'blockbench-mcp');

const BLOCKBENCH = {
	version: '5.2.4',
	url: 'https://github.com/JannisX11/blockbench/releases/download/v5.2.4/Blockbench_5.2.4.AppImage',
	// Same value as in the release's own latest-linux.yml.
	sha512: 'speRz0zSX5Z853KF/9aZXuPweRvR6T8Vn8zJ53ly1SxIUUTJ752ebZYElyqyoPUpEiZ/mDKo5DlTyKBhOtYAhA==',
};
// The plugin store serves files from this repository.
const STORE = 'https://raw.githubusercontent.com/JannisX11/blockbench-plugins/f016d249902973928a63136ae43c352f826651b3/plugins';
const GECKOLIB = {
	version: '4.2.5',
	url: `${STORE}/geckolib/geckolib.js`,
	sha256: '55d29fb29a888bcc60a8f1250c945e2835883add69f1aa4007ff7c7bf994b30f',
};

function download(url, file) {
	// curl honours the proxy and certificate settings of the machine; Node's fetch does not everywhere.
	execFileSync('curl', ['-fsSL', '--retry', '3', '-o', file, url], { stdio: ['ignore', 'inherit', 'inherit'] });
}
function verify(file, algorithm, encoding, expected) {
	const actual = createHash(algorithm).update(readFileSync(file)).digest(encoding);
	if (actual !== expected) {
		rmSync(file, { force: true });
		throw new Error(`Checksum of ${file} is wrong: ${actual}`);
	}
}

/** Path of the Blockbench binary. */
export function installBlockbench() {
	if (process.env.BBMCP_BLOCKBENCH) return process.env.BBMCP_BLOCKBENCH;
	if (process.platform !== 'linux' || process.arch !== 'x64') {
		throw new Error('Automatic set-up covers Linux x64 only. Point BBMCP_BLOCKBENCH at a Blockbench 5.2.4 binary.');
	}
	const folder = join(CACHE, `blockbench-${BLOCKBENCH.version}`);
	const binary = join(folder, 'squashfs-root', 'blockbench');
	if (existsSync(binary)) return binary;
	console.log(`Downloading Blockbench ${BLOCKBENCH.version} (138 MB)…`);
	const work = `${folder}.partial`;
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	const image = join(work, 'blockbench.AppImage');
	download(BLOCKBENCH.url, image);
	verify(image, 'sha512', 'base64', BLOCKBENCH.sha512);
	chmodSync(image, 0o755);
	execFileSync(image, ['--appimage-extract'], { cwd: work, stdio: 'ignore' });
	rmSync(image);
	renameSync(work, folder);
	return binary;
}

/** Path of the GeckoLib plugin. The file name must stay `geckolib.js`: Blockbench derives the plugin id from it. */
export function installGeckolib() {
	const folder = join(CACHE, `geckolib-${GECKOLIB.version}`);
	const file = join(folder, 'geckolib.js');
	if (!existsSync(file)) {
		mkdirSync(folder, { recursive: true });
		const partial = `${file}.partial`;
		download(GECKOLIB.url, partial);
		verify(partial, 'sha256', 'hex', GECKOLIB.sha256);
		renameSync(partial, file);
	}
	return file;
}

/** A copy of our plugin with token and port filled in, exactly what the installer does on a user's machine. */
export function bakePlugin(source, folder, { token, port }) {
	mkdirSync(folder, { recursive: true });
	const text = readFileSync(source, 'utf8');
	for (const mark of ['__BBMCP_TOKEN__', '__BBMCP_PORT__']) {
		if (text.split(mark).length !== 2) throw new Error(`${mark} must appear exactly once in the plugin`);
	}
	const file = join(folder, 'blockbench_mcp.js');
	writeFileSync(file, text.replace('__BBMCP_TOKEN__', token).replace('__BBMCP_PORT__', String(port)));
	return file;
}
