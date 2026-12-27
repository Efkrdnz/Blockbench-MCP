#!/usr/bin/env node
// npm run live [-- <feature or file> ...]   e.g. `npm run live -- texture`
// Fetches Blockbench on the first run, builds, boots it on an invisible screen and runs tests/live.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './build.mjs';
import { installBlockbench, installGeckolib } from '../tests/live/harness/install.mjs';

installBlockbench();
installGeckolib();
const args = process.argv.slice(2);
const fixtures = args.includes('--fixtures');
const filters = args.filter((arg) => arg !== '--fixtures');
const { status } = spawnSync(process.execPath, [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.live.config.ts', ...(fixtures ? ['fixtures'] : filters)], {
	cwd: ROOT,
	stdio: 'inherit',
	env: { ...process.env, ...(fixtures ? { BBMCP_WRITE_FIXTURES: '1' } : {}) },
});
process.exit(status ?? 1);
