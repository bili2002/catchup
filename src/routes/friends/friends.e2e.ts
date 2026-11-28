import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { users } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import { uniqueUsername } from '../../../e2e/accounts.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedDb, seedSlot, seedUser, signIn } from '../../../e2e/seed.ts';
import { title, tomorrowAt } from '../slots/[id]/slot-test-helpers.ts';

const NEW_LINK = 'You have a new link. The old one has stopped working.';
const SLOT_LINKS_STOPPED = 'Old slot links have stopped working.';

/** The person's invite token as stored now. */
function inviteTokenOf(user: { id: string }): string {
	return seedDb().select().from(users).where(eq(users.id, user.id)).get()!.inviteToken;
}

test('without a username and with no friends yet, the page explains and offers the invite link', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/friends');

	await expect(page.getByRole('heading', { name: 'Friends', level: 1 })).toBeVisible();
	await expect(page.getByText('Only your friends see the times you post')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Share your invite link' })).toBeVisible();
	// Under "Your invite link" there is the Share button and the way to get a new link. The link
	// itself is not printed, and no line explains it.
	const invite = page.getByRole('region', { name: 'Your invite link' });
	await expect(invite.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
	await expect(invite.getByText('Get a new link', { exact: true })).toBeVisible();
	await expect(page.getByText(ana.inviteToken)).toHaveCount(0);
	await expect(page.getByText('Anyone who opens this link')).toHaveCount(0);
});

test('friends are listed by name, with what they sign in with under it, and one can be removed after a confirm', async ({
	page,
	context
}) => {
	const mirasUsername = uniqueUsername('mira');
	const nikosUsername = uniqueUsername('niko.absent');
	const ana = seedUser({ displayName: 'Ana' });
	const mira = seedUser({ displayName: 'Mira', username: mirasUsername });
	// Bob joined before there were passwords: he has no username to show.
	const bob = seedUser({ displayName: 'Bob' });
	seedUser({ displayName: 'Niko', username: nikosUsername });
	befriend(ana, mira);
	befriend(ana, bob);
	await signIn(context, ana);
	await page.goto('/friends');
	await hydrated(page);

	const rows = page.getByRole('list').getByRole('listitem');
	// Only friends, by name: Niko joined but is not connected with Ana.
	await expect(rows).toContainText(['Bob', 'Mira']);
	// A friend's username, so that Ana can tell Mira hers when she forgets it. Nobody else's.
	await expect(rows.filter({ hasText: 'Mira' }).getByText(mirasUsername)).toBeVisible();
	await expect(rows.filter({ hasText: 'Bob' }).locator('.username')).toHaveCount(0);
	expect(await page.content()).not.toContain(nikosUsername);

	const bobRow = rows.filter({ hasText: 'Bob' });
	await expect(bobRow.getByRole('button', { name: 'Remove Bob' })).toBeHidden();
	await bobRow.getByText('Remove', { exact: true }).click();
	await expect(
		bobRow.getByText(
			"Remove Bob? You'll stop seeing each other's free slots. They can connect again with your invite link unless you get a new one."
		)
	).toBeVisible();
	// Nothing happens until the confirm.
	expect(areFriends(seedDb(), ana.id, bob.id)).toBe(true);

	await bobRow.getByRole('button', { name: 'Remove Bob' }).click();

	// Wait for Bob's row to go: `toContainText` with a list is content with a subset of the rows,
	// so by itself it passes while the post is still on its way and the database unchanged.
	await expect(rows).toHaveCount(1);
	await expect(rows).toContainText(['Mira']);
	expect(areFriends(seedDb(), ana.id, bob.id)).toBe(false);
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(true);
	// The row that had focus is gone: the outcome is announced and focus is on the heading.
	await expect(page.getByRole('status').filter({ hasText: 'Removed Bob.' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Friends', level: 1 })).toBeFocused();
});

test('the share button copies the invite link and says so', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	await signIn(context, ana);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	// No share sheet, as on a desktop browser: the clipboard is next in line.
	await page.addInitScript(() => Object.defineProperty(navigator, 'share', { value: undefined }));
	await page.goto('/friends');
	await hydrated(page);

	await page.getByRole('button', { name: 'Share' }).click();

	await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(copied).toContain('Join me on Catchup');
	expect(copied.endsWith(`http://localhost:4173/join/${ana.inviteToken}`)).toBe(true);
});

test('with a username and no friends yet, only the short link is offered: one card, one Share, no invite card', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', username: uniqueUsername('ana') });
	await signIn(context, ana);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	// No share sheet, as on a desktop browser: the clipboard is next in line.
	await page.addInitScript(() => Object.defineProperty(navigator, 'share', { value: undefined }));
	await page.goto('/friends');
	await hydrated(page);

	await expect(
		page.getByText(
			'Nobody here yet. Only your friends see the times you post, and you see only theirs.',
			{ exact: true }
		)
	).toBeVisible();
	// Nothing of the invite link: no card, no button, no sentence.
	await expect(page.getByRole('region', { name: 'Your invite link' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Share your invite link' })).toHaveCount(0);
	await expect(page.getByText('Get a new link', { exact: true })).toHaveCount(0);
	await expect(page.getByText('your invite link')).toHaveCount(0);
	// One card with one Share, quiet beside the empty state's own button. Neither link is printed.
	const link = page.getByRole('region', { name: 'Your link' });
	await expect(page.getByRole('button', { name: 'Share', exact: true })).toHaveCount(1);
	await expect(link.getByRole('button', { name: 'Share', exact: true })).not.toHaveClass(
		/btn-primary/
	);
	await expect(page.getByRole('button', { name: 'Share your link' })).toHaveClass(/btn-primary/);
	await expect(page.getByText(`/@${ana.username}`)).toHaveCount(0);
	await expect(page.getByText(ana.inviteToken)).toHaveCount(0);

	// Both send the short link.
	const shortLink = `Add me on Catchup: http://localhost:4173/@${ana.username}`;
	await page.getByRole('button', { name: 'Share your link' }).click();
	await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shortLink);
	await page.evaluate(() => navigator.clipboard.writeText(''));
	await link.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(link.getByRole('button', { name: 'Copied' })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shortLink);
});

test('with a username and friends, the one Share is primary and Remove does not mention the invite link', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana', username: uniqueUsername('ana') });
	const bob = seedUser({ displayName: 'Bob' });
	befriend(ana, bob);
	await signIn(context, ana);
	await page.goto('/friends');
	await hydrated(page);

	await expect(page.getByRole('region', { name: 'Your invite link' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Share your link' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Share', exact: true })).toHaveCount(1);
	await expect(
		page
			.getByRole('region', { name: 'Your link' })
			.getByRole('button', { name: 'Share', exact: true })
	).toHaveClass(/btn-primary/);

	const bobRow = page.getByRole('list').getByRole('listitem').filter({ hasText: 'Bob' });
	await bobRow.getByText('Remove', { exact: true }).click();
	await expect(
		bobRow.getByText("Remove Bob? You'll stop seeing each other's free slots.", { exact: true })
	).toBeVisible();
	await expect(bobRow.getByText('They can connect again')).toHaveCount(0);
});

test('without a username, there is no short link', async ({ page, context }) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await page.goto('/friends');
	await expect(page.getByRole('region', { name: 'Your invite link' })).toBeVisible();
	await expect(page.getByRole('region', { name: 'Your link' })).toHaveCount(0);
	await expect(page.getByText('Stop old slot links', { exact: true })).toHaveCount(0);
});

test('where sharing and copying are unavailable, the link is shown to copy by hand', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	// What a plain-http address looks like to the page.
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'share', { value: undefined });
		Object.defineProperty(navigator, 'clipboard', { value: undefined });
	});
	await page.goto('/friends');
	await hydrated(page);

	await page.getByRole('button', { name: 'Share', exact: true }).click();

	const field = page.getByLabel('Select the text and copy it');
	await expect(field).toHaveValue(new RegExp(`/join/${ana.inviteToken}$`));
	await expect(field).toHaveAttribute('readonly');
	// It does not appear silently: focus goes to it and a status line says where the text is.
	await expect(field).toBeFocused();
	await expect(page.getByRole('status').filter({ hasText: 'copy it by hand' })).toHaveCount(1);
});

test('getting a new link says so, the Share button sends the new one, and the old one stops working', async ({
	page,
	context
}) => {
	const ana = seedUser({ displayName: 'Ana' });
	await signIn(context, ana);
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	// No share sheet, as on a desktop browser: the clipboard is next in line.
	await page.addInitScript(() => Object.defineProperty(navigator, 'share', { value: undefined }));
	await page.goto('/friends');
	await hydrated(page);

	await page.getByText('Get a new link', { exact: true }).click();
	await expect(page.getByText('Links you already shared will stop working.')).toBeVisible();
	expect(seedDb().select().from(users).where(eq(users.id, ana.id)).get()?.inviteToken).toBe(
		ana.inviteToken
	);

	await page.getByRole('button', { name: 'Yes, get a new link' }).click();

	await expect(page.getByRole('status').filter({ hasText: NEW_LINK })).toBeVisible();
	const fresh = seedDb().select().from(users).where(eq(users.id, ana.id)).get()!.inviteToken;
	expect(fresh).not.toBe(ana.inviteToken);
	// Neither link is printed. What the button sends is the new one.
	await expect(page.getByText(fresh)).toHaveCount(0);
	await expect(page.getByText(ana.inviteToken)).toHaveCount(0);
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
	expect(
		(await page.evaluate(() => navigator.clipboard.readText())).endsWith(
			`http://localhost:4173/join/${fresh}`
		)
	).toBe(true);

	await page.goto(`/join/${ana.inviteToken}`);
	await expect(page.getByText('This invite link is no longer valid')).toBeVisible();
	await page.goto(`/join/${fresh}`);
	await expect(page.getByRole('heading', { name: 'This is your own invite link' })).toBeVisible();
});

test('with a username, stopping old slot links says so, and a slot link shared before connects nobody', async ({
	page,
	context,
	browser
}) => {
	const ana = seedUser({ displayName: 'Ana', username: uniqueUsername('ana') });
	const mira = seedUser({ displayName: 'Mira' });
	const slot = seedSlot(ana, { startsAt: tomorrowAt(18) });
	const shared = `/slots/${slot.id}?via=${ana.inviteToken}`;
	// Mira opened a slot link Ana shared earlier; she has not tapped it yet.
	const miras = await browser.newContext();
	await signIn(miras, mira);
	const miraPage = await miras.newPage();
	await miraPage.goto(shared);
	await hydrated(miraPage);
	await expect(title(miraPage)).toHaveText('Ana shared this with you');

	await signIn(context, ana);
	await page.goto('/friends');
	await hydrated(page);
	const link = page.getByRole('region', { name: 'Your link' });
	await link.getByText('Stop old slot links', { exact: true }).click();
	await expect(
		link.getByText('Slot links you already shared will stop connecting people.')
	).toBeVisible();
	expect(inviteTokenOf(ana)).toBe(ana.inviteToken);

	await link.getByRole('button', { name: 'Yes, stop them' }).click();

	await expect(link.getByRole('status').filter({ hasText: SLOT_LINKS_STOPPED })).toBeVisible();
	expect(inviteTokenOf(ana)).not.toBe(ana.inviteToken);

	// The page Mira still has open offers a connection the old link no longer grants.
	await miraPage.getByRole('button', { name: 'Connect and view' }).click();
	await expect(miraPage).toHaveURL(`/slots/${slot.id}`);
	await expect(title(miraPage)).toHaveText("That one's gone");
	expect(areFriends(seedDb(), ana.id, mira.id)).toBe(false);
	// Opened again, the old link is just a slot she may not see.
	await miraPage.goto(shared);
	await expect(title(miraPage)).toHaveText("That one's gone");
	await miras.close();
});

test.describe('without scripts (a tap before the page has started, or scripts that failed to load)', () => {
	test.use({ javaScriptEnabled: false });

	test('getting a new link says so, and the page holds the new one, not the one just replaced', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana' });
		await signIn(context, ana);
		await page.goto('/friends');

		await page.getByText('Get a new link', { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, get a new link' }).click();

		await expect(page.getByRole('status').filter({ hasText: NEW_LINK })).toBeVisible();
		const fresh = seedDb().select().from(users).where(eq(users.id, ana.id)).get()!.inviteToken;
		expect(fresh).not.toBe(ana.inviteToken);
		// What the Share button will send once the scripts do start is in the page's data: the
		// new link, and nothing of the old one.
		const source = await page.content();
		expect(source).toContain(`/join/${fresh}`);
		expect(source).not.toContain(ana.inviteToken);
	});

	test('with a username, stopping old slot links says so and replaces the token', async ({
		page,
		context
	}) => {
		const ana = seedUser({ displayName: 'Ana', username: uniqueUsername('ana') });
		await signIn(context, ana);
		await page.goto('/friends');

		await page.getByText('Stop old slot links', { exact: true }).click();
		await page.getByRole('button', { name: 'Yes, stop them' }).click();

		await expect(page.getByRole('status').filter({ hasText: SLOT_LINKS_STOPPED })).toBeVisible();
		expect(inviteTokenOf(ana)).not.toBe(ana.inviteToken);
	});

	test('removing a friend takes them off the list', async ({ page, context }) => {
		const ana = seedUser({ displayName: 'Ana' });
		const mira = seedUser({ displayName: 'Mira' });
		const bob = seedUser({ displayName: 'Bob' });
		befriend(ana, mira);
		befriend(ana, bob);
		await signIn(context, ana);
		await page.goto('/friends');

		const rows = page.getByRole('list').getByRole('listitem');
		await rows.filter({ hasText: 'Bob' }).getByText('Remove', { exact: true }).click();
		await page.getByRole('button', { name: 'Remove Bob' }).click();

		await expect(rows).toContainText(['Mira']);
		expect(areFriends(seedDb(), ana.id, bob.id)).toBe(false);
		expect(areFriends(seedDb(), ana.id, mira.id)).toBe(true);
	});
});
