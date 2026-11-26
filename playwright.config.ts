import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

// Every run gets a fresh, empty database in a new temporary folder, whatever DATABASE_URL was
// set to outside. Playwright loads this file again in each worker process; workers inherit the
// environment, so the path is made once and found again through CATCHUP_E2E_DATABASE.
process.env.CATCHUP_E2E_DATABASE ??= path.join(
	mkdtempSync(path.join(tmpdir(), 'catchup-e2e-')),
	'e2e.db'
);
process.env.DATABASE_URL = process.env.CATCHUP_E2E_DATABASE;

const port = 4173;

export default defineConfig({
	globalTeardown: './e2e/global-teardown.ts',
	use: { baseURL: `http://localhost:${port}` },
	webServer: {
		command: 'npm run build && npm run preview',
		// Wait for /health rather than the port: answering it opens and migrates the database, so
		// the server is the only process that ever runs migrations and e2e/seed.ts finds them done.
		url: `http://localhost:${port}/health`,
		env: { DATABASE_URL: process.env.DATABASE_URL }
	},
	testMatch: '**/*.e2e.{ts,js}'
});
