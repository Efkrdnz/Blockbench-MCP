#!/usr/bin/env node
// Builds the two installers, each one file with everything inside:
//   dist/Install-Blockbench-MCP.cmd   Windows, to double-click
//   dist/blockbench-mcp.mjs           anywhere with Node: node blockbench-mcp.mjs
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildAll, ROOT } from '../../scripts/build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Fetched only on a computer without Node. The checksum is the one in nodejs.org's SHASUMS256.txt. */
const NODE = { url: 'https://nodejs.org/dist/v22.24.0/win-x64/node.exe', sha256: 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825' };

export async function buildInstaller(outdir = join(HERE, 'dist')) {
	const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
	const work = mkdtempSync(join(tmpdir(), 'bbmcp-installer-'));
	try {
		const paths = await buildAll({ outdir: work });
		const payload = { server: readFileSync(paths.server, 'utf8'), plugin: readFileSync(paths.plugin, 'utf8') };
		const { outputFiles } = await build({
			entryPoints: [join(HERE, 'src/main.ts')],
			bundle: true,
			write: false,
			platform: 'node',
			format: 'esm',
			target: 'node20',
			logLevel: 'warning',
			define: { __VERSION__: JSON.stringify(version) },
			banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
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
		const files = { windows: join(outdir, 'Install-Blockbench-MCP.cmd'), any: join(outdir, 'blockbench-mcp.mjs') };
		writeFileSync(files.any, program);
		writeFileSync(files.windows, windowsFile(readFileSync(join(HERE, 'src/Install.cmd'), 'utf8'), program));
		return files;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** cmd reads up to `exit /b`; the program follows as plain text, so that anyone can read what they start. */
export function windowsFile(header, program) {
	const text = header.replace('__NODE_URL__', NODE.url).replace('__NODE_SHA256__', NODE.sha256).trimEnd();
	// Labels need Windows line ends, and other letters depend on the computer's code page.
	return `${text.replace(/\r?\n/g, '\r\n')}\r\n:PROGRAM\n${program}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(Object.values(await buildInstaller()).join('\n'));
