import { defineConfig } from 'vitest/config';

/** Pure logic, no Blockbench. */
export default defineConfig({
	test: { include: ['packages/**/*.test.ts'], environment: 'node' },
});
