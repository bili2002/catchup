// Test data for the Playwright tests. Works on the same SQLite file as the server under test
// (`DATABASE_URL`, set by playwright.config.ts) and goes through the real domain functions, so a
// seeded person is indistinguishable from one who joined.
//
//   import { befriend, seedMessage, seedSlot, seedUser, signIn } from '<relative path>/e2e/seed.ts';
//
// Use the synthetic names Ana, Bob, Mira, Niko, Teo and numbers like +15550100.

import type { BrowserContext } from '@playwright/test';
import { createSession, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { openDb, type Db } from '#lib/server/db/open.ts';
import type { Slot, User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';

export { FIXTURE_PASSWORD, FIXTURE_PASSWORD_HASH } from '#lib/server/db/fixtures.ts';

let db: Db | undefined;

/**
 * The database the server under test is using, opened without migrating: playwright.config.ts
 * waits for the server's /health, and answering that is what migrates the file.
 */
export function seedDb(): Db {
	if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
	db ??= openDb(process.env.DATABASE_URL);
	return db;
}

/**
 * A new person. `displayName` defaults to "Ana". With `username` and `password: FIXTURE_PASSWORD`
 * they can sign in with those (give browser-test usernames a random suffix: one database serves
 * every test); `isAdmin: true` makes them the owner.
 */
export function seedUser(input: Parameters<typeof insertUser>[1] = {}): User {
	return insertUser(seedDb(), input);
}

/** Makes two people friends. */
export function befriend(a: User, b: User): void {
	addFriendship(seedDb(), a.id, b.id, Date.now());
}

/**
 * A slot owned by `owner`, written straight to the table so it can start in any state. Defaults:
 * open, starting in an hour, one hour long. `claimedBy` (a user id) makes it claimed. On a
 * claimed slot, `openedAt` makes it opened to the mutual friends of the two, and `joiners` (user
 * ids, in the order they joined) seats those people on it, which also makes it opened. Nothing
 * here checks friendships: befriend the people first, as the rules would have required.
 */
export function seedSlot(owner: User, input: Parameters<typeof insertSlot>[2] = {}): Slot {
	return insertSlot(seedDb(), owner.id, input);
}

/**
 * A chat message on `slot` by `author`, written straight to the table: nothing checks that the
 * author is on the call. `at` (epoch milliseconds, default now) is its time: a joiner sees only
 * messages later than the moment they joined, and `seedSlot` seats joiners at the time it runs,
 * so give an explicit `at` on either side of that to test what a joiner may read. Returns its id.
 */
export function seedMessage(
	slot: Slot,
	author: User,
	input: Parameters<typeof insertMessage>[3] = {}
): string {
	return insertMessage(seedDb(), slot.id, author.id, input);
}

/** Signs the browser context in as `user`, as if that browser had joined or redeemed a link. */
export async function signIn(context: BrowserContext, user: User): Promise<void> {
	const token = createSession(seedDb(), user.id, Date.now());
	await context.addCookies([
		{
			name: SESSION_COOKIE,
			value: token,
			domain: 'localhost',
			path: '/',
			httpOnly: true,
			sameSite: 'Lax'
		}
	]);
}
