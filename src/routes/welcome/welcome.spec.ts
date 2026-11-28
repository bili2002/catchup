import { isActionFailure, isRedirect, type Cookies } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCredentials, SIGN_IN_TRIES } from '#lib/server/accounts/index.ts';
import { getUserBySessionToken, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { createSignInCode, SIGN_IN_CODE_TRIES } from '#lib/server/auth/sign-in-code.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { actions, load } from './+page.server.ts';

// The action asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});

// The rules, not the cost: the cheapest hash the format allows. `hash.spec.ts` runs the real one.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));
vi.setConfig({ testTimeout: 30_000 });

type ActionEvent = Parameters<typeof actions.code>[0];
type LoadEvent = Parameters<typeof load>[0];

/** Posts `fields` to `?/«action»` from a signed-out browser at `address`; returns what came of it. */
async function send(
	action: 'code' | 'signIn',
	fields: Record<string, string>,
	address = '203.0.113.7'
) {
	const jar = new Map<string, string>();
	const event = {
		request: new Request(`http://localhost/welcome?/${action}`, {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		locals: { user: null, sessionId: null, tz: 'UTC' },
		cookies: {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => void jar.set(name, value),
			delete: (name: string) => void jar.delete(name)
		} as unknown as Cookies,
		getClientAddress: () => address
	} as unknown as ActionEvent;
	try {
		return { jar, result: await actions[action](event) };
	} catch (thrown) {
		return { jar, thrown };
	}
}

/** Posts `code` to `?/code` from a signed-out browser at `address`; returns what came of it. */
function post(code: string, address?: string) {
	return send('code', { code }, address);
}

/** The status and data of a `fail(...)`, or a test failure if the action did something else. */
function refusal(outcome: Awaited<ReturnType<typeof send>>) {
	const { result } = outcome;
	if (!isActionFailure(result)) throw new Error('The action did not refuse the post');
	// `isActionFailure` does not carry the type of the data the action failed with.
	const data = result.data as unknown as { typed: string; message: string };
	return { status: result.status, data };
}

describe('/welcome ?/code', () => {
	beforeEach(() => resetRateLimits());

	it('signs the browser in with a right code and goes to the feed', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		const { code } = createSignInCode(getDb(), ana.id, Date.now());

		const outcome = await post(code.toLowerCase());

		expect(isRedirect(outcome.thrown) && outcome.thrown).toMatchObject({
			status: 303,
			location: '/'
		});
		expect(getUserBySessionToken(getDb(), outcome.jar.get(SESSION_COOKIE)!)?.user.id).toBe(ana.id);
	});

	it('goes on to `next` when the form carried one', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		const { code } = createSignInCode(getDb(), ana.id, Date.now());

		const outcome = await send('code', { code, next: '/friends' });

		expect(isRedirect(outcome.thrown) && outcome.thrown.location).toBe('/friends');
	});

	it('answers 400 with what was typed and why, for a mistyped and for a wrong code', async () => {
		const mistyped = await post('abc');
		expect(refusal(mistyped)).toEqual({
			status: 400,
			data: {
				typed: 'abc',
				next: '/',
				message: 'A sign-in code is 8 letters and digits. Check it and type it again.'
			}
		});

		const wrong = await post('ZZZZ 9999');
		expect(refusal(wrong)).toMatchObject({ status: 400, data: { typed: 'ZZZZ 9999' } });
		expect(refusal(wrong).data.message).toContain("That code didn't work");
		expect(wrong.jar.has(SESSION_COOKIE)).toBe(false);
	});

	it('answers 429 once the address has had 5 wrong tries, to a right code too', async () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });
		for (let i = 0; i < SIGN_IN_CODE_TRIES; i++) {
			expect(refusal(await post('ZZZZ9999')).status).toBe(400);
		}
		const { code } = createSignInCode(getDb(), ana.id, Date.now());

		const refused = await post(code);

		expect(refusal(refused)).toMatchObject({ status: 429, data: { typed: code } });
		expect(refusal(refused).data.message).toContain('Too many wrong codes from this connection');
		expect(refused.jar.has(SESSION_COOKIE)).toBe(false);
		// Another connection is not held up, and the code was not used up by the refusal.
		expect(isRedirect((await post(code, '203.0.113.8')).thrown)).toBe(true);
	});
});

describe('/welcome ?/signIn', () => {
	const PASSWORD = 'tomato soup 42';
	const WRONG = 'Wrong username or password';

	beforeEach(() => resetRateLimits());

	/** Somebody who can sign in, with a username of their own (one database serves the file). */
	async function member(username: string) {
		const person = insertUser(getDb(), { displayName: 'Ana' });
		const set = await setCredentials(
			getDb(),
			person.id,
			{ username, password: PASSWORD },
			Date.now()
		);
		if (!set.ok) throw new Error(set.error.message);
		return set.value;
	}

	it('signs the browser in with the right username and password, however the username is typed', async () => {
		const ana = await member('ana.signs-in');

		const outcome = await send('signIn', { username: ' Ana.Signs-In ', password: PASSWORD });

		expect(isRedirect(outcome.thrown) && outcome.thrown).toMatchObject({
			status: 303,
			location: '/'
		});
		expect(getUserBySessionToken(getDb(), outcome.jar.get(SESSION_COOKIE)!)?.user.id).toBe(ana.id);
	});

	it('goes on to `next` when it is a path on this site, and to the feed otherwise', async () => {
		await member('ana.goes-on');
		const fields = { username: 'ana.goes-on', password: PASSWORD };
		const landing = async (next: string) => {
			const { thrown } = await send('signIn', { ...fields, next });
			return isRedirect(thrown) ? thrown.location : thrown;
		};

		// An invite link's "Already joined? Sign in": back to the link, which leads to its slot.
		expect(await landing('/join/some-invite-token?next=%2Fslots%2Fabc')).toBe(
			'/join/some-invite-token?next=%2Fslots%2Fabc'
		);
		expect(await landing('//example.com')).toBe('/');
		expect(await landing('https://example.com/')).toBe('/');
	});

	it('gives one answer for a wrong password and for a username nobody has: the username back, never the password', async () => {
		await member('ana.mistypes');

		const wrongPassword = await send('signIn', {
			username: 'ana.mistypes',
			password: 'not-it-at-all'
		});
		const nobody = await send('signIn', { username: 'nobody.has-this', password: PASSWORD });

		expect(refusal(wrongPassword)).toEqual({
			status: 400,
			data: { username: 'ana.mistypes', next: '/', message: WRONG }
		});
		expect(refusal(nobody)).toEqual({
			status: 400,
			data: { username: 'nobody.has-this', next: '/', message: WRONG }
		});
		expect(wrongPassword.jar.has(SESSION_COOKIE)).toBe(false);
		expect(nobody.jar.has(SESSION_COOKIE)).toBe(false);
	});

	it('answers 429 with how long to wait once the username has had 5 wrong tries, to the right password too', async () => {
		await member('ana.locked');
		for (let i = 0; i < SIGN_IN_TRIES; i++) {
			expect(
				refusal(await send('signIn', { username: 'ana.locked', password: 'not-it-at-all' })).status
			).toBe(400);
		}

		const refused = await send('signIn', { username: 'ana.locked', password: PASSWORD });

		expect(refusal(refused)).toEqual({
			status: 429,
			data: {
				username: 'ana.locked',
				next: '/',
				message: 'Too many wrong tries. Wait 10 minutes, then try again.'
			}
		});
		expect(refused.jar.has(SESSION_COOKIE)).toBe(false);
	});

	it('does not send back text too long to be a username', async () => {
		const refused = await send('signIn', { username: 'a'.repeat(300), password: PASSWORD });

		expect(refusal(refused)).toEqual({
			status: 400,
			data: { username: '', next: '/', message: WRONG }
		});
	});

	it('gives a refused post back where it was going, so that the next try still goes there', async () => {
		const going = '/join/some-invite-token?next=%2Fslots%2Fabc';

		const kept = await send('signIn', {
			username: 'nobody.at-all',
			password: PASSWORD,
			next: going
		});
		const dropped = await send('signIn', {
			username: 'nobody.at-all',
			password: PASSWORD,
			next: '//example.com'
		});

		expect(refusal(kept).data).toMatchObject({ next: going });
		expect(refusal(dropped).data).toMatchObject({ next: '/' });
	});
});

describe('/welcome, opened', () => {
	function open(search: string, user: { id: string } | null) {
		const event = {
			locals: { user, sessionId: null, tz: 'UTC' },
			url: new URL(`http://localhost/welcome${search}`)
		} as unknown as LoadEvent;
		try {
			return load(event);
		} catch (thrown) {
			if (isRedirect(thrown)) return { redirectedTo: thrown.location };
			throw thrown;
		}
	}

	it('carries a `next` that is a path on this site into the form, and nothing else', () => {
		expect(open('', null)).toEqual({ next: '/' });
		expect(open('?next=%2Fjoin%2Ftoken%3Fnext%3D%252Fslots%252Fabc', null)).toEqual({
			next: '/join/token?next=%2Fslots%2Fabc'
		});
		expect(open('?next=%2F%2Fexample.com', null)).toEqual({ next: '/' });
	});

	it('sends somebody who is signed in already straight on', () => {
		const ana = insertUser(getDb(), { displayName: 'Ana' });

		expect(open('', ana)).toEqual({ redirectedTo: '/' });
		expect(open('?next=%2Ffriends', ana)).toEqual({ redirectedTo: '/friends' });
		expect(open('?next=%2F%2Fexample.com', ana)).toEqual({ redirectedTo: '/' });
	});
});
