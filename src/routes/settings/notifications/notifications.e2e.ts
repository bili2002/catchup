import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { eq, inArray } from 'drizzle-orm';
import { SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { pushSubscriptions, type User } from '#lib/server/db/schema.ts';
import { hydrated } from '../../../../e2e/hydration.ts';
import { seedDb, seedUser, signIn } from '../../../../e2e/seed.ts';

// Chromium under test has no push service to subscribe with, and a real one must never be
// called from a test. So the two browser features the page uses are played by the script below:
// the permission question and the push subscription. Everything else is real: the page, the
// service worker, the API and the database.
//
// NOTHING HERE MAY EVER REACH A PUSH SERVICE. The server under test has real keys and the real
// sender, and the made-up subscriptions name a real push service's host. Three rules keep every
// send from happening:
// - a person who is subscribed in a test never has a friend or a slot (use `person()`, never
//   `befriend` or `seedSlot` on them), so no slot change can be addressed to them;
// - every subscription a test made is deleted when it ends (`afterEach` below), so a later test
//   in the same run cannot inherit one;
// - no test taps "Send a test notification". What that button reports is covered by
//   `client.spec.ts`, and what the endpoint answers by `api.spec.ts`.

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const ANDROID =
	'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

type Fake = {
	/** What `Notification.permission` says before anybody is asked. */
	permission?: NotificationPermission;
	/** What the person answers when asked. */
	answer?: NotificationPermission;
	/** The push service the browser subscribes with. */
	host?: string;
};

/**
 * Plays the browser's permission prompt and push subscription in every page of the context.
 * Call before the page loads. The state lives in the page's storage, so it survives a reload as
 * a real browser's does; `asked(page)` says how often the permission question was put.
 */
async function fakePush(context: BrowserContext, fake: Fake = {}): Promise<void> {
	await context.addInitScript(
		({ permission, answer, host }) => {
			const base64url = (bytes: Uint8Array) =>
				btoa(String.fromCharCode(...bytes))
					.replace(/\+/g, '-')
					.replace(/\//g, '_')
					.replace(/=+$/, '');
			const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

			Object.defineProperty(Notification, 'permission', {
				get: () => localStorage.getItem('e2e-permission') ?? permission
			});
			Notification.requestPermission = () => {
				localStorage.setItem('e2e-asked', String(Number(localStorage.getItem('e2e-asked')) + 1));
				localStorage.setItem('e2e-permission', answer);
				return Promise.resolve(answer);
			};

			type Stored = { endpoint: string; keys: { p256dh: string; auth: string } };
			const held = (): PushSubscription | null => {
				const stored = JSON.parse(
					localStorage.getItem('e2e-subscription') ?? 'null'
				) as Stored | null;
				if (!stored) return null;
				return {
					endpoint: stored.endpoint,
					toJSON: () => ({ ...stored, expirationTime: null }),
					unsubscribe: () => {
						localStorage.removeItem('e2e-subscription');
						return Promise.resolve(true);
					}
				} as unknown as PushSubscription;
			};
			PushManager.prototype.getSubscription = () => Promise.resolve(held());
			PushManager.prototype.subscribe = async () => {
				// A real P-256 public key (the server checks it is one) and a 16-byte auth secret.
				const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
					'deriveBits'
				]);
				const key = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
				const stored: Stored = {
					endpoint: `https://${host}/fcm/send/e2e-${base64url(random(18))}`,
					keys: { p256dh: base64url(key), auth: base64url(random(16)) }
				};
				localStorage.setItem('e2e-subscription', JSON.stringify(stored));
				return held()!;
			};
		},
		{
			permission: fake.permission ?? 'default',
			answer: fake.answer ?? 'granted',
			host: fake.host ?? 'fcm.googleapis.com'
		}
	);
}

function asked(page: Page): Promise<number> {
	return page.evaluate(() => Number(localStorage.getItem('e2e-asked')));
}

/** Everyone this file's current test seeded: their subscriptions are deleted when it ends. */
const seeded: User[] = [];

/** A person for a test that subscribes. Friendless and without slots, and kept that way. */
function person(displayName: string): User {
	const user = seedUser({ displayName });
	seeded.push(user);
	return user;
}

test.afterEach(() => {
	const ids = seeded.splice(0).map((user) => user.id);
	if (ids.length > 0) {
		seedDb().delete(pushSubscriptions).where(inArray(pushSubscriptions.userId, ids)).run();
	}
});

function subscriptionsOf(user: User) {
	return seedDb()
		.select()
		.from(pushSubscriptions)
		.where(eq(pushSubscriptions.userId, user.id))
		.all();
}

// What the last test uses of a service worker's world: this file is checked with a page's types,
// which have neither.
type WorkerScope = {
	dispatchEvent(event: Event): boolean;
	registration: {
		showNotification(title: string, options?: Omit<Shown, 'title'>): Promise<void>;
	};
};
declare const PushEvent: new (
	type: string,
	init?: { data?: string }
) => Event & { waitUntil(work: Promise<unknown>): void };

const turnOnButton = (page: Page) => page.getByRole('button', { name: 'Turn on notifications' });

test.describe('on Android', () => {
	test.use({ userAgent: ANDROID });

	test('nothing asks until the button is tapped; then on, two switches, and off again', async ({
		page,
		context
	}) => {
		const ana = person('Ana');
		await signIn(context, ana);
		await fakePush(context);
		await page.goto('/');
		await hydrated(page);
		await page.goto('/settings');

		await page.getByRole('link', { name: 'Set up notifications' }).click();
		await expect(page).toHaveURL('/settings/notifications');
		await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
		await expect(turnOnButton(page)).toBeVisible();
		// Three pages opened, and the browser's question was never put.
		expect(await asked(page)).toBe(0);
		expect(subscriptionsOf(ana)).toEqual([]);

		await turnOnButton(page).click();

		const newSlots = page.getByRole('switch', { name: 'A friend is free' });
		const activity = page.getByRole('switch', { name: 'Activity on my slots and claims' });
		await expect(newSlots).toBeChecked();
		await expect(activity).toBeChecked();
		await expect(page.getByText('Notifications are on for this device.')).toBeVisible();
		// The button that was tapped is gone: focus is on what took its place, not lost.
		await expect(page.getByRole('heading', { name: 'On for this device' })).toBeFocused();
		await expect(page.getByText('Nothing delivered to this device yet.')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Send a test notification' })).toBeVisible();
		expect(await asked(page)).toBe(1);
		const [made] = subscriptionsOf(ana);
		expect(made).toMatchObject({ notifyNewSlots: true, notifyActivity: true });
		expect(made.endpoint).toMatch(/^https:\/\/fcm\.googleapis\.com\/fcm\/send\/e2e-/);
		expect(subscriptionsOf(ana)).toHaveLength(1);

		// A switch is saved the moment it is flipped.
		await newSlots.click();
		await expect(newSlots).not.toBeChecked();
		await expect.poll(() => subscriptionsOf(ana)[0]?.notifyNewSlots).toBe(false);
		// Saving a switch never takes focus off it, and it is usable again once saved.
		await expect(newSlots).toBeFocused();
		await expect(newSlots).not.toHaveAttribute('aria-disabled', 'true');
		await expect(newSlots).toBeEnabled();
		expect(subscriptionsOf(ana)[0].notifyActivity).toBe(true);

		// Opening the app again finds it on, with the switches as they were left, and asks nothing.
		await page.reload();
		await expect(newSlots).not.toBeChecked();
		await expect(activity).toBeChecked();
		expect(subscriptionsOf(ana)).toHaveLength(1);
		expect(await asked(page)).toBe(1);

		await page.getByRole('button', { name: 'Turn off on this device' }).click();
		await expect(turnOnButton(page)).toBeVisible();
		await expect(turnOnButton(page)).toBeFocused();
		await expect(page.getByText('Notifications are off for this device.')).toBeVisible();
		await expect.poll(() => subscriptionsOf(ana)).toEqual([]);

		// And off stays off: the app does not turn them back on by itself.
		await page.reload();
		await expect(turnOnButton(page)).toBeVisible();
		expect(subscriptionsOf(ana)).toEqual([]);
	});

	test('a refusal is explained with the way back, and not asked about again', async ({
		page,
		context
	}) => {
		const ana = person('Ana');
		await signIn(context, ana);
		await fakePush(context, { answer: 'denied' });
		await page.goto('/settings/notifications');
		await hydrated(page);

		await turnOnButton(page).click();

		await expect(
			page.getByText('Notifications are blocked for Catchup on this device')
		).toBeVisible();
		await expect(
			page.getByText('Notifications are blocked for Catchup on this device')
		).toBeFocused();
		await expect(
			page.getByText(
				'tap the icon at the left of the address bar, then Permissions → Notifications'
			)
		).toBeVisible();
		await expect(turnOnButton(page)).toHaveCount(0);
		expect(subscriptionsOf(ana)).toEqual([]);

		await page.reload();
		await expect(
			page.getByText('Notifications are blocked for Catchup on this device')
		).toBeVisible();
		await expect(turnOnButton(page)).toHaveCount(0);
		expect(await asked(page)).toBe(1);
	});

	test('a push service that is not on the list is named, and nothing is turned on', async ({
		page,
		context
	}) => {
		const ana = person('Ana');
		await signIn(context, ana);
		await fakePush(context, { host: 'push.example.org' });
		await page.goto('/settings/notifications');
		await hydrated(page);

		await turnOnButton(page).click();

		await expect(
			page.getByText("This browser's push service, push.example.org, isn't on Catchup's list yet.")
		).toBeVisible();
		await expect(turnOnButton(page)).toBeVisible();
		// The button is still there, and still where the keyboard is.
		await expect(turnOnButton(page)).toBeFocused();
		expect(subscriptionsOf(ana)).toEqual([]);
		// The browser's own subscription was dropped again: the screen and the server agree.
		expect(await page.evaluate(() => localStorage.getItem('e2e-subscription'))).toBeNull();
	});

	test("the next person on the same browser does not inherit the last one's notifications", async ({
		page,
		context
	}) => {
		const ana = person('Ana');
		const bob = person('Bob');
		await signIn(context, ana);
		await fakePush(context);
		await page.goto('/settings/notifications');
		await hydrated(page);
		await turnOnButton(page).click();
		await expect(page.getByRole('switch', { name: 'A friend is free' })).toBeChecked();
		expect(subscriptionsOf(ana)).toHaveLength(1);

		// Bob signs in on this browser, which still holds the subscription Ana made.
		await context.clearCookies({ name: SESSION_COOKIE });
		await signIn(context, bob);
		await page.goto('/settings/notifications');

		await expect(turnOnButton(page)).toBeVisible();
		expect(subscriptionsOf(bob)).toEqual([]);
		await expect
			.poll(() => page.evaluate(() => localStorage.getItem('e2e-subscription')))
			.toBeNull();
	});
});

test.describe('on an iPhone, in Safari and not on the Home Screen', () => {
	test.use({ userAgent: IPHONE });

	test('says to install first, links to the guide, and offers no button', async ({
		page,
		context
	}) => {
		const ana = person('Ana');
		await signIn(context, ana);
		// Safari in a tab has neither of these; an installed app has both.
		await context.addInitScript(() => {
			Reflect.deleteProperty(window, 'PushManager');
			Reflect.deleteProperty(window, 'Notification');
		});
		await page.goto('/settings/notifications');
		await hydrated(page);

		await expect(
			page.getByText(
				'On an iPhone or iPad, notifications work only once Catchup is on your Home Screen.'
			)
		).toBeVisible();
		await expect(turnOnButton(page)).toHaveCount(0);
		await page.getByRole('link', { name: 'How to install' }).click();
		await expect(page).toHaveURL('/settings/install');
	});
});

type Shown = { title: string; body?: string; tag?: string; data?: unknown; renotify?: boolean };

test('the service worker shows a notification for every push, readable or not, and tells the open page', async ({
	page,
	context
}) => {
	const ana = person('Ana');
	await signIn(context, ana);
	await page.goto('/settings');
	await page.evaluate(async () => {
		await navigator.serviceWorker.ready;
		const heard: unknown[] = [];
		navigator.serviceWorker.addEventListener('message', (event) => heard.push(event.data));
		Object.assign(window, { heard });
	});
	const heard = () => page.evaluate(() => (window as unknown as { heard: unknown[] }).heard);
	const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));

	// The browser under test refuses to show any notification, so the worker's call to show one
	// is caught here instead. What it would have shown is exactly what it asked for.
	const shown = await worker.evaluate(
		async (pushes) => {
			const scope = self as unknown as WorkerScope;
			const asked: Shown[] = [];
			scope.registration.showNotification = (title, options) => {
				asked.push({ title, ...options });
				return Promise.resolve();
			};
			for (const data of pushes) {
				await new Promise<void>((resolve) => {
					const event = new PushEvent('push', data === null ? {} : { data });
					// An event made by a script may not use the real `waitUntil` (the browser refuses
					// it). This one takes its place and says when the handler's work is done.
					event.waitUntil = (work: Promise<unknown>) => void work.finally(resolve);
					scope.dispatchEvent(event);
				});
			}
			return asked;
		},
		[
			JSON.stringify({
				title: 'Bob will call you 18:00–19:00',
				body: 'Tap to see how to reach Bob.',
				tag: 'slot-abc',
				url: '/slots/abc'
			}),
			JSON.stringify({ title: 'Somewhere else', tag: 'test', url: 'https://evil.example/' }),
			'not json',
			null
		]
	);

	const fallback = {
		title: 'Catchup',
		body: 'Something changed. Open Catchup to see.',
		tag: 'catchup',
		data: { url: '/' }
	};
	expect(shown).toMatchObject([
		{
			title: 'Bob will call you 18:00–19:00',
			body: 'Tap to see how to reach Bob.',
			tag: 'slot-abc',
			data: { url: '/slots/abc' },
			// A later notification about the same slot replaces this one and still buzzes.
			renotify: true
		},
		// A tap can only ever open a page of this site.
		{ title: 'Somewhere else', body: '', tag: 'test', data: { url: '/' } },
		fallback,
		fallback
	]);
	await expect.poll(heard).toEqual(
		['slot-abc', 'test', 'catchup', 'catchup'].map((tag) => ({
			type: 'catchup-push',
			tag,
			shown: true,
			reason: ''
		}))
	);

	// Left to the browser, which refuses: the open page hears that too, with the reason.
	await worker.evaluate(async () => {
		const scope = self as unknown as WorkerScope;
		Reflect.deleteProperty(scope.registration, 'showNotification');
		await new Promise<void>((resolve) => {
			const event = new PushEvent('push', { data: '{"title":"Catchup test","tag":"test"}' });
			event.waitUntil = (work: Promise<unknown>) => void work.finally(resolve);
			scope.dispatchEvent(event);
		});
	});
	await expect
		.poll(async () => (await heard()).at(-1))
		.toMatchObject({
			type: 'catchup-push',
			tag: 'test',
			shown: false,
			reason: expect.stringContaining('permission')
		});
});
