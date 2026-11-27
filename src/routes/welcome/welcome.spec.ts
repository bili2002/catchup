import { isActionFailure, isRedirect, type Cookies } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getUserBySessionToken, SESSION_COOKIE } from '#lib/server/auth/index.ts';
import { createSignInCode, SIGN_IN_CODE_TRIES } from '#lib/server/auth/sign-in-code.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { actions } from './+page.server.ts';

// The action asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});

type ActionEvent = Parameters<typeof actions.code>[0];

/** Posts `code` to `?/code` from a signed-out browser at `address`; returns what came of it. */
async function post(code: string, address = '203.0.113.7') {
	const jar = new Map<string, string>();
	const event = {
		request: new Request('http://localhost/welcome?/code', {
			method: 'POST',
			body: new URLSearchParams({ code })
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
		return { jar, result: await actions.code(event) };
	} catch (thrown) {
		return { jar, thrown };
	}
}

/** The status and data of a `fail(...)`, or a test failure if the action did something else. */
function refusal(outcome: Awaited<ReturnType<typeof post>>) {
	const { result } = outcome;
	if (!isActionFailure(result)) throw new Error('The action did not refuse the code');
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

	it('answers 400 with what was typed and why, for a mistyped and for a wrong code', async () => {
		const mistyped = await post('abc');
		expect(refusal(mistyped)).toEqual({
			status: 400,
			data: {
				typed: 'abc',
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
