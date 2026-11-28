import { isActionFailure } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGE_PASSWORD_TRIES, verifySignIn } from '#lib/server/accounts/index.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/index.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { User } from '#lib/server/db/schema.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { load as feed } from '../+page.server.ts';
import { actions, load } from './+page.server.ts';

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

type Locals = { user: User | null; sessionId: string | null; tz: string };
type ActionEvent = Parameters<typeof actions.credentials>[0];

let named = 0;

/** A username nobody in this file's database has yet. */
function fresh(base: string): string {
	return `${base}.${++named}`;
}

/** What a request from a browser signed in as `user` carries, with a session of its own. */
function browserOf(user: User): Locals & { token: string } {
	const token = createSession(getDb(), user.id, Date.now());
	const found = getUserBySessionToken(getDb(), token)!;
	return { user: found.user, sessionId: found.session.id, tz: 'UTC', token };
}

/** Posts `fields` to `?/«action»`; `locals` is the request's, and the action may change it. */
async function post(
	action: 'credentials' | 'password' | 'profile',
	locals: Locals,
	fields: Record<string, string>
) {
	const result = await actions[action]({
		locals,
		request: new Request(`http://localhost/settings?/${action}`, {
			method: 'POST',
			body: new URLSearchParams(fields)
		})
	} as unknown as ActionEvent);
	// `isActionFailure` does not carry the type of the data the action failed with.
	return isActionFailure(result)
		? { status: result.status, data: result.data as unknown as Record<string, unknown> }
		: { status: 200, data: result as unknown as Record<string, unknown> };
}

/** What the Settings page and the feed are given, drawn from the same `locals`. */
async function pages(locals: Locals) {
	const event = { locals } as unknown;
	// The generated types of a load's answer do not reach a spec file.
	const settings = (await load(event as Parameters<typeof load>[0])) as {
		username: string | null;
		people?: true;
	};
	const home = (await feed(event as Parameters<typeof feed>[0])) as { needsCredentials: boolean };
	return { username: settings.username, needsCredentials: home.needsCredentials, settings };
}

async function canSignIn(username: string, password: string): Promise<boolean> {
	return (await verifySignIn(getDb(), { username, password }, '203.0.113.7', Date.now())).ok;
}

beforeEach(() => resetRateLimits());

describe('/settings ?/profile', () => {
	it('answers a save with the row as stored: the number as it was saved', async () => {
		const here = browserOf(insertUser(getDb(), { displayName: 'Ana', phone: '+15550100' }));

		const saved = await post('profile', here, { displayName: 'Ana M', phone: '+1 555 0177' });

		expect(saved).toEqual({
			status: 200,
			data: { saved: true, profile: { displayName: 'Ana M', phone: '+15550177' } }
		});
	});

	it('answers a refusal with the refused field as typed and the row as stored, the other field saved', async () => {
		const here = browserOf(insertUser(getDb(), { displayName: 'Bob', phone: '+15550100' }));

		const refused = await post('profile', here, { displayName: 'Bob K', phone: '555 0123' });

		expect(refused.status).toBe(400);
		expect(refused.data).toMatchObject({
			typed: { phone: '555 0123' },
			errors: { phone: expect.any(String) },
			profile: { displayName: 'Bob K', phone: '+15550100' }
		});
		expect(refused.data.typed).not.toHaveProperty('displayName');
	});

	it('answers with no number as an empty one', async () => {
		const here = browserOf(insertUser(getDb(), { displayName: 'Mira' }));

		const saved = await post('profile', here, { displayName: 'Mira' });

		expect(saved.data).toEqual({ saved: true, profile: { displayName: 'Mira', phone: '' } });
	});
});

describe('/settings ?/credentials', () => {
	it('gives somebody who has none a username and password, and the same request already draws both pages without the offer', async () => {
		const locals = browserOf(insertUser(getDb(), { displayName: 'Mira' }));
		const username = fresh('mira');
		expect(await pages(locals)).toMatchObject({ username: null, needsCredentials: true });

		const saved = await post('credentials', locals, {
			username: ` ${username.toUpperCase()}`,
			password: PASSWORD
		});

		expect(saved).toEqual({ status: 200, data: { credentialsSaved: true } });
		// A form post without scripts runs the loads on these same `locals`.
		expect(await pages(locals)).toMatchObject({ username, needsCredentials: false });
		expect(await canSignIn(username, PASSWORD)).toBe(true);
		// Nobody was signed out: there was no password somebody else could have known.
		expect(getUserBySessionToken(getDb(), locals.token)).not.toBeNull();
	});

	it('gives a refused post back its username, the field at fault and the reason, never the password, and saves nothing', async () => {
		const taken = fresh('bob');
		insertUser(getDb(), { displayName: 'Bob', username: taken });
		const locals = browserOf(insertUser(getDb(), { displayName: 'Mira' }));

		const cases = [
			[{ username: taken, password: PASSWORD }, 'username', 'That one is taken. Pick another'],
			[
				{ username: 'mi ra', password: PASSWORD },
				'username',
				'No spaces or @: letters, numbers, dot, dash'
			],
			[{ username: fresh('mira'), password: 'too-shr' }, 'password', '8 characters or more']
		] as const;
		for (const [fields, field, message] of cases) {
			const refused = await post('credentials', locals, fields);
			expect(refused, message).toEqual({
				status: 400,
				data: { credentials: { username: fields.username, field, message } }
			});
			expect(JSON.stringify(refused.data), message).not.toContain(fields.password);
		}

		expect(await pages(locals)).toMatchObject({ username: null, needsCredentials: true });
	});

	it('says so to somebody who has a username already, and changes neither it nor the password', async () => {
		const username = fresh('teo');
		const locals = browserOf(insertUser(getDb(), { displayName: 'Teo', username }));

		const refused = await post('credentials', locals, {
			username: fresh('other'),
			password: PASSWORD
		});

		expect(refused).toMatchObject({
			status: 400,
			data: { credentials: { field: null, message: 'You already have a username and password' } }
		});
		expect((await pages(locals)).username).toBe(username);
		expect(await canSignIn(username, PASSWORD)).toBe(false);
	});
});

describe('/settings ?/password', () => {
	/** Somebody with a username and `PASSWORD`, signed in on two browsers. */
	async function member() {
		const username = fresh('ana');
		const here = browserOf(insertUser(getDb(), { displayName: 'Ana' }));
		await post('credentials', here, { username, password: PASSWORD });
		return { username, here, there: browserOf(here.user!) };
	}

	it('changes the password, keeps this browser signed in and signs the others out', async () => {
		const { username, here, there } = await member();

		const changed = await post('password', here, { current: PASSWORD, password: 'a newer one 77' });

		expect(changed).toEqual({ status: 200, data: { passwordChanged: true } });
		expect(getUserBySessionToken(getDb(), here.token)).not.toBeNull();
		expect(getUserBySessionToken(getDb(), there.token)).toBeNull();
		expect(await canSignIn(username, 'a newer one 77')).toBe(true);
		expect(await canSignIn(username, PASSWORD)).toBe(false);
	});

	it('says under which field a refusal belongs, sends no password back and signs nobody out', async () => {
		const { username, here, there } = await member();

		const wrongCurrent = await post('password', here, {
			current: 'not-it-at-all',
			password: 'a newer one 77'
		});
		const tooShort = await post('password', here, { current: PASSWORD, password: 'too-shr' });

		expect(wrongCurrent).toEqual({
			status: 400,
			data: { password: { field: 'current', message: "That's not your current password" } }
		});
		expect(tooShort).toEqual({
			status: 400,
			data: { password: { field: 'password', message: '8 characters or more' } }
		});
		expect(getUserBySessionToken(getDb(), there.token)).not.toBeNull();
		expect(await canSignIn(username, PASSWORD)).toBe(true);
	});

	it('answers 429 with how long to wait after 5 wrong current passwords', async () => {
		const { here } = await member();
		for (let i = 0; i < CHANGE_PASSWORD_TRIES; i++) {
			await post('password', here, { current: 'not-it-at-all', password: 'a newer one 77' });
		}

		const refused = await post('password', here, { current: PASSWORD, password: 'a newer one 77' });

		expect(refused).toEqual({
			status: 429,
			data: {
				password: { field: null, message: 'Too many wrong tries. Wait 10 minutes, then try again.' }
			}
		});
	});
});

describe('/settings, opened', () => {
	it('tells only the one person who may open People that it is there', async () => {
		const owner = browserOf(insertUser(getDb(), { displayName: 'Ana', isAdmin: true }));
		const friend = browserOf(insertUser(getDb(), { displayName: 'Bob' }));

		expect((await pages(owner)).settings).toMatchObject({ people: true });
		expect(Object.keys((await pages(friend)).settings).sort()).toEqual(['profile', 'username']);
	});
});
