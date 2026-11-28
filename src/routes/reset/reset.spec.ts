import { isActionFailure, isRedirect, type Cookies } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createPasswordReset,
	PASSWORD_RESET_TTL_MS,
	peekPasswordReset,
	verifySignIn
} from '#lib/server/accounts/index.ts';
import { createSession, getUserBySessionToken, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { passwords, users, type User } from '#lib/server/db/schema.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { eq } from 'drizzle-orm';
import { actions, load } from './[token]/+page.server.ts';

// The route asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});
// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));
vi.setConfig({ testTimeout: 30_000 });

const PASSWORD = 'tomato soup 42';

type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.set>[0];
type Browser = { user: User; token: string } | null;

let admin: User;
let named = 0;

/** A username nobody in this file's database has yet. */
function fresh(base: string): string {
	return `${base}.${++named}`;
}

/** A reset link's token for `person`, made now. */
function linkFor(person: User, now = Date.now()): string {
	const made = createPasswordReset(getDb(), admin.id, person.id, now);
	if (!made.ok) throw new Error(made.error.message);
	return made.value.token;
}

/** A browser signed in as `user`: the person and the token in its cookie. */
function signedIn(user: User): NonNullable<Browser> {
	return { user, token: createSession(getDb(), user.id, Date.now()) };
}

function localsOf(browser: Browser) {
	const found = browser ? getUserBySessionToken(getDb(), browser.token) : null;
	return { user: found?.user ?? null, sessionId: found?.session.id ?? null, tz: 'UTC' };
}

/** What the screen is given for `token`, and the headers the page is sent with. */
function open(token: string, browser: Browser = null) {
	const headers: Record<string, string> = {};
	const event = {
		params: { token },
		locals: localsOf(browser),
		setHeaders: (more: Record<string, string>) => void Object.assign(headers, more)
	} as unknown as LoadEvent;
	return { data: load(event), headers };
}

/** Posts the form to `token` from `browser`; returns what came of it and the browser's cookies. */
async function post(token: string, fields: Record<string, string>, browser: Browser = null) {
	const jar = new Map<string, string>(browser ? [[SESSION_COOKIE, browser.token]] : []);
	const event = {
		params: { token },
		request: new Request(`http://localhost/reset/${token}?/set`, {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		locals: localsOf(browser),
		cookies: {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => void jar.set(name, value),
			delete: (name: string) => void jar.delete(name)
		} as unknown as Cookies
	} as unknown as ActionEvent;
	try {
		return { jar, result: await actions.set(event) };
	} catch (thrown) {
		return { jar, thrown };
	}
}

/** The status and data of a `fail(...)`, or a test failure if the action did something else. */
function refusal(outcome: Awaited<ReturnType<typeof post>>) {
	const { result } = outcome;
	if (!isActionFailure(result)) throw new Error('The action did not refuse the post');
	// `isActionFailure` does not carry the type of the data the action failed with.
	return { status: result.status, data: result.data as unknown as Record<string, unknown> };
}

/** Who the browser's cookie signs in after a post, or null. */
function whoIs(jar: Map<string, string>): User | null {
	const token = jar.get(SESSION_COOKIE);
	return token ? (getUserBySessionToken(getDb(), token)?.user ?? null) : null;
}

async function canSignIn(username: string, password: string): Promise<boolean> {
	return (await verifySignIn(getDb(), { username, password }, '203.0.113.7', Date.now())).ok;
}

beforeEach(() => {
	resetRateLimits();
	admin ??= insertUser(getDb(), { displayName: 'Ana', isAdmin: true });
});

describe('/reset/[token], opened', () => {
	it('says whose password the link sets and changes nothing, however often it is opened', () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const token = linkFor(teo);

		const first = open(token);
		const second = open(token);

		expect(first.data).toEqual({ state: 'choose', displayName: 'Teo', username: teo.username });
		expect(second.data).toEqual(first.data);
		// Neither the token nor an id is in what the page is given.
		expect(JSON.stringify(first.data)).not.toContain(token);
		expect(JSON.stringify(first.data)).not.toContain(teo.id);
		expect(peekPasswordReset(getDb(), token, Date.now())).not.toBeNull();
	});

	it('is kept by no cache and sent on as nobody’s referrer, whatever the link is', () => {
		const teo = insertUser(getDb(), { displayName: 'Teo' });
		const expected = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

		expect(open(linkFor(teo)).headers).toEqual(expected);
		expect(open('no-such-reset-token').headers).toEqual(expected);
	});

	it('asks somebody who has no username to choose one', () => {
		const mira = insertUser(getDb(), { displayName: 'Mira' });

		expect(open(linkFor(mira)).data).toEqual({
			state: 'choose',
			displayName: 'Mira',
			username: null
		});
	});

	it('names who would be signed out of this browser, only when that is somebody else', () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const bob = insertUser(getDb(), { displayName: 'Bob' });
		const token = linkFor(teo);

		expect(open(token, signedIn(bob)).data).toMatchObject({ state: 'choose', signsOut: 'Bob' });
		expect(open(token, signedIn(teo)).data).toEqual({
			state: 'choose',
			displayName: 'Teo',
			username: teo.username
		});
	});

	it('gives one answer for a link that was used, has expired, or never existed', async () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const used = linkFor(teo);
		await post(used, { password: PASSWORD });
		const bob = insertUser(getDb(), { displayName: 'Bob', username: fresh('bob') });
		const expired = linkFor(bob, Date.now() - PASSWORD_RESET_TTL_MS - 1);

		for (const token of [used, expired, 'x'.repeat(43), 'not-a-token', '']) {
			expect(open(token).data, token).toEqual({ state: 'invalid' });
		}
		// Also to somebody signed in whose link it was not.
		expect(open(used, signedIn(bob)).data).toEqual({ state: 'invalid' });
	});

	it('tells the person who used the link up, signed in, that it worked', async () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const token = linkFor(teo);
		const { jar } = await post(token, { password: PASSWORD });

		const again = open(token, { user: teo, token: jar.get(SESSION_COOKIE)! });

		expect(again.data).toEqual({ state: 'used' });
	});
});

describe('/reset/[token] ?/set', () => {
	it('sets the password, signs the person out everywhere else and signs this browser in', async () => {
		const username = fresh('teo');
		const teo = insertUser(getDb(), {
			displayName: 'Teo',
			username,
			password: 'correct horse battery'
		});
		const phone = signedIn(teo);
		const token = linkFor(teo);

		const outcome = await post(token, { password: PASSWORD });

		expect(isRedirect(outcome.thrown) && outcome.thrown).toMatchObject({
			status: 303,
			location: '/'
		});
		expect(whoIs(outcome.jar)?.id).toBe(teo.id);
		expect(getUserBySessionToken(getDb(), phone.token)).toBeNull();
		expect(await canSignIn(username, PASSWORD)).toBe(true);
		expect(await canSignIn(username, 'correct horse battery')).toBe(false);
		expect(peekPasswordReset(getDb(), token, Date.now())).toBeNull();
	});

	it('leaves a browser that was signed in as that same person signed in, on a new session', async () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const here = signedIn(teo);

		const outcome = await post(linkFor(teo), { password: PASSWORD }, here);

		expect(isRedirect(outcome.thrown)).toBe(true);
		// The session it had was ended with all the others; the cookie now holds a new one.
		expect(getUserBySessionToken(getDb(), here.token)).toBeNull();
		expect(outcome.jar.get(SESSION_COOKIE)).not.toBe(here.token);
		expect(whoIs(outcome.jar)?.id).toBe(teo.id);
	});

	it('ends the session of somebody else who was signed in on this browser', async () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const bob = insertUser(getDb(), { displayName: 'Bob' });
		const here = signedIn(bob);

		const outcome = await post(linkFor(teo), { password: PASSWORD }, here);

		expect(whoIs(outcome.jar)?.id).toBe(teo.id);
		expect(getUserBySessionToken(getDb(), here.token)).toBeNull();
	});

	it('gives somebody without a username the one they choose, and ignores one posted for somebody who has theirs', async () => {
		const mira = insertUser(getDb(), { displayName: 'Mira' });
		const chosen = fresh('mira');
		const teoName = fresh('teo');
		const teo = insertUser(getDb(), { displayName: 'Teo', username: teoName });

		const first = await post(linkFor(mira), {
			username: ` ${chosen.toUpperCase()} `,
			password: PASSWORD
		});
		await post(linkFor(teo), { username: fresh('other'), password: PASSWORD });

		expect(whoIs(first.jar)).toMatchObject({ id: mira.id, username: chosen });
		expect(await canSignIn(chosen, PASSWORD)).toBe(true);
		expect(getDb().select().from(users).where(eq(users.id, teo.id)).get()?.username).toBe(teoName);
	});

	it('gives a refused post back its username, the field at fault and the reason, never the password, and leaves the link unused', async () => {
		const taken = fresh('bob');
		insertUser(getDb(), { displayName: 'Bob', username: taken });
		const mira = insertUser(getDb(), { displayName: 'Mira' });
		const token = linkFor(mira);

		const cases = [
			[{ password: PASSWORD }, 'username', 'Pick a username'],
			[{ username: taken, password: PASSWORD }, 'username', 'That one is taken. Pick another'],
			[{ username: fresh('mira'), password: 'too-shr' }, 'password', '8 characters or more']
		] as const;
		for (const [fields, field, message] of cases) {
			const outcome = await post(token, fields);
			const refused = refusal(outcome);
			expect(refused, message).toEqual({
				status: 400,
				data: { username: 'username' in fields ? fields.username : '', field, message }
			});
			expect(JSON.stringify(refused.data), message).not.toContain(fields.password);
			expect(outcome.jar.has(SESSION_COOKIE), message).toBe(false);
		}

		expect(peekPasswordReset(getDb(), token, Date.now())).not.toBeNull();
		expect(getDb().select().from(passwords).where(eq(passwords.userId, mira.id)).all()).toEqual([]);
	});

	it('answers a link that no longer works with "gone" and signs nobody in', async () => {
		const teo = insertUser(getDb(), { displayName: 'Teo', username: fresh('teo') });
		const token = linkFor(teo);
		await post(token, { password: PASSWORD });

		for (const dead of [token, 'no-such-reset-token']) {
			const outcome = await post(dead, { password: 'another password 9' });
			expect(refusal(outcome), dead).toEqual({ status: 410, data: { gone: true } });
			expect(outcome.jar.has(SESSION_COOKIE), dead).toBe(false);
		}
		expect(await canSignIn(teo.username!, PASSWORD)).toBe(true);
	});
});
