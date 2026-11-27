// Push in the browser tests: the browser's side is played, the server's is real.
//
// NOTHING IN A BROWSER TEST MAY EVER REACH A PUSH SERVICE. The server under test has real keys
// and the real sender (see `playwright.config.ts`), and the made-up subscriptions below name a
// real push service's host. Three rules keep every send from happening, in every test file:
// - a person who has a subscription ON THE SERVER never has a friend or a slot (make them with
//   `person()`; never `befriend` or `seedSlot` on them), so no slot change can be addressed to
//   them;
// - every subscription a test made is deleted when it ends: `test.afterEach(deleteSubscriptions)`
//   in each file that uses `person()`, so a later test in the same run cannot inherit one;
// - no test taps "Send a test notification".
// A test about people who do have friends and slots (the slot page's nudge) may only ever hold a
// subscription in the browser (`fakePush` with `holds`), with the server's answer to it played by
// the test (`page.route`), so that no row is made.

import type { BrowserContext, Page } from '@playwright/test';
import { eq, inArray } from 'drizzle-orm';
import { pushSubscriptions, type User } from '#lib/server/db/schema.ts';
import { seedDb, seedUser } from './seed.ts';

export type FakePush = {
	/** What `Notification.permission` says before anybody is asked. */
	permission?: NotificationPermission;
	/** What the person answers when asked. */
	answer?: NotificationPermission;
	/** The push service the browser subscribes with. */
	host?: string;
	/**
	 * The browser starts out holding a subscription, as if made before the test began. Its keys
	 * are deliberately NOT real keys: the real server refuses them, so even a test that forgot
	 * to play the server's answer could not put a row there. Use it only together with a
	 * `route` that answers `/api/push/**` in the server's place, and never "fix" the keys.
	 */
	holds?: boolean;
};

/**
 * Plays the browser's permission prompt and push subscription in every page of the context.
 * Call before the page loads. The state lives in the page's storage, so it survives a reload as
 * a real browser's does; `asked(page)` says how often the permission question was put.
 */
export async function fakePush(context: BrowserContext, fake: FakePush = {}): Promise<void> {
	await context.addInitScript(
		({ permission, answer, host, holds }) => {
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
			if (holds && localStorage.getItem('e2e-held') === null) {
				// Once: a subscription the page drops must stay dropped over a reload.
				localStorage.setItem('e2e-held', 'yes');
				localStorage.setItem(
					'e2e-subscription',
					JSON.stringify({
						endpoint: `https://${host}/fcm/send/e2e-held`,
						keys: { p256dh: 'held', auth: 'held' }
					})
				);
			}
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
			host: fake.host ?? 'fcm.googleapis.com',
			holds: fake.holds ?? false
		}
	);
}

/** How often a page of this context put the browser's permission question. */
export function asked(page: Page): Promise<number> {
	return page.evaluate(() => Number(localStorage.getItem('e2e-asked')));
}

/** Everyone the current test made with `person()`: their subscriptions are deleted when it ends. */
const seeded: User[] = [];

/** A person for a test that subscribes. Friendless and without slots, and kept that way. */
export function person(displayName: string): User {
	const user = seedUser({ displayName });
	seeded.push(user);
	return user;
}

/** For `test.afterEach`: deletes the subscriptions of everyone the test made with `person()`. */
export function deleteSubscriptions(): void {
	const ids = seeded.splice(0).map((user) => user.id);
	if (ids.length > 0) {
		seedDb().delete(pushSubscriptions).where(inArray(pushSubscriptions.userId, ids)).run();
	}
}

/** The subscriptions the server holds for `user`. */
export function subscriptionsOf(user: User) {
	return seedDb()
		.select()
		.from(pushSubscriptions)
		.where(eq(pushSubscriptions.userId, user.id))
		.all();
}
