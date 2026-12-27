import type { TestProject } from 'vitest/node';
import { buildAll, PLUGIN, SERVER } from '../../../scripts/build.mjs';
import { launchBlockbench } from './launch.mjs';

declare module 'vitest' {
	export interface ProvidedContext {
		blockbench: { debugPort: number; hubPort: number; token: string; server: string };
	}
}

/** One Blockbench for the whole run; every test file gets its own server process and clean projects. */
export default async function setup(project: TestProject) {
	await buildAll();
	const running = await launchBlockbench({ plugin: PLUGIN });
	project.provide('blockbench', { debugPort: running.debugPort, hubPort: running.hubPort, token: running.token, server: SERVER });
	return () => running.stop();
}
