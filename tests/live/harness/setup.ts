import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { buildAll } from '../../../scripts/build.mjs';
import { launchBlockbench } from './launch.mjs';

declare module 'vitest' {
	export interface ProvidedContext {
		blockbench: { debugPort: number; hubPort: number; token: string; server: string };
	}
}

/** One Blockbench for the whole run; every test file gets its own server process and clean projects. */
export default async function setup(project: TestProject) {
	const outdir = mkdtempSync(join(tmpdir(), 'bbmcp-build-'));
	const { server, plugin } = (await buildAll({ outdir })) as { server: string; plugin: string };
	const running = await launchBlockbench({ plugin });
	project.provide('blockbench', { debugPort: running.debugPort, hubPort: running.hubPort, token: running.token, server });
	return async () => {
		await running.stop();
		rmSync(outdir, { recursive: true, force: true });
	};
}
