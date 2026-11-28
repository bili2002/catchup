import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { User } from '#lib/server/db/schema.ts';
import { friendRequests } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import { holdPosts, uniqueUsername } from '../../../e2e/accounts.ts';
import { hydrated } from '../../../e2e/hydration.ts';
import { befriend, seedDb, seedUser, signIn } from '../../../e2e/seed.ts';

// Adding a friend by username: a request the other accepts. Every test has people of its own,
// and nobody here makes more than a few Adds: the lookup limit is never reached.

function person(displayName: string): User {
	return seedUser({ displayName, username: uniqueUsername(displayName.toLowerCase()) });
}

async function friendsPage(
	browser: import('@playwright/test').Browser,
	user: User,
	options: { javaScriptEnabled?: boolean } = {}
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext(options);
	await signIn(context, user);
	const page = await context.newPage();
	await page.goto('/friends');
	if (options.javaScriptEnabled !== false) await hydrated(page);
	return { context, page };
}

async function add(page: Page, typed: string): Promise<void> {
	await page.getByLabel('Username', { exact: true }).fill(typed);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
}

const requests = (page: Page) => page.getByRole('region', { name: 'Requests' });
const friendRows = (page: Page) => page.locator('ul.friends > li');

test('a request sent by username shows as Requested, and the other accepts it from their Friends page', async ({
	browser
}) => {
	const ana = person('Ana');
	const teo = person('Teo');
	const anas = await friendsPage(browser, ana);

	// Typed any old way: the username is found as it is stored.
	await add(anas.page, `  ${teo.username!.toUpperCase()} `);
	await expect(anas.page.getByText('Request sent', { exact: true })).toBeVisible();
	await expect(anas.page.getByLabel('Username', { exact: true })).toHaveValue('');
	const pending = anas.page.getByRole('listitem').filter({ hasText: 'Requested' });
	await expect(pending).toContainText(teo.username!);
	// What Ana typed, nothing of the person behind it.
	await expect(pending).not.toContainText('Teo');
	await expect(pending.getByRole('button', { name: `Cancel ${teo.username}` })).toBeVisible();
	await expect(requests(anas.page)).toHaveCount(0);

	const teos = await friendsPage(browser, teo);
	const asking = requests(teos.page).getByRole('listitem');
	await expect(asking).toHaveCount(1);
	await expect(asking).toContainText('Ana');
	await expect(asking).toContainText(ana.username!);
	await asking.getByRole('button', { name: 'Accept Ana' }).click();

	await expect(teos.page.getByRole('status').getByText("You're now friends")).toBeVisible();
	await expect(requests(teos.page)).toHaveCount(0);
	await expect(friendRows(teos.page)).toContainText(['Ana']);
	await expect(teos.page.getByRole('heading', { name: 'Friends', level: 1 })).toBeFocused();
	expect(areFriends(seedDb(), ana.id, teo.id)).toBe(true);

	await anas.page.reload();
	await expect(friendRows(anas.page)).toContainText(['Teo']);
	await expect(anas.page.getByText('Requested', { exact: true })).toHaveCount(0);
	await anas.context.close();
	await teos.context.close();
});

test('declining is silent: the sender’s page is the same, to the byte, before and after', async ({
	browser
}) => {
	const ana = person('Ana');
	const teo = person('Teo');
	const anas = await friendsPage(browser, ana);
	await add(anas.page, teo.username!);
	await expect(anas.page.getByText('Request sent', { exact: true })).toBeVisible();

	const seen = async () => [
		await (await anas.context.request.get('/friends')).text(),
		await (await anas.context.request.get('/friends/__data.json')).text()
	];
	const before = await seen();

	const teos = await friendsPage(browser, teo);
	await requests(teos.page).getByRole('button', { name: 'Decline Ana' }).click();
	await expect(requests(teos.page)).toHaveCount(0);
	// Nothing is said, and nobody is a friend.
	await expect(teos.page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(0);
	await expect(teos.page.getByRole('heading', { name: 'Friends', level: 1 })).toBeFocused();

	expect(await seen()).toEqual(before);
	expect(before[0]).toContain('Requested');
	expect(areFriends(seedDb(), ana.id, teo.id)).toBe(false);
	await anas.context.close();
	await teos.context.close();
});

test('a request can be cancelled, and then the other has nothing to answer', async ({
	browser
}) => {
	const ana = person('Ana');
	const teo = person('Teo');
	const anas = await friendsPage(browser, ana);
	await add(anas.page, teo.username!);
	await anas.page.getByRole('button', { name: `Cancel ${teo.username}` }).click();
	await expect(anas.page.getByText('Requested', { exact: true })).toHaveCount(0);
	await expect(anas.page.getByRole('heading', { name: 'Friends', level: 1 })).toBeFocused();

	const teos = await friendsPage(browser, teo);
	await expect(requests(teos.page)).toHaveCount(0);
	await anas.context.close();
	await teos.context.close();
});

test('adding someone who had already asked makes the two friends at once', async ({ browser }) => {
	const ana = person('Ana');
	const teo = person('Teo');
	seedDb()
		.insert(friendRequests)
		.values({ fromId: teo.id, toId: ana.id, createdAt: Date.now() })
		.run();
	const anas = await friendsPage(browser, ana);
	await expect(requests(anas.page)).toContainText('Teo');

	await add(anas.page, teo.username!);
	await expect(anas.page.getByText("You're now friends", { exact: true })).toBeVisible();
	await expect(requests(anas.page)).toHaveCount(0);
	await expect(friendRows(anas.page)).toContainText(['Teo']);
	await anas.context.close();
});

test('what cannot be sent says why under the field, and keeps what was typed', async ({
	browser
}) => {
	const ana = person('Ana');
	const mira = person('Mira');
	befriend(ana, mira);
	const { context, page } = await friendsPage(browser, ana);
	const field = page.getByLabel('Username', { exact: true });

	const typed = `${uniqueUsername('nobody')}.x`;
	// Held on its way: the text stays in the field meanwhile.
	const release = await holdPosts(page, '?/add');
	await add(page, typed);
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await expect(field).toHaveValue(typed);
	release();
	await expect(page.getByText('No one has that username', { exact: true })).toBeVisible();
	await expect(field).toHaveValue(typed);

	await add(page, ana.username!);
	await expect(page.getByText("That's you", { exact: true })).toBeVisible();
	await add(page, mira.username!);
	await expect(page.getByText("You're already friends", { exact: true })).toBeVisible();
	await expect(page.getByText('Requested', { exact: true })).toHaveCount(0);
	await context.close();
});

test('without scripts, a request is sent and accepted all the same', async ({ browser }) => {
	const ana = person('Ana');
	const teo = person('Teo');
	const anas = await friendsPage(browser, ana, { javaScriptEnabled: false });
	await add(anas.page, teo.username!);
	await expect(anas.page.getByText('Request sent', { exact: true })).toBeVisible();
	await expect(anas.page.getByText('Requested', { exact: true })).toBeVisible();

	const refused = 'no.one.is.called.this';
	await add(anas.page, refused);
	await expect(anas.page.getByText('No one has that username', { exact: true })).toBeVisible();
	await expect(anas.page.getByLabel('Username', { exact: true })).toHaveValue(refused);

	const teos = await friendsPage(browser, teo, { javaScriptEnabled: false });
	await requests(teos.page).getByRole('button', { name: 'Accept Ana' }).click();
	await expect(teos.page).toHaveURL(/\/friends\?connected=1$/);
	await expect(teos.page.getByText("You're now friends", { exact: true })).toBeVisible();
	await expect(friendRows(teos.page)).toContainText(['Ana']);
	await anas.context.close();
	await teos.context.close();
});

test('connecting through an invite link instead leaves no request on either Friends page', async ({
	browser
}) => {
	const ana = person('Ana');
	const teo = person('Teo');
	const anas = await friendsPage(browser, ana);
	await add(anas.page, teo.username!);
	await expect(anas.page.getByText('Request sent', { exact: true })).toBeVisible();

	const teos = await friendsPage(browser, teo);
	await teos.page.goto(`/join/${ana.inviteToken}`);
	await hydrated(teos.page);
	await teos.page.getByRole('button', { name: 'Connect with Ana' }).click();
	await teos.page.waitForURL((url) => !url.pathname.startsWith('/join'));

	await teos.page.goto('/friends');
	await expect(friendRows(teos.page)).toContainText(['Ana']);
	await expect(requests(teos.page)).toHaveCount(0);
	await anas.page.reload();
	await expect(friendRows(anas.page)).toContainText(['Teo']);
	await expect(anas.page.getByText('Requested', { exact: true })).toHaveCount(0);
	await anas.context.close();
	await teos.context.close();
});

test('accepting a request taken back meanwhile connects nobody and says nothing', async ({
	browser
}) => {
	const ana = person('Ana');
	const teo = person('Teo');
	const anas = await friendsPage(browser, ana);
	await add(anas.page, teo.username!);
	const teos = await friendsPage(browser, teo);
	await expect(requests(teos.page)).toHaveCount(1);

	await anas.page.getByRole('button', { name: `Cancel ${teo.username}` }).click();
	await expect(anas.page.getByText('Requested', { exact: true })).toHaveCount(0);

	await requests(teos.page).getByRole('button', { name: 'Accept Ana' }).click();
	await expect(requests(teos.page)).toHaveCount(0);
	await expect(teos.page.getByRole('heading', { name: 'Friends', level: 1 })).toBeFocused();
	await expect(teos.page.getByText("You're now friends")).toHaveCount(0);
	await expect(friendRows(teos.page)).toHaveCount(0);
	expect(areFriends(seedDb(), ana.id, teo.id)).toBe(false);
	await anas.context.close();
	await teos.context.close();
});
