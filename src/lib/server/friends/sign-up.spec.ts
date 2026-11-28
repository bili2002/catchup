import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scryptCalls } from '#lib/server/accounts/fixtures.ts';
import { verifySignIn } from '#lib/server/accounts/verify-sign-in.ts';
import { UNKNOWN_ADDRESS } from '#lib/server/client-address.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, passwords, users } from '#lib/server/db/schema.ts';
import {
	joinByInvite,
	SIGN_UP_ADDRESS_LIMIT,
	SIGN_UP_ADDRESS_WINDOW_MS,
	SIGN_UP_LIMIT_MESSAGE,
	SIGN_UP_TOTAL_LIMIT,
	SIGN_UP_TOTAL_WINDOW_MS,
	signUp
} from '#lib/server/friends/invites.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));

vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});
vi.setConfig({ testTimeout: 30_000 });

const NOW = Date.UTC(2026, 10, 28, 12, 0);
const PASSWORD = 'tomato soup 42';
const ADDRESS = '203.0.113.7';
const closed = { ok: false, error: { code: 'refused', message: SIGN_UP_LIMIT_MESSAGE } };

let counter = 0;
/** A sign-up as typed, with a username nobody has. */
function typed(name = 'Mira', overrides: { username?: string; password?: string } = {}) {
	counter += 1;
	return {
		displayName: name,
		credentials: { username: `someone.${counter}`, password: PASSWORD, ...overrides }
	};
}

/** A database with the owner in it, as every running Catchup has. */
function withOwner(): { db: Db; ana: ReturnType<typeof insertUser> } {
	const db = createTestDb();
	const ana = insertUser(db, { displayName: 'Ana', isAdmin: true }, NOW);
	return { db, ana };
}

const people = (db: Db) => db.select().from(users).all().length;

beforeEach(() => {
	resetRateLimits();
	scryptCalls.reset();
});

describe('signUp', () => {
	it('creates a person who is not the owner and is nobody’s friend, who can sign in', async () => {
		const { db } = withOwner();
		insertUser(db, { displayName: 'Bob' }, NOW);

		const made = await signUp(
			db,
			{
				displayName: ' Mira ',
				tz: 'Europe/Sofia',
				credentials: { username: ' Mira.M ', password: PASSWORD }
			},
			ADDRESS,
			NOW
		);

		expect(made).toMatchObject({
			ok: true,
			value: { displayName: 'Mira', username: 'mira.m', isAdmin: false, tz: 'Europe/Sofia' }
		});
		if (!made.ok) return;
		expect(scryptCalls.count).toBe(1);
		expect(db.select().from(friendships).all()).toEqual([]);
		expect(
			db
				.select()
				.from(passwords)
				.all()
				.map((row) => row.userId)
		).toContain(made.value.id);
		expect(JSON.stringify(made)).not.toContain(PASSWORD);
		expect(JSON.stringify(made)).not.toContain('scrypt');
		const signedIn = await verifySignIn(
			db,
			{ username: 'MIRA.M', password: PASSWORD },
			'192.0.2.1',
			NOW
		);
		expect(signedIn).toMatchObject({ ok: true, value: { id: made.value.id, isAdmin: false } });
	});

	it('is refused on an empty database, which only the setup link can start: that still makes the owner', async () => {
		const db = createTestDb();

		expect(await signUp(db, typed(), ADDRESS, NOW)).toEqual(closed);
		expect(people(db)).toBe(0);
		expect(scryptCalls.count).toBe(0);

		const owner = await joinByInvite(
			db,
			null,
			{ displayName: 'Ana', credentials: { username: 'ana.a', password: PASSWORD } },
			ADDRESS,
			NOW
		);
		expect(owner).toMatchObject({ ok: true, value: { isAdmin: true } });

		// And once somebody exists, a sign-up is never the owner.
		expect(await signUp(db, typed(), ADDRESS, NOW)).toMatchObject({
			ok: true,
			value: { isAdmin: false }
		});
		expect(
			db
				.select()
				.from(users)
				.all()
				.filter((user) => user.isAdmin)
		).toHaveLength(1);
	});

	it('refuses with the same codes and messages as joining through an invite', async () => {
		const { db, ana } = withOwner();
		insertUser(db, { displayName: 'Bob', username: 'bob.b' }, NOW);
		const cases = [
			{ displayName: '   ', credentials: { username: 'fresh.one', password: PASSWORD } },
			{ displayName: 'Mira', credentials: { username: 'a', password: PASSWORD } },
			{ displayName: 'Mira', credentials: { username: 'has space', password: PASSWORD } },
			{ displayName: 'Mira', credentials: { username: 'admin', password: PASSWORD } },
			{ displayName: 'Mira', credentials: { username: 'fresh.two', password: 'short' } },
			{ displayName: 'Mira', credentials: { username: 'fresh.three', password: 'fresh.three' } },
			{ displayName: 'Mira', credentials: { username: 'bob.b', password: PASSWORD } }
		];
		for (const input of cases) {
			resetRateLimits();
			const viaSignUp = await signUp(db, input, ADDRESS, NOW);
			const viaInvite = await joinByInvite(db, ana.id, input, ADDRESS, NOW);
			expect(viaSignUp.ok, JSON.stringify(input)).toBe(false);
			expect(viaSignUp, JSON.stringify(input)).toEqual(viaInvite);
		}
		expect(people(db)).toBe(2);
		expect(scryptCalls.count).toBe(0);
	});

	describe('limits', () => {
		it(`takes ${SIGN_UP_ADDRESS_LIMIT} sign-ups from one visitor an hour, then refuses without a hash or a person`, async () => {
			const { db } = withOwner();
			for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++) {
				expect((await signUp(db, typed(), ADDRESS, NOW + i)).ok).toBe(true);
			}
			const before = people(db);
			scryptCalls.reset();

			expect(await signUp(db, typed(), ADDRESS, NOW + 10)).toEqual(closed);
			expect(people(db)).toBe(before);
			expect(scryptCalls.count).toBe(0);

			// Another visitor is not held up, and the hour passes.
			expect((await signUp(db, typed(), '198.51.100.9', NOW + 10)).ok).toBe(true);
			expect((await signUp(db, typed(), ADDRESS, NOW + SIGN_UP_ADDRESS_WINDOW_MS)).ok).toBe(true);
		});

		it('counts the addresses of one IPv6 /64 as one visitor, and an IPv4-mapped one as its IPv4', async () => {
			const { db } = withOwner();
			for (let i = 1; i <= SIGN_UP_ADDRESS_LIMIT; i++) {
				expect((await signUp(db, typed(), `2001:db8:aa:bb::${i}`, NOW)).ok).toBe(true);
			}
			expect(await signUp(db, typed(), '2001:db8:aa:bb:ffff::9', NOW)).toEqual(closed);
			expect((await signUp(db, typed(), '2001:db8:aa:bc::1', NOW)).ok).toBe(true);

			for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++) {
				expect((await signUp(db, typed(), ADDRESS, NOW)).ok).toBe(true);
			}
			expect(await signUp(db, typed(), `::ffff:${ADDRESS}`, NOW)).toEqual(closed);
		});

		it(`takes ${SIGN_UP_TOTAL_LIMIT} sign-ups from everyone together a day`, async () => {
			const { db } = withOwner();
			for (let i = 0; i < SIGN_UP_TOTAL_LIMIT; i++) {
				expect((await signUp(db, typed(), `192.0.2.${i + 1}`, NOW)).ok).toBe(true);
			}
			const before = people(db);

			expect(await signUp(db, typed(), '198.51.100.77', NOW + 60_000)).toEqual(closed);
			expect(people(db)).toBe(before);
			expect((await signUp(db, typed(), '198.51.100.77', NOW + SIGN_UP_TOTAL_WINDOW_MS)).ok).toBe(
				true
			);
		});

		it('counts asking for a taken username, so the form cannot list who exists', async () => {
			const { db } = withOwner();
			insertUser(db, { displayName: 'Bob', username: 'bob.b' }, NOW);
			insertUser(db, { displayName: 'Teo', username: 'teo.t' }, NOW);
			const asking = (username: string) => signUp(db, typed('Mira', { username }), ADDRESS, NOW);

			expect(await asking('bob.b')).toMatchObject({ error: { code: 'username_taken' } });
			expect(await asking('teo.t')).toMatchObject({ error: { code: 'username_taken' } });
			expect((await asking('nobody.has.it')).ok).toBe(true);

			// The fourth gets the same answer whether the username is taken or not.
			expect(await asking('bob.b')).toEqual(closed);
			expect(await asking('free.as.air')).toEqual(closed);
		});

		it('does not count what the rules refuse from the typed text alone', async () => {
			const { db } = withOwner();
			for (let i = 0; i < 10; i++) {
				expect((await signUp(db, typed('Mira', { password: 'short' }), ADDRESS, NOW)).ok).toBe(
					false
				);
				expect((await signUp(db, typed('  '), ADDRESS, NOW)).ok).toBe(false);
				expect((await signUp(db, typed('Mira', { username: 'x' }), ADDRESS, NOW)).ok).toBe(false);
			}
			for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++) {
				expect((await signUp(db, typed(), ADDRESS, NOW)).ok).toBe(true);
			}
		});

		it('shares one count among everybody whose address could not be read', async () => {
			const { db } = withOwner();
			for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++) {
				expect((await signUp(db, typed(), UNKNOWN_ADDRESS, NOW)).ok).toBe(true);
			}
			expect(await signUp(db, typed(), UNKNOWN_ADDRESS, NOW)).toEqual(closed);
		});

		it('counts posts that arrive together one by one: no more than the limit reach the hash', async () => {
			const { db } = withOwner();

			const results = await Promise.all(
				Array.from({ length: 6 }, () => signUp(db, typed(), ADDRESS, NOW))
			);

			expect(results.filter((result) => result.ok)).toHaveLength(SIGN_UP_ADDRESS_LIMIT);
			expect(results.filter((result) => !result.ok)).toEqual(
				Array(6 - SIGN_UP_ADDRESS_LIMIT).fill(closed)
			);
			expect(scryptCalls.count).toBe(SIGN_UP_ADDRESS_LIMIT);
		});
	});

	it('gives `username_taken` when somebody took the username while it was hashing', async () => {
		const { db, ana } = withOwner();
		const input = typed('Mira', { username: 'mira.m' });

		const [first, second] = await Promise.all([
			signUp(db, input, ADDRESS, NOW),
			joinByInvite(db, ana.id, input, ADDRESS, NOW)
		]);

		const outcomes = [first, second].map((result) => (result.ok ? 'ok' : result.error.code));
		expect(outcomes.sort()).toEqual(['ok', 'username_taken']);
		expect(
			db
				.select()
				.from(users)
				.all()
				.filter((user) => user.username === 'mira.m')
		).toHaveLength(1);
	});
});
