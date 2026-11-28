import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { SESSION_COOKIE } from '#lib/server/auth/index.ts';
import type { User } from '#lib/server/db/schema.ts';
import { TZ_COOKIE } from '#lib/time.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { asked, fakePush, subscriptionsOf } from '../../../../e2e/push.ts';
import { befriend, seedSlot, seedUser, signIn } from '../../../../e2e/seed.ts';
import { tomorrowAt } from './slot-test-helpers.ts';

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

/**
 * A person for these tests: one who has, or is about to get, friends and slots. The opposite of
 * `person()` in `e2e/push.ts`, and with the opposite rule: someone made here must never have a
 * push subscription on the server.
 */
function connected(displayName: string): User {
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
 * Opens `path` and waits until the line has had its chance to appear there: the page's scripts
 * have started, and everything the line waits for (the service worker, the browser's answer
 * about a subscription) is through. Only after this does "the line is not there" mean anything.
 *
 * `hydrated` goes by the `tz` cookie, which the layout writes each time it starts. The cookie is
 * taken away first, so that it tells of THIS page load and not of an earlier one.
 */
async function openAndLook(page: Page, path: string): Promise<void> {
	await page.context().clearCookies({ name: TZ_COOKIE });
	await page.goto(path);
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
	const ana = connected('Ana');
	const bob = connected('Bob');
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
	expect(await dataKeys(anas, claimed.id)).toEqual(['chat', 'notice', 'pushReady', 'slot', 'when']);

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
	expect(await dataKeys(bobs, claimed.id)).toEqual(['chat', 'notice', 'pushReady', 'slot', 'when']);
	expect(await asked(bobsPage)).toBe(0);
	await bobs.close();
});

test('a friend who only looks, a friend too late, and a stranger get no line and the data they always got', async ({
	browser
}) => {
	const ana = connected('Ana');
	const bob = connected('Bob');
	const mira = connected('Mira');
	const niko = connected('Niko');
	befriend(ana, bob);
	befriend(ana, mira);
	const open = seedSlot(ana);
	const claimed = seedSlot(ana, { startsAt: Date.now() + 3 * 60 * 60 * 1000, claimedBy: bob.id });

	// Mira is Ana's friend: she can claim the open one, and sees the other as taken.
	const miras = await browser.newContext();
	await signIn(miras, mira);
	await fakePush(miras);
	const page = await miras.newPage();
	await openAndLook(page, `/slots/${open.id}`);
	await expect(page.getByRole('button', { name: 'Claim this call' })).toBeVisible();
	await expect(nudge(page)).toHaveCount(0);
	await openAndLook(page, `/slots/${claimed.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Taken');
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
		await openAndLook(nikosPage, `/slots/${slot.id}`);
		await expect(nikosPage.getByRole('heading', { level: 1 })).toHaveText("That one's gone");
		await expect(nudge(nikosPage)).toHaveCount(0);
		expect(await dataKeys(nikos, slot.id)).toEqual(['notice', 'slot', 'when']);
	}
	await nikos.close();
});

test('a friend who joined a call is offered notifications; one who only may join gets no line and no key for it', async ({
	browser
}) => {
	const ana = connected('Ana');
	const bob = connected('Bob');
	const mira = connected('Mira');
	befriend(ana, bob);
	befriend(ana, mira);
	befriend(bob, mira);
	const toJoin = seedSlot(ana, {
		startsAt: tomorrowAt(18),
		claimedBy: bob.id,
		openedAt: Date.now()
	});
	const joined = seedSlot(ana, {
		startsAt: tomorrowAt(20),
		claimedBy: bob.id,
		joiners: [mira.id]
	});

	const miras = await browser.newContext();
	await signIn(miras, mira);
	await fakePush(miras);
	const page = await miras.newPage();
	await openAndLook(page, `/slots/${toJoin.id}`);
	await expect(page.getByRole('button', { name: 'Join', exact: true })).toBeVisible();
	await expect(nudge(page)).toHaveCount(0);
	// What the group screens show is all inside `slot`: the page's data has no key of theirs.
	expect(await dataKeys(miras, toJoin.id)).toEqual(['notice', 'slot', 'when']);
	// On the call, she is told when someone else comes or goes, and so is offered the line.
	await page.goto(`/slots/${joined.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("You're in");
	await expect(nudge(page)).toBeVisible();
	expect(await dataKeys(miras, joined.id)).toEqual(['chat', 'notice', 'pushReady', 'slot', 'when']);
	expect(await asked(page)).toBe(0);
	await miras.close();

	// Its two people keep the line, and their keys are the same whether it is opened or joined:
	// the chat, which only the people on a call are sent, and no key of the group screens.
	const anas = await browser.newContext();
	await signIn(anas, ana);
	for (const slot of [toJoin, joined]) {
		expect(await dataKeys(anas, slot.id)).toEqual(['chat', 'notice', 'pushReady', 'slot', 'when']);
	}
	await anas.close();
});

test('no line where notifications are already on in this browser', async ({ page, context }) => {
	const ana = connected('Ana');
	const bob = connected('Bob');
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

	await openAndLook(page, `/slots/${claimed.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("It's yours");

	await expect(nudge(page)).toHaveCount(0);
	// The line could have been there (this is the claimer's page), and the browser still holds
	// its subscription: the app's re-send was answered, not refused.
	expect(await page.evaluate(() => localStorage.getItem('e2e-subscription'))).not.toBeNull();
	await expect.poll(() => resent).toBeGreaterThan(0);
});

test('no line for someone who refused notifications', async ({ page, context }) => {
	const ana = connected('Ana');
	const slot = seedSlot(ana);
	await signIn(context, ana);
	await fakePush(context, { permission: 'denied' });

	await openAndLook(page, `/slots/${slot.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("You're free");

	await expect(nudge(page)).toHaveCount(0);
});

test('no line for someone who turned notifications off on this device, and the settings screen is as ever', async ({
	page,
	context
}) => {
	const ana = connected('Ana');
	const slot = seedSlot(ana);
	await signIn(context, ana);
	// Notifications are on in this browser to begin with. Ana has a slot, so the real server must
	// never hold a subscription of hers: its answers are played here, for the re-send and for
	// being told of the turn-off.
	await fakePush(context, { permission: 'granted', holds: true });
	const told: string[] = [];
	await context.route('**/api/push/**', async (route) => {
		told.push(new URL(route.request().url()).pathname);
		await route.fulfill({
			json: { userId: ana.id, notifyNewSlots: true, notifyActivity: true, lastSuccessAt: null }
		});
	});

	await openAndLook(page, '/settings/notifications');
	await page.getByRole('button', { name: 'Turn off on this device' }).click();
	const turnOn = page.getByRole('button', { name: 'Turn on notifications' });
	await expect(turnOn).toBeVisible();
	await expect.poll(() => told).toContain('/api/push/unsubscribe');

	// Off, permission still given, nothing held: the line would be offered, had she not said no.
	expect(await page.evaluate(() => localStorage.getItem('e2e-subscription'))).toBeNull();
	await openAndLook(page, `/slots/${slot.id}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText("You're free");
	await expect(nudge(page)).toHaveCount(0);

	// The notifications screen takes no notice: it still offers to turn them on, after a reload too.
	await openAndLook(page, '/settings/notifications');
	await expect(turnOn).toBeVisible();

	// Someone else on this browser made no such choice, and is offered the line on a slot of theirs.
	const bob = connected('Bob');
	const bobsSlot = seedSlot(bob);
	await context.clearCookies({ name: SESSION_COOKIE });
	await signIn(context, bob);
	await page.goto(`/slots/${bobsSlot.id}`);
	await expect(nudge(page)).toBeVisible();
	expect(await asked(page)).toBe(0);
});

test.describe('on an iPhone, in Safari and not on the Home Screen', () => {
	test.use({ userAgent: IPHONE });

	test('the line is there, and leads to "install first"', async ({ page, context }) => {
		const ana = connected('Ana');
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
		const ana = connected('Ana');
		const slot = seedSlot(ana);
		await signIn(context, ana);

		await page.goto(`/slots/${slot.id}`);

		await expect(page.getByRole('heading', { level: 1 })).toContainText("You're free");
		await expect(nudge(page)).toHaveCount(0);
	});
});
