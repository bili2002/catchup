import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { User } from '#lib/server/db/schema.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { asked, fakePush, subscriptionsOf } from '../../../../e2e/push.ts';
import { befriend, seedSlot, seedUser, signIn } from '../../../../e2e/seed.ts';

// The one quiet line under a slot: "Want to hear about this straight away? Turn on notifications".
//
// The people here have friends and slots, so by the rules in `e2e/push.ts` none of them may ever
// have a push subscription on the server: the server under test would really send to it. Where a
// test needs a subscribed browser, the subscription is held in the browser only and the server's
// answer to it is played by the test. `afterEach` checks that no row was made.

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const NUDGE = 'Want to hear about this straight away? Turn on notifications';

const everyone: User[] = [];

function seedPerson(displayName: string): User {
	const user = seedUser({ displayName, phone: '+15550100' });
	everyone.push(user);
	return user;
}

test.afterEach(() => {
	for (const user of everyone.splice(0)) expect(subscriptionsOf(user)).toEqual([]);
});

function nudge(page: Page) {
	return page.getByText(NUDGE);
}

/**
 * Waits until the line has had its chance to appear: the page's scripts run, and everything the
 * line waits for (the service worker, the browser's answer about a subscription) is through.
 */
async function looked(page: Page): Promise<void> {
	await hydrated(page);
	await page.evaluate(async () => {
		await navigator.serviceWorker.ready;
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

/** The keys of the data the slot's page is given, as the app fetches it between pages. */
async function dataKeys(context: BrowserContext, slotId: string): Promise<string[]> {
	const response = await context.request.get(`/slots/${slotId}/__data.json`);
	expect(response.status()).toBe(200);
	const body = (await response.json()) as { nodes: ({ data?: unknown[] } | null)[] };
	// The page's node is the last; its first entry maps each key to where its value is.
	return Object.keys(body.nodes.at(-1)!.data![0] as object).sort();
}

test('the owner and the claimer are offered notifications, and nothing asks for permission', async ({
	browser
}) => {
	const ana = seedPerson('Ana');
	const bob = seedPerson('Bob');
	befriend(ana, bob);
	const open = seedSlot(ana);
	const claimed = seedSlot(ana, { startsAt: Date.now() + 3 * 60 * 60 * 1000, claimedBy: bob.id });
	const released = seedSlot(ana, { startsAt: Date.now() + 5 * 60 * 60 * 1000, releasedBy: bob.id });

	const anas = await browser.newContext();
	await signIn(anas, ana);
	await fakePush(anas);
	const page = await anas.newPage();
	// Her own slot: open, taken by Bob, and given back by Bob.
	for (const slot of [open, claimed, released]) {
		await page.goto(`/slots/${slot.id}`);
		await expect(nudge(page)).toBeVisible();
	}
	// It comes after the slot, and it is a link, big enough for a thumb.
	const link = page.getByRole('link', { name: 'Turn on notifications' });
	expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	expect(await dataKeys(anas, open.id)).toEqual(['notice', 'pushReady', 'share', 'slot', 'when']);
	expect(await dataKeys(anas, claimed.id)).toEqual(['notice', 'pushReady', 'slot', 'when']);

	await link.click();
	await expect(page).toHaveURL('/settings/notifications');
	await expect(page.getByRole('button', { name: 'Turn on notifications' })).toBeVisible();
	// Four pages, and the browser's question was never put: only that button puts it.
	expect(await asked(page)).toBe(0);
	await anas.close();

	const bobs = await browser.newContext();
	await signIn(bobs, bob);
	await fakePush(bobs);
	const bobsPage = await bobs.newPage();
	await bobsPage.goto(`/slots/${claimed.id}`);
	await expect(bobsPage.getByRole('heading', { level: 1 })).toContainText("It's yours");
	await expect(nudge(bobsPage)).toBeVisible();
	expect(await dataKeys(bobs, claimed.id)).toEqual(['notice', 'pushReady', 'slot', 'when']);
	expect(await asked(bobsPage)).toBe(0);
	await bobs.close();
});

test('a friend who only looks, a friend too late, and a stranger get no line and the data they always got', async ({
	browser
}) => {
	const ana = seedPerson('Ana');
	const bob = seedPerson('Bob');
	const mira = seedPerson('Mira');
	const niko = seedPerson('Niko');
	befriend(ana, bob);
	befriend(ana, mira);
	const open = seedSlot(ana);
	const claimed = seedSlot(ana, { startsAt: Date.now() + 3 * 60 * 60 * 1000, claimedBy: bob.id });

	// Mira is Ana's friend: she can claim the open one, and sees the other as taken.
	const miras = await browser.newContext();
	await signIn(miras, mira);
	await fakePush(miras);
	const page = await miras.newPage();
	await page.goto(`/slots/${open.id}`);
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
	await looked(page);
	await expect(nudge(page)).toHaveCount(0);
	await page.goto(`/slots/${claimed.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Taken');
	await looked(page);
	await expect(nudge(page)).toHaveCount(0);
	for (const slot of [open, claimed]) {
		expect(await dataKeys(miras, slot.id)).toEqual(['notice', 'slot', 'when']);
	}
	await miras.close();

	// Niko knows nobody here: both are "gone" to him.
	const nikos = await browser.newContext();
	await signIn(nikos, niko);
	await fakePush(nikos);
	const nikosPage = await nikos.newPage();
	for (const slot of [open, claimed]) {
		await nikosPage.goto(`/slots/${slot.id}`);
		await expect(nikosPage.getByRole('heading', { level: 1 })).toHaveText("That one's gone");
		await looked(nikosPage);
		await expect(nudge(nikosPage)).toHaveCount(0);
		expect(await dataKeys(nikos, slot.id)).toEqual(['notice', 'slot', 'when']);
	}
	await nikos.close();
});

test('no line where notifications are already on in this browser', async ({ page, context }) => {
	const ana = seedPerson('Ana');
	const bob = seedPerson('Bob');
	befriend(ana, bob);
	const claimed = seedSlot(ana, { claimedBy: bob.id });
	await signIn(context, bob);
	// On, as far as the browser goes: permission given and a subscription held. The server's part
	// is played here (Bob has a friend, so the real server must never hold a subscription of
	// his): it answers the app's re-send as it would for a subscription it knows.
	await fakePush(context, { permission: 'granted', holds: true });
	let resent = 0;
	await context.route('**/api/push/**', async (route) => {
		resent++;
		await route.fulfill({
			json: { userId: bob.id, notifyNewSlots: true, notifyActivity: true, lastSuccessAt: null }
		});
	});

	await page.goto(`/slots/${claimed.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("It's yours");
	await looked(page);

	await expect(nudge(page)).toHaveCount(0);
	// The line could have been there (this is the claimer's page), and the browser still holds
	// its subscription: the app's re-send was answered, not refused.
	expect(await page.evaluate(() => localStorage.getItem('e2e-subscription'))).not.toBeNull();
	expect(resent).toBeGreaterThan(0);
});

test('no line for someone who refused notifications', async ({ page, context }) => {
	const ana = seedPerson('Ana');
	const slot = seedSlot(ana);
	await signIn(context, ana);
	await fakePush(context, { permission: 'denied' });

	await page.goto(`/slots/${slot.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("You're free");
	await looked(page);

	await expect(nudge(page)).toHaveCount(0);
});

test.describe('on an iPhone, in Safari and not on the Home Screen', () => {
	test.use({ userAgent: IPHONE });

	test('the line is there, and leads to "install first"', async ({ page, context }) => {
		const ana = seedPerson('Ana');
		const slot = seedSlot(ana);
		await signIn(context, ana);
		// Safari in a tab has neither of these; an installed app has both.
		await context.addInitScript(() => {
			Reflect.deleteProperty(window, 'PushManager');
			Reflect.deleteProperty(window, 'Notification');
		});

		await page.goto(`/slots/${slot.id}`);
		await expect(nudge(page)).toBeVisible();

		await page.getByRole('link', { name: 'Turn on notifications' }).click();
		await expect(page).toHaveURL('/settings/notifications');
		await expect(
			page.getByText(
				'On an iPhone or iPad, notifications work only once Catchup is on your Home Screen.'
			)
		).toBeVisible();
	});
});

test.describe('without scripts', () => {
	test.use({ javaScriptEnabled: false });

	test('the line is not there: it could not know whether it is of use', async ({
		page,
		context
	}) => {
		const ana = seedPerson('Ana');
		const slot = seedSlot(ana);
		await signIn(context, ana);

		await page.goto(`/slots/${slot.id}`);

		await expect(page.getByRole('heading', { level: 1 })).toContainText("You're free");
		await expect(nudge(page)).toHaveCount(0);
	});
});
