#!/usr/bin/env node
// Builds the files of a release. The first two are the installer, one file with everything inside each time:
//   dist/Install-Blockbench-MCP.cmd   Windows, to double-click
//   dist/blockbench-mcp.mjs           anywhere with Node: node blockbench-mcp.mjs
//   dist/install.ps1, install.sh      what the one-line commands of the README start: they fetch one of the two
//   dist/Blockbench-MCP.mcpb          extension for the chat of Claude Desktop, needs the installation above
//   dist/SHA256SUMS.txt
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildAll, ROOT } from '../../scripts/build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Fetched only on a computer without Node. The checksums are those in nodejs.org's SHASUMS256.txt. */
const NODE = {
	base: 'https://nodejs.org/dist/v22.24.0',
	'win-x64/node.exe': 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825',
	'darwin-arm64': '3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b',
	'darwin-x64': 'c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741',
	'linux-arm64': 'c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85',
	'linux-x64': '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463',
};

export async function buildInstaller(outdir = join(HERE, 'dist')) {
	const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
	const work = mkdtempSync(join(tmpdir(), 'bbmcp-installer-'));
	try {
		const paths = await buildAll({ outdir: work });
		const payload = { server: readFileSync(paths.server, 'utf8'), plugin: readFileSync(paths.plugin, 'utf8'), skill: readFileSync(join(ROOT, 'skills/blockbench-modeling/SKILL.md'), 'utf8').replaceAll('\r\n', '\n'), desktop: desktopExtension(version).toString('base64'), kit: readFileSync(paths.kit).toString('base64') };
		const { outputFiles } = await build({
			entryPoints: [join(HERE, 'src/main.ts')],
			bundle: true,
			write: false,
			platform: 'node',
			format: 'esm',
			target: 'node20',
			logLevel: 'warning',
			define: { __VERSION__: JSON.stringify(version) },
			banner: { js: `#!/usr/bin/env node\n// Blockbench MCP ${version}\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);` },
			external: ['bufferutil', 'utf-8-validate'],
			plugins: [{
				name: 'payload',
				setup(b) {
					b.onResolve({ filter: /^virtual:payload$/ }, () => ({ path: 'payload', namespace: 'payload' }));
					b.onLoad({ filter: /.*/, namespace: 'payload' }, () => ({ contents: Object.entries(payload).map(([name, text]) => `export const ${name} = ${JSON.stringify(text)};`).join('\n'), loader: 'js' }));
				},
			}],
		});
		const program = outputFiles[0].text;
		mkdirSync(outdir, { recursive: true });
		const files = {
			windows: join(outdir, 'Install-Blockbench-MCP.cmd'),
			any: join(outdir, 'blockbench-mcp.mjs'),
			powershell: join(outdir, 'install.ps1'),
			shell: join(outdir, 'install.sh'),
			desktop: join(outdir, 'Blockbench-MCP.mcpb'),
			sums: join(outdir, 'SHA256SUMS.txt'),
		};
		writeFileSync(files.any, program);
		writeFileSync(files.windows, windowsFile(readFileSync(join(HERE, 'src/Install.cmd'), 'utf8'), program));
		writeFileSync(files.powershell, unix(readFileSync(join(HERE, 'src/install.ps1'), 'utf8')));
		writeFileSync(files.shell, shellFile(unix(readFileSync(join(HERE, 'src/install.sh'), 'utf8'))));
		writeFileSync(files.desktop, Buffer.from(payload.desktop, 'base64'));
		writeFileSync(files.sums, Object.values(files).filter((file) => file !== files.sums).map((file) => `${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${basename(file)}\n`).join(''));
		return files;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** cmd reads up to `exit /b`; the program follows as plain text, so that anyone can read what they start. */
export function windowsFile(header, program) {
	const text = unix(header).replace('__NODE_URL__', `${NODE.base}/win-x64/node.exe`).replace('__NODE_SHA256__', NODE['win-x64/node.exe']).trimEnd();
	// Labels need Windows line ends, and other letters depend on the computer's code page.
	return `${text.replaceAll('\n', '\r\n')}\r\n:PROGRAM\n${program}`;
}

const unix = (text) => text.replaceAll('\r\n', '\n');
const shellFile = (text) => text.replace(/__NODE_(\w+)__/g, (_all, name) => (name === 'BASE' ? NODE.base : NODE[name.toLowerCase().replace('_', '-')]));

/**
 * Claude Desktop runs the extension with its own Node and asks for a folder. The extension only starts the installed
 * server, so an update of the installation is an update of the extension as well.
 */
function desktopExtension(version) {
	const start = readFileSync(join(HERE, 'src/desktop.mjs'));
	const manifest = {
		manifest_version: '0.3',
		name: 'blockbench-mcp',
		display_name: 'Blockbench MCP',
		version,
		description: 'Builds Minecraft models, textures and animations in your running Blockbench.',
		long_description: 'Install Blockbench MCP first: https://github.com/Efkrdnz/Blockbench-MCP. This extension connects the chat of Claude Desktop to it.',
		author: { name: 'Efkrdnz', url: 'https://github.com/Efkrdnz' },
		homepage: 'https://github.com/Efkrdnz/Blockbench-MCP',
		license: 'MIT',
		server: { type: 'node', entry_point: 'start.mjs', mcp_config: { command: 'node', args: ['${__dirname}/start.mjs'], env: { BBMCP_ROOTS: '${user_config.folder}' } } },
		user_config: { folder: { type: 'directory', title: 'Folder of your mod', description: 'Models are read from here and exports are written here. Nothing outside it is touched.', required: true } },
		compatibility: { platforms: ['win32', 'darwin'], runtimes: { node: '>=20.0.0' } },
	};
	return zip({ 'manifest.json': Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), 'start.mjs': start });
}

function crc32(data) {
	let crc = -1;
	for (const byte of data) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	return (crc ^ -1) >>> 0;
}

/** A plain zip, nothing compressed, always the same bytes for the same content. */
export function zip(files) {
	const parts = [], directory = [];
	let at = 0;
	for (const [name, data] of Object.entries(files)) {
		const fields = Buffer.alloc(26);
		fields.writeUInt16LE(20, 0);
		fields.writeUInt16LE(0x21, 8); // 1 January 1980
		fields.writeUInt32LE(crc32(data), 10);
		fields.writeUInt32LE(data.length, 14);
		fields.writeUInt32LE(data.length, 18);
		fields.writeUInt16LE(name.length, 22);
		const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, Buffer.from(name), data]);
		const tail = Buffer.alloc(14);
		tail.writeUInt32LE(at, 10);
		directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), fields, tail, Buffer.from(name)]));
		parts.push(local);
		at += local.length;
	}
	const list = Buffer.concat(directory);
	const end = Buffer.alloc(22);
	end.write('PK\x05\x06', 'latin1');
	end.writeUInt16LE(directory.length, 8);
	end.writeUInt16LE(directory.length, 10);
	end.writeUInt32LE(list.length, 12);
	end.writeUInt32LE(at, 16);
	return Buffer.concat([...parts, list, end]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(Object.values(await buildInstaller()).join('\n'));
