import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { generateVAPIDKeys } from 'web-push';

// Every run gets a fresh, empty database in a new temporary folder, whatever DATABASE_URL was
// set to outside. Playwright loads this file again in each worker process; workers inherit the
// environment, so the path is made once and found again through CATCHUP_E2E_DATABASE.
process.env.CATCHUP_E2E_DATABASE ??= path.join(
	mkdtempSync(path.join(tmpdir(), 'catchup-e2e-')),
	'e2e.db'
);
process.env.DATABASE_URL = process.env.CATCHUP_E2E_DATABASE;

// The server under test has push set up, with a key pair made for this run and kept nowhere:
// without keys the notifications screen only ever says "not set up".
//
// That server sends for real: its sender is the production one, and a test's made-up
// subscription names a real push service's host. So in ANY browser test, a person with a push
// subscription must never have a friend or a slot (no slot change may be addressed to them), and
// the subscription must be deleted when the test ends. The rules, and the helpers that keep
// them, are in `e2e/push.ts`.
if (!process.env.CATCHUP_E2E_VAPID_PUBLIC_KEY) {
	const keys = generateVAPIDKeys();
	process.env.CATCHUP_E2E_VAPID_PUBLIC_KEY = keys.publicKey;
	process.env.CATCHUP_E2E_VAPID_PRIVATE_KEY = keys.privateKey;
}

// The sign-up page's bot check signs its challenges with a key made for this run, kept nowhere.
// Without one the server keeps sign-up closed.
process.env.CATCHUP_E2E_ALTCHA_KEY ??= randomBytes(48).toString('base64');

const port = 4173;

export default defineConfig({
	globalTeardown: './e2e/global-teardown.ts',
	use: { baseURL: `http://localhost:${port}` },
	webServer: {
		command: 'npm run build && npm run preview',
		// Wait for /health rather than the port: answering it opens and migrates the database, so
		// the server is the only process that ever runs migrations and e2e/seed.ts finds them done.
		url: `http://localhost:${port}/health`,
		env: {
			DATABASE_URL: process.env.DATABASE_URL,
			VAPID_PUBLIC_KEY: process.env.CATCHUP_E2E_VAPID_PUBLIC_KEY,
			VAPID_PRIVATE_KEY: process.env.CATCHUP_E2E_VAPID_PRIVATE_KEY!,
			VAPID_SUBJECT: 'https://catchup.example',
			ALTCHA_HMAC_KEY: process.env.CATCHUP_E2E_ALTCHA_KEY
		}
	},
	testMatch: '**/*.e2e.{ts,js}'
});
