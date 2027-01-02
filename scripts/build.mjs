#!/usr/bin/env node
// Bundles the server (dist/server.mjs) and the Blockbench plugin (dist/blockbench_mcp.js).
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, context } from 'esbuild';
import { writePack } from '../packages/kit/pack.mjs';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const SERVER = join(ROOT, 'packages/server/dist/server.mjs');
/** The weapon kit with its Python. The server looks for it beside itself. */
export const KIT = join(ROOT, 'packages/server/dist/kit.pack');
export const PLUGIN = join(ROOT, 'packages/plugin/dist/blockbench_mcp.js');
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/** Every folder below packages/<side>/features that has an index.ts is a feature. Nobody edits a list. */
export function featureEntries(side) {
	const base = join(ROOT, 'packages', side, 'features');
	return readdirSync(base, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'index.ts')))
		.map((entry) => join(base, entry.name, 'index.ts'))
		.sort();
}

export const featurePlugin = (side) => ({
	name: `bbmcp-${side}-features`,
	setup(b) {
		b.onResolve({ filter: new RegExp(`^virtual:${side}-features$`) }, () => ({ path: side, namespace: 'bbmcp-features' }));
		b.onLoad({ filter: /.*/, namespace: 'bbmcp-features' }, () => {
			const files = featureEntries(side);
			const imports = files.map((file, i) => `import f${i} from ${JSON.stringify(file)};`).join('\n');
			return { contents: `${imports}\nexport default [${files.map((_, i) => `f${i}`).join(', ')}];`, resolveDir: ROOT, loader: 'js', watchDirs: [join(ROOT, 'packages', side, 'features')] };
		});
	},
});

const shared = { bundle: true, define: { __VERSION__: JSON.stringify(version) }, logLevel: 'warning', legalComments: 'inline', sourcemap: false };
const server = {
	...shared,
	entryPoints: [join(ROOT, 'packages/server/core/main.ts')],
	outfile: SERVER,
	platform: 'node',
	format: 'esm',
	target: 'node20',
	plugins: [featurePlugin('server')],
	// ws and friends are CommonJS and call require().
	banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
	external: ['bufferutil', 'utf-8-validate'],
};
const plugin = {
	...shared,
	entryPoints: [join(ROOT, 'packages/plugin/core/entry.ts')],
	outfile: PLUGIN,
	platform: 'browser',
	format: 'iife',
	target: 'chrome120',
	plugins: [featurePlugin('plugin')],
	// Blockbench hands plugins a scoped require() that allows these without asking.
	external: ['timers'],
};

/**
 * @param {{ watch?: boolean, outdir?: string }} [options]
 * With `outdir` both files go there, so that test runs side by side do not overwrite each other. Returns the paths.
 */
export async function buildAll({ watch = false, outdir } = {}) {
	if (outdir) {
		const paths = { server: join(outdir, 'server.mjs'), plugin: join(outdir, 'blockbench_mcp.js'), kit: writePack(join(outdir, 'kit.pack')) };
		await Promise.all([build({ ...server, outfile: paths.server }), build({ ...plugin, outfile: paths.plugin })]);
		return paths;
	}
	writePack(KIT);
	if (!watch) {
		await Promise.all([build(server), build(plugin)]);
		return { server: SERVER, plugin: PLUGIN, kit: KIT };
	}
	const contexts = await Promise.all([context(server), context(plugin)]);
	await Promise.all(contexts.map((c) => c.watch()));
	return contexts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const watch = process.argv.includes('--watch');
	await buildAll({ watch });
	console.log(watch ? 'Watching…' : `Built\n  ${SERVER}\n  ${PLUGIN}\n  ${KIT}`);
}
