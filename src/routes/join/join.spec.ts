import { isActionFailure, isRedirect, type Cookies } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifySignIn } from '#lib/server/accounts/index.ts';
import { getUserBySessionToken, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { friendships, passwords, sessions, users, type User } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { actions, load } from './[token]/+page.server.ts';

// The route asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});
vi.mock('$app/env/private', () => ({ SETUP_TOKEN: 'setup-token-for-tests' }));
// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));
vi.setConfig({ testTimeout: 30_000 });

const SETUP = 'setup-token-for-tests';
const PASSWORD = 'tomato soup 42';

type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.join>[0];

function eventFor(token: string, options: { me?: User; next?: string; form?: URLSearchParams }) {
	const jar = new Map<string, string>();
	const query = options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`;
	const url = new URL(`http://localhost/join/${token}${query}`);
	const event = {
		params: { token },
		url,
		request: new Request(url, options.form ? { method: 'POST', body: options.form } : {}),
		locals: { user: options.me ?? null, sessionId: null, tz: 'UTC' },
		cookies: {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => void jar.set(name, value),
			delete: (name: string) => void jar.delete(name)
		} as unknown as Cookies,
		getClientAddress: () => '203.0.113.7'
	};
	return { jar, event };
}

/** What the screen is given for `token`; a redirect comes back as `{ redirectedTo }`. */
async function open(token: string, options: { me?: User; next?: string } = {}) {
	try {
		const data = await load(eventFor(token, options).event as unknown as LoadEvent);
		if (!data) throw new Error('The load returned nothing');
		return data;
	} catch (thrown) {
		if (isRedirect(thrown)) return { redirectedTo: thrown.location };
		throw thrown;
	}
}

/** Posts the join form to `token`; returns what came of it. */
async function join(
	token: string,
	fields: { name?: string; username?: string; password?: string; next?: string },
	me?: User
) {
	const { jar, event } = eventFor(token, { me, form: new URLSearchParams(fields) });
	try {
		return { jar, result: await actions.join(event as unknown as ActionEvent) };
	} catch (thrown) {
		return { jar, thrown };
	}
}

/** The status and data of a `fail(...)`, or a test failure if the action did something else. */
function refusal(outcome: Awaited<ReturnType<typeof join>>) {
	const { result } = outcome;
	if (!isActionFailure(result)) throw new Error('The action did not refuse the post');
	// `isActionFailure` does not carry the type of the data the action failed with.
	return { status: result.status, data: result.data as unknown as Record<string, unknown> };
}

function everyone(): User[] {
	return getDb().select().from(users).all();
}

beforeEach(() => {
	resetRateLimits();
	const db = getDb();
	db.delete(sessions).run();
	db.delete(passwords).run();
	db.delete(friendships).run();
	db.delete(users).run();
});

describe('the setup link, on a database nobody has joined', () => {
	it('asks for a name, username and password, and makes that person the owner, signed in', async () => {
		expect(await open(SETUP)).toMatchObject({ state: 'setup', inviterName: null });

		const outcome = await join(SETUP, { name: 'Ana', username: 'Ana.M', password: PASSWORD });

		expect(isRedirect(outcome.thrown) && outcome.thrown).toMatchObject({
			status: 303,
			location: '/'
		});
		expect(everyone()).toMatchObject([{ displayName: 'Ana', username: 'ana.m', isAdmin: true }]);
		const signedIn = getUserBySessionToken(getDb(), outcome.jar.get(SESSION_COOKIE)!);
		expect(signedIn?.user).toMatchObject({ username: 'ana.m', isAdmin: true });
		// And she can get back in with what she typed.
		const again = await verifySignIn(
			getDb(),
			{ username: 'ana.m', password: PASSWORD },
			'203.0.113.7',
			Date.now()
		);
		expect(again).toMatchObject({ ok: true, value: { id: signedIn?.user.id } });
	});

	it('works once: after the first account the link is dead, to a look and to a post', async () => {
		await join(SETUP, { name: 'Ana', username: 'ana.m', password: PASSWORD });

		expect(await open(SETUP)).toMatchObject({ state: 'invalid' });
		const second = await join(SETUP, { name: 'Bob', username: 'bob.b', password: PASSWORD });

		expect(refusal(second)).toMatchObject({ status: 404, data: { code: 'invite_invalid' } });
		expect(second.jar.has(SESSION_COOKIE)).toBe(false);
		expect(everyone()).toHaveLength(1);
	});

	it('creates nobody without a username and password', async () => {
		const outcome = await join(SETUP, { name: 'Ana' });

		expect(refusal(outcome)).toMatchObject({ status: 400, data: { field: 'username' } });
		expect(everyone()).toEqual([]);
	});
});

describe("a friend's invite link", () => {
	it('creates the person as the inviter’s friend, not the owner, and goes on to `next`', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana', isAdmin: true });

		const outcome = await join(ana.inviteToken, {
			name: 'Bob',
			username: 'bob.b',
			password: PASSWORD,
			next: '/friends'
		});

		expect(isRedirect(outcome.thrown) && outcome.thrown.location).toBe('/friends');
		const bob = getUserBySessionToken(getDb(), outcome.jar.get(SESSION_COOKIE)!)!.user;
		expect(bob).toMatchObject({ displayName: 'Bob', username: 'bob.b', isAdmin: false });
		expect(areFriends(getDb(), ana.id, bob.id)).toBe(true);
	});

	it('gives a refused post back its name and username, the field at fault and the reason, never the password', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana', username: 'ana.m' });
		const typed = { name: 'Bob', username: 'bob.b', password: PASSWORD };

		const cases = [
			[{ ...typed, name: 'B'.repeat(41) }, 'name', 'name_too_long'],
			[{ ...typed, username: 'Ana.M' }, 'username', 'username_taken'],
			[{ ...typed, username: 'bob b' }, 'username', 'username_characters'],
			[{ ...typed, password: 'long-pw-' + 'x'.repeat(200) }, 'password', 'password_too_long'],
			[{ ...typed, password: 'pw-shrt' }, 'password', 'password_too_short']
		] as const;
		for (const [fields, field, code] of cases) {
			const refused = refusal(await join(ana.inviteToken, fields));
			expect(refused, code).toMatchObject({
				status: 400,
				data: { name: fields.name, username: fields.username, field, code }
			});
			expect(Object.keys(refused.data).sort(), code).toEqual([
				'code',
				'field',
				'message',
				'name',
				'username'
			]);
			expect(JSON.stringify(refused.data), code).not.toContain(fields.password);
		}

		expect(everyone()).toHaveLength(1);
		expect(getDb().select().from(passwords).all()).toEqual([]);
	});

	it('does not send back text too long to be a username', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });

		const refused = refusal(
			await join(ana.inviteToken, { name: 'Bob', username: 'b'.repeat(300), password: PASSWORD })
		);

		expect(refused.data).toMatchObject({ username: '', field: 'username' });
	});

	it('connects a browser that is signed in already, and makes no second person', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		const mira = insertUser(getDb(), { displayName: 'Mira' });

		const outcome = await join(
			ana.inviteToken,
			{ name: 'Mira again', username: 'mira.again', password: PASSWORD, next: '/friends' },
			mira
		);

		expect(isRedirect(outcome.thrown) && outcome.thrown.location).toBe('/friends');
		expect(areFriends(getDb(), ana.id, mira.id)).toBe(true);
		expect(everyone()).toHaveLength(2);
	});
});

describe('where "Already joined? Sign in" comes back to', () => {
	it('is this link with its `next`, for a signed-out visitor of a link that exists', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });

		expect(await open(ana.inviteToken)).toMatchObject({
			state: 'join',
			signInNext: `/join/${ana.inviteToken}`
		});
		expect(await open(ana.inviteToken, { next: '/slots/abc' })).toMatchObject({
			state: 'join',
			signInNext: `/join/${ana.inviteToken}?next=%2Fslots%2Fabc`
		});
		// A `next` that is not a path on this site is not carried along.
		expect(await open(ana.inviteToken, { next: '//example.com' })).toMatchObject({
			signInNext: `/join/${ana.inviteToken}`
		});
		expect(await open('no-such-invite-token')).toMatchObject({
			state: 'invalid',
			signInNext: null
		});
	});

	it('sends a signed-in friend, and the link’s owner, on to `next`; without one they are told there is nothing to do', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		const teo = insertUser(getDb(), { displayName: 'Teo' });
		addFriendship(getDb(), ana.id, teo.id, Date.now());

		expect(await open(ana.inviteToken, { me: teo, next: '/slots/abc' })).toEqual({
			redirectedTo: '/slots/abc'
		});
		expect(await open(ana.inviteToken, { me: ana, next: '/slots/abc' })).toEqual({
			redirectedTo: '/slots/abc'
		});
		expect(await open(ana.inviteToken, { me: teo })).toMatchObject({ state: 'friends' });
		expect(await open(ana.inviteToken, { me: ana })).toMatchObject({ state: 'own' });
		expect(await open(ana.inviteToken, { me: teo, next: '//example.com' })).toMatchObject({
			state: 'friends'
		});
	});

	it('asks a signed-in person who is not a friend to connect first, and a look connects nobody', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		const mira = insertUser(getDb(), { displayName: 'Mira' });

		expect(await open(ana.inviteToken, { me: mira, next: '/slots/abc' })).toMatchObject({
			state: 'connect',
			next: '/slots/abc',
			signInNext: null
		});
		expect(areFriends(getDb(), ana.id, mira.id)).toBe(false);
	});
});
