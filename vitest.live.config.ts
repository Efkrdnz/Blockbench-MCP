import { defineConfig } from 'vitest/config';

/** Against a real Blockbench. One window, so files run one after another. */
export default defineConfig({
	test: {
		include: ['tests/live/**/*.live.ts'],
		globalSetup: ['tests/live/harness/setup.ts'],
		fileParallelism: false,
		testTimeout: 60_000,
		hookTimeout: 180_000,
	},
});
