import { isActionFailure, isRedirect, type Cookies } from '@sveltejs/kit';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/sha';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scryptCalls } from '#lib/server/accounts/fixtures.ts';
import {
	createSignUpChallenge,
	PROOF_REFUSAL,
	resetSignUpProofs
} from '#lib/server/accounts/sign-up-proof.ts';
import { getUserBySessionToken, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { friendships, passwords, sessions, users, type User } from '#lib/server/db/schema.ts';
import { SIGN_UP_ADDRESS_LIMIT, SIGN_UP_LIMIT_MESSAGE } from '#lib/server/friends/invites.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { actions, load } from './+page.server.ts';
import { GET as challenge } from './challenge/+server.ts';

// The route asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});
const env = vi.hoisted((): { key: string | undefined } => ({
	key: 'a key for tests that is long enough to be one'
}));
vi.mock('$app/env/private', () => ({
	get ALTCHA_HMAC_KEY() {
		return env.key;
	}
}));
// The rules, not the cost: the cheapest hash the format allows, and almost no proof of work.
vi.mock('#lib/server/accounts/scrypt-params.ts', () => ({ SCRYPT: { N: 2 ** 14, r: 8, p: 1 } }));
vi.mock('#lib/server/accounts/sign-up-proof-params.ts', () => ({
	PROOF_WORK_MIN: 1,
	PROOF_WORK_MAX: 50,
	USED_PROOFS_MAX: 10_000
}));
vi.mock('node:crypto', async (original) => {
	const { countingCrypto } = await import('#lib/server/accounts/fixtures.ts');
	return countingCrypto(await original<typeof import('node:crypto')>());
});
vi.setConfig({ testTimeout: 30_000 });

const KEY = 'a key for tests that is long enough to be one';
const PASSWORD = 'tomato soup 42';
const ADDRESS = '203.0.113.7';

type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.signUp>[0];

function eventFor(options: { me?: User; next?: string; form?: URLSearchParams; address?: string }) {
	const jar = new Map<string, string>();
	const query = options.next === undefined ? '' : `?next=${encodeURIComponent(options.next)}`;
	const url = new URL(`http://localhost/join${query}`);
	const event = {
		params: {},
		url,
		request: new Request(url, options.form ? { method: 'POST', body: options.form } : {}),
		locals: { user: options.me ?? null, sessionId: null, tz: 'UTC' },
		cookies: {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => void jar.set(name, value),
			delete: (name: string) => void jar.delete(name)
		} as unknown as Cookies,
		getClientAddress: () => options.address ?? ADDRESS
	};
	return { jar, event };
}

/** What the page is given; a redirect comes back as `{ redirectedTo }`. */
async function open(options: { me?: User; next?: string } = {}) {
	try {
		const data = await load(eventFor(options).event as unknown as LoadEvent);
		if (!data) throw new Error('The load returned nothing');
		return data;
	} catch (thrown) {
		if (isRedirect(thrown)) return { redirectedTo: thrown.location };
		throw thrown;
	}
}

/** What the widget posts: an answer to a challenge from this server's challenge address. */
async function proof(): Promise<string> {
	const response = await challenge({} as Parameters<typeof challenge>[0]);
	const made = (await response.json()) as Awaited<ReturnType<typeof createSignUpChallenge>>;
	const solution = await solveChallenge({ challenge: made, deriveKey });
	return Buffer.from(JSON.stringify({ challenge: made, solution })).toString('base64');
}

let counter = 0;
/** Posts the sign-up form; `altcha` defaults to a fresh, good answer. */
async function signUp(
	fields: { name?: string; username?: string; password?: string; next?: string; altcha?: string },
	options: { me?: User; address?: string } = {}
) {
	counter += 1;
	const form = new URLSearchParams({
		name: 'Mira',
		username: `someone.${counter}`,
		password: PASSWORD,
		...fields,
		altcha: fields.altcha ?? (await proof())
	});
	const { jar, event } = eventFor({ ...options, form });
	try {
		return { jar, result: await actions.signUp(event as unknown as ActionEvent) };
	} catch (thrown) {
		return { jar, thrown };
	}
}

/** The status and data of a `fail(...)`, or a test failure if the action did something else. */
function refusal(outcome: Awaited<ReturnType<typeof signUp>>) {
	const { result } = outcome;
	if (!isActionFailure(result)) throw new Error('The action did not refuse the post');
	return { status: result.status, data: result.data as unknown as Record<string, unknown> };
}

function redirectedTo(outcome: Awaited<ReturnType<typeof signUp>>) {
	return isRedirect(outcome.thrown) ? outcome.thrown.location : null;
}

const everyone = () => getDb().select().from(users).all();

let ana: User;
beforeEach(() => {
	env.key = KEY;
	resetRateLimits();
	resetSignUpProofs();
	scryptCalls.reset();
	const db = getDb();
	db.delete(sessions).run();
	db.delete(passwords).run();
	db.delete(friendships).run();
	db.delete(users).run();
	ana = insertUser(db, { displayName: 'Ana', isAdmin: true });
});

describe('the sign-up page', () => {
	it('asks for an account, and keeps a safe `next`', async () => {
		expect(await open()).toEqual({ next: '/', open: true });
		expect(await open({ next: '/slots/abc' })).toEqual({ next: '/slots/abc', open: true });
		expect(await open({ next: '//elsewhere.example' })).toEqual({ next: '/', open: true });
	});

	it('sends somebody signed in on to `next`', async () => {
		expect(await open({ me: ana, next: '/friends' })).toEqual({ redirectedTo: '/friends' });
	});

	it('says sign-up is closed while the bot check has no key', async () => {
		env.key = undefined;
		expect(await open()).toEqual({ next: '/', open: false });
		env.key = 'too short';
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await open()).toEqual({ next: '/', open: false });
	});
});

describe('the challenge address', () => {
	it('gives a fresh challenge every time, never kept by a cache', async () => {
		const first = await challenge({} as Parameters<typeof challenge>[0]);
		const second = await challenge({} as Parameters<typeof challenge>[0]);

		expect(first.headers.get('cache-control')).toBe('no-store');
		const [a, b] = (await Promise.all([first.json(), second.json()])) as {
			parameters: { nonce: string };
		}[];
		expect(a.parameters.nonce).not.toBe(b.parameters.nonce);
	});

	it('is closed without a key', async () => {
		env.key = undefined;
		await expect(challenge({} as Parameters<typeof challenge>[0])).rejects.toMatchObject({
			status: 503
		});
	});
});

describe('signing up', () => {
	it('creates a person who is not the owner and nobody’s friend, signs them in and goes on to `next`', async () => {
		const outcome = await signUp({ name: 'Mira', username: 'Mira.M', next: '/slots/abc' });

		expect(redirectedTo(outcome)).toBe('/slots/abc');
		const mira = everyone().find((user) => user.username === 'mira.m');
		expect(mira).toMatchObject({ displayName: 'Mira', isAdmin: false });
		expect(getDb().select().from(friendships).all()).toEqual([]);
		const signedIn = getUserBySessionToken(getDb(), outcome.jar.get(SESSION_COOKIE)!);
		expect(signedIn?.user.id).toBe(mira?.id);
	});

	it('goes to the feed when `next` leads off the site', async () => {
		for (const next of ['//elsewhere.example', 'https://elsewhere.example', '/\\elsewhere']) {
			expect(redirectedTo(await signUp({ next }))).toBe('/');
		}
	});

	it('creates no second account for somebody signed in already', async () => {
		const outcome = await signUp({ next: '/friends' }, { me: ana });

		expect(redirectedTo(outcome)).toBe('/friends');
		expect(everyone()).toHaveLength(1);
		expect(outcome.jar.has(SESSION_COOKIE)).toBe(false);
	});

	it('gives back the name, username and `next` with the reason, never the password', async () => {
		insertUser(getDb(), { displayName: 'Bob', username: 'bob.b' });
		const cases = [
			[{ name: '  ' }, 'name', 'name_empty'],
			[{ username: 'x' }, 'username', 'username_length'],
			[{ username: 'bob.b' }, 'username', 'username_taken'],
			[{ password: 'short' }, 'password', 'password_too_short']
		] as const;
		for (const [fields, field, code] of cases) {
			resetRateLimits();
			const outcome = await signUp({ name: 'Mira', username: 'mira.m', ...fields, next: '/week' });
			const { status, data } = refusal(outcome);

			expect(status).toBe(400);
			expect(data).toMatchObject({ field, code, next: '/week' });
			expect(data.name).toBe('name' in fields ? fields.name : 'Mira');
			expect(data.username).toBe('username' in fields ? fields.username : 'mira.m');
			expect(JSON.stringify(data)).not.toContain(PASSWORD);
			expect(outcome.jar.has(SESSION_COOKIE)).toBe(false);
		}
		expect(everyone()).toHaveLength(2);
	});

	it(`takes ${SIGN_UP_ADDRESS_LIMIT} sign-ups from one visitor, then says there are too many`, async () => {
		for (let i = 0; i < SIGN_UP_ADDRESS_LIMIT; i++)
			expect(redirectedTo(await signUp({}))).toBe('/');

		const outcome = await signUp({ name: 'Teo', username: 'teo.t', next: '/week' });

		expect(refusal(outcome)).toEqual({
			status: 429,
			data: {
				name: 'Teo',
				username: 'teo.t',
				next: '/week',
				field: null,
				code: 'refused',
				message: SIGN_UP_LIMIT_MESSAGE
			}
		});
		expect(everyone().map((user) => user.username)).not.toContain('teo.t');
	});

	it('is refused with the limit message, and nothing done, while there is no key', async () => {
		const altcha = await proof();
		env.key = undefined;

		const outcome = await signUp({ altcha });

		expect(refusal(outcome)).toMatchObject({
			status: 503,
			data: { field: null, code: 'refused', message: SIGN_UP_LIMIT_MESSAGE }
		});
		expect(everyone()).toHaveLength(1);
		expect(scryptCalls.count).toBe(0);
	});

	describe('the bot check', () => {
		it('refuses a post without a good answer before counting or hashing anything', async () => {
			const used = await proof();
			expect(redirectedTo(await signUp({ altcha: used }))).toBe('/');
			scryptCalls.reset();
			const before = everyone().length;

			for (const altcha of ['', 'not an answer', used]) {
				const outcome = await signUp({ name: 'Teo', username: 'teo.t', altcha, next: '/week' });
				expect(refusal(outcome)).toEqual({
					status: 400,
					data: {
						name: 'Teo',
						username: 'teo.t',
						next: '/week',
						field: null,
						code: 'proof',
						message: PROOF_REFUSAL
					}
				});
			}
			expect(everyone()).toHaveLength(before);
			expect(scryptCalls.count).toBe(0);

			// None of those used up a try: the visitor still has all but the first.
			for (let i = 1; i < SIGN_UP_ADDRESS_LIMIT; i++)
				expect(redirectedTo(await signUp({}))).toBe('/');
		});
	});
});
