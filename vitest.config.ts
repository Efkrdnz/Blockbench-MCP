import { defineConfig } from 'vitest/config';

/** Pure logic, no Blockbench. */
export default defineConfig({
	// Drawing pictures takes a slow Windows runner up to 10 seconds.
	test: { testTimeout: 30_000, include: ['packages/**/*.test.ts'], environment: 'node' },
});
