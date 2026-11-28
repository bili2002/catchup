// TEMPORARY (issue #33): 375 px screenshots in light and dark, to look at before handing off.
// Not committed.

import { test, type Browser, type Page } from '@playwright/test';
import { createPasswordReset } from '#lib/server/accounts/index.ts';
import type { User } from '#lib/server/db/schema.ts';
import { fillJoinForm, uniqueUsername } from './accounts.ts';
import { hydrated } from './hydration.ts';
import { befriend, FIXTURE_PASSWORD, seedDb, seedUser, signIn } from './seed.ts';

const OUT = 'screens-33';

for (const scheme of ['light', 'dark'] as const) {
	test(`screens ${scheme}`, async ({ browser }) => {
		test.setTimeout(120_000);
		const open = async (user: User | null, path: string) => {
			const context = await (browser as Browser).newContext({
				viewport: { width: 375, height: 812 },
				colorScheme: scheme
			});
			if (user) await signIn(context, user);
			const page = await context.newPage();
			await page.goto(path);
			await hydrated(page);
			return page;
		};
		const shot = (page: Page, name: string) =>
			page.screenshot({ path: `${OUT}/${name}-${scheme}.png`, fullPage: true });

		const taken = uniqueUsername('mira');
		const owner = seedUser({ displayName: 'Ana', isAdmin: true, username: uniqueUsername('ana') });
		const mira = seedUser({ displayName: 'Mira', username: taken, password: FIXTURE_PASSWORD });
		const old = seedUser({ displayName: 'Teo' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(owner, mira);
		befriend(owner, bob);

		let page = await open(null, `/join/${owner.inviteToken}`);
		await shot(page, '01-join');
		await fillJoinForm(page, 'Mira', taken);
		await page.getByRole('button', { name: 'Join' }).click();
		await page.locator('#username-error').waitFor();
		await shot(page, '02-join-taken');

		page = await open(null, `/join/${owner.inviteToken}?next=%2Fslots%2Fabc`);
		await shot(page, '03-join-from-slot');

		page = await open(null, '/welcome');
		await shot(page, '04-sign-in');
		await page.getByLabel('Username').fill('nobody.here');
		await page.getByLabel('Password', { exact: true }).fill('x');
		await page.getByText('Have a sign-in code?').click();
		await shot(page, '05-sign-in-code-open');

		page = await open(old, '/');
		await shot(page, '06-feed-card');
		page = await open(old, '/settings');
		await shot(page, '07-settings-no-credentials');

		page = await open(owner, '/settings');
		await page.getByText('Change password').click();
		await page.getByText('Sign out of this device').click();
		await shot(page, '08-settings-credentials');

		page = await open(owner, '/settings/people');
		await page
			.getByRole('listitem')
			.filter({ hasText: 'Mira' })
			.getByRole('button', { name: 'Create a reset link' })
			.click();
		await page.getByRole('button', { name: 'Copy link' }).waitFor();
		await shot(page, '09-people');

		const token = (person: User) => {
			const made = createPasswordReset(seedDb(), owner.id, person.id, Date.now());
			if (!made.ok) throw new Error(made.error.message);
			return made.value.token;
		};
		page = await open(null, `/reset/${token(mira)}`);
		await shot(page, '10-reset');
		page = await open(owner, `/reset/${token(old)}`);
		await shot(page, '11-reset-no-username-someone-else');
		page = await open(null, '/reset/not-a-link');
		await shot(page, '12-reset-invalid');

		page = await open(owner, '/friends');
		await shot(page, '13-friends');
		page = await open(null, '/device/not-a-link-at-all');
		await shot(page, '14-device-dead');
	});
}
