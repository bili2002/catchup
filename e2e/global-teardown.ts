import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Removes the temporary database folder that playwright.config.ts made for this run. */
export default function globalTeardown(): void {
	const database = process.env.CATCHUP_E2E_DATABASE;
	if (!database) return;
	const folder = path.dirname(database);
	// Only ever a folder this config created: the variable could have been set from outside.
	if (path.dirname(folder) !== tmpdir() || !path.basename(folder).startsWith('catchup-e2e-'))
		return;
	rmSync(folder, { recursive: true, force: true });
}
