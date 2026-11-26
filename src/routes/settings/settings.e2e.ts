import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { deviceLinks, sessions, users, type User } from '#lib/server/db/schema.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

function stored(user: User) {
	return seedDb().select().from(users).where(eq(users.id, user.id)).get()!;
}

test('a refused phone number shows why and does not stop the name and note being saved', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);

	await expect(page.getByLabel('Name')).toHaveValue('Ana');
	await expect(page.getByText('Only the friend who claims your slot sees this.')).toBeVisible();

	await page.getByLabel('Name').fill('Ana M');
	await page.getByLabel('Phone number').fill('555 0100');
	await page.getByLabel('How to reach me').fill('WhatsApp, evenings');
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
	await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');
	await expect(page.getByLabel('Name')).toHaveValue('Ana M');
	expect(stored(ana)).toMatchObject({
		displayName: 'Ana M',
		phone: null,
		reachNote: 'WhatsApp, evenings'
	});

	// Making a sign-in link in between leaves the refused number and its reason where they are.
	await page.getByRole('button', { name: 'Make a sign-in link' }).click();
	await expect(page.getByLabel('Your sign-in link')).toHaveValue(/\/device\//);
	await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
	await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');

	await page.getByLabel('Phone number').fill('+1 555 0100');
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByText('Saved.')).toBeVisible();
	await expect(page.getByText('Add your country code')).toHaveCount(0);
	await expect(page.getByLabel('Phone number')).toHaveValue('+15550100');
	expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: '+15550100' });
	// And saving leaves the sign-in link on screen.
	await expect(page.getByLabel('Your sign-in link')).toHaveValue(/\/device\//);
});

test('a note over 80 characters is refused with its reason', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana', reachNote: 'evenings' });
	await signIn(context, ana);
	await page.goto('/settings');
	await hydrated(page);

	await page.getByLabel('How to reach me').fill('x'.repeat(81));
	await page.getByRole('button', { name: 'Save' }).click();

	await expect(page.getByText('Keep the note to 80 characters or fewer')).toBeVisible();
	expect(stored(ana).reachNote).toBe('evenings');
});

test('"Add another device" makes a 15-minute link that signs another browser in', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/settings');
	await hydrated(page);

	await page.getByRole('button', { name: 'Make a sign-in link' }).click();

	const field = page.getByLabel('Your sign-in link');
	await expect(field).toHaveValue(/^http:\/\/localhost:4173\/device\/[\w-]{43}$/);
	const link = await field.inputValue();
	const row = seedDb().select().from(deviceLinks).where(eq(deviceLinks.userId, ana.id)).get()!;
	expect(row.expiresAt - row.createdAt).toBe(15 * 60 * 1000);

	// The copy button copies the bare link, with no share sheet and no sentence around it.
	await page.getByRole('button', { name: 'Copy link' }).click();
	await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

	const other = await browser.newContext();
	const otherPage = await other.newPage();
	await otherPage.goto(link);
	await otherPage.getByRole('button', { name: 'Sign in as Ana' }).click();
	await expect(otherPage).toHaveURL('/');
	await expect(otherPage.getByRole('heading', { name: 'Hi, Ana' })).toBeVisible();
	await other.close();
});

test('"Sign out of this device" warns first, then revokes the session', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/settings');

	await page.getByText('Sign out of this device').click();
	await expect(page.getByText('there is no password to fall back on')).toBeVisible();
	expect(
		seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get()?.revokedAt
	).toBeNull();

	await page.getByRole('button', { name: 'Sign out', exact: true }).click();

	await expect(page).toHaveURL('/welcome');
	expect(
		seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get()?.revokedAt
	).toEqual(expect.any(Number));
	await page.goto('/settings');
	await expect(page).toHaveURL('/welcome');
});

test('a profile post that leaves a field out leaves that field alone', async ({
	page,
	context,
	baseURL
}) => {
	const ana = seedUser({ displayName: 'Ana', phone: '+15550100', reachNote: 'evenings' });
	await signIn(context, ana);

	const response = await page.request.post('/settings?/profile', {
		form: { displayName: 'Ana M' },
		headers: { origin: baseURL! }
	});

	expect(response.ok()).toBe(true);
	expect(stored(ana)).toMatchObject({
		displayName: 'Ana M',
		phone: '+15550100',
		reachNote: 'evenings'
	});
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('saving shows what was saved, and saving again changes nothing', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');

		await page.getByLabel('Name').fill('Ana M');
		await page.getByLabel('Phone number').fill('+1 555 0100');
		await page.getByLabel('How to reach me').fill('WhatsApp, evenings');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect(page.getByText('Saved.')).toBeVisible();
		await expect(page.getByLabel('Name')).toHaveValue('Ana M');
		await expect(page.getByLabel('Phone number')).toHaveValue('+15550100');
		await expect(page.getByLabel('How to reach me')).toHaveValue('WhatsApp, evenings');

		// The fields hold the new values, so a second Save cannot put the old ones back.
		await page.getByRole('button', { name: 'Save' }).click();
		await expect(page.getByText('Saved.')).toBeVisible();
		expect(stored(ana)).toMatchObject({
			displayName: 'Ana M',
			phone: '+15550100',
			reachNote: 'WhatsApp, evenings'
		});
	});

	test('a refused phone number keeps what was typed beside the saved name', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');

		await page.getByLabel('Name').fill('Ana M');
		await page.getByLabel('Phone number').fill('555 0100');
		await page.getByRole('button', { name: 'Save' }).click();

		await expect(page.getByText('Add your country code, e.g. +44')).toBeVisible();
		await expect(page.getByLabel('Name')).toHaveValue('Ana M');
		await expect(page.getByLabel('Phone number')).toHaveValue('555 0100');
		expect(stored(ana)).toMatchObject({ displayName: 'Ana M', phone: null });
	});

	test('signing out warns first, then revokes the session', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/settings');

		await page.getByText('Sign out of this device').click();
		await expect(page.getByText('there is no password to fall back on')).toBeVisible();
		await page.getByRole('button', { name: 'Sign out', exact: true }).click();

		await expect(page).toHaveURL('/welcome');
		expect(
			seedDb().select().from(sessions).where(eq(sessions.userId, ana.id)).get()?.revokedAt
		).toEqual(expect.any(Number));
		await page.goto('/settings');
		await expect(page).toHaveURL('/welcome');
	});
});
