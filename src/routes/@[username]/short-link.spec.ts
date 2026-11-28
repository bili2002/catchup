import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { User } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import { LOOKUP_LIMIT, listRequests } from '#lib/server/friends/requests.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { actions, load } from './+page.server.ts';

// The short link's page, `/@<username>`: what its load gives (the same for everyone, and nothing
// from the database) and what its one action, `?/add`, answers.

const connection = vi.hoisted(() => ({ opened: 0 }));
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return {
		getDb: () => {
			connection.opened += 1;
			return db;
		}
	};
});

const hooks = vi.hoisted(() => ({
	notifyFriendRequest: vi.fn<(...given: unknown[]) => void>(),
	notifyRequestAccepted: vi.fn<(...given: unknown[]) => void>()
}));
vi.mock('#lib/server/notify.ts', () => ({ ...hooks, pushSetup: () => null }));

type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.add>[0];

/** What the load gives `user` at `/@<param>`, or the status it refused with. */
async function open(param: string, user: User | null): Promise<unknown> {
	try {
		return await load({ params: { username: param }, locals: { user } } as unknown as LoadEvent);
	} catch (thrown) {
		if (isHttpError(thrown)) return thrown.status;
		throw thrown;
	}
}

/** `user` taps Add at `/@<param>`: where it redirected, or what it answered. */
async function add(param: string, user: User | null): Promise<unknown> {
	const url = new URL(`http://localhost/@${encodeURIComponent(param)}?/add`);
	const event = {
		params: { username: param },
		locals: { user, sessionId: null, tz: 'UTC' },
		url,
		request: new Request(url, { method: 'POST', body: new FormData() })
	} as unknown as ActionEvent;
	try {
		const answered = await actions.add(event);
		return isActionFailure(answered)
			? { status: answered.status, ...(answered.data as unknown as object) }
			: answered;
	} catch (thrown) {
		if (isRedirect(thrown)) return thrown.location;
		if (isHttpError(thrown)) return thrown.status;
		throw thrown;
	}
}

/** Every hook call since the last look, as `[hook, ...arguments]`. */
function called(): unknown[][] {
	const calls = Object.entries(hooks).flatMap(([name, hook]) =>
		hook.mock.calls.map((given) => [name, ...given])
	);
	for (const hook of Object.values(hooks)) hook.mockClear();
	return calls;
}

let ana: User;
let teo: User;
let count = 0;

beforeEach(() => {
	resetRateLimits();
	called();
	count += 1;
	ana = insertUser(getDb(), { displayName: 'Ana', username: `ana${count}` });
	teo = insertUser(getDb(), { displayName: 'Teo', username: `teo${count}` });
});

describe('the load', () => {
	it('gives the username from the address, normalised, and reads nothing', async () => {
		connection.opened = 0;
		for (const user of [null, ana]) {
			expect(await open(teo.username!, user)).toEqual({ username: teo.username });
			expect(await open(teo.username!.toUpperCase(), user)).toEqual({ username: teo.username });
			expect(await open('nobody.has.this', user)).toEqual({ username: 'nobody.has.this' });
			expect(await open('Мира', user)).toEqual({ username: 'мира' });
		}
		expect(connection.opened).toBe(0);
	});

	it('is a 404 for what cannot be anybody’s username, signed in or not', async () => {
		for (const param of ['a', 'a b', '-ana', 'ana@x', 'x'.repeat(21), 'x'.repeat(300)]) {
			expect(await open(param, null), param).toBe(404);
			expect(await open(param, ana), param).toBe(404);
		}
	});

	it('never stores a request: only a post does', async () => {
		await open(teo.username!, ana);
		expect(listRequests(getDb(), teo.id).incoming).toEqual([]);
	});
});

describe('?/add', () => {
	it('asks the person with the username, rings them once; asking again rings nobody', async () => {
		expect(await add(teo.username!.toUpperCase(), ana)).toEqual({
			add: { outcome: 'sent', message: 'Request sent' }
		});
		expect(called()).toEqual([['notifyFriendRequest', ana.id, teo.id]]);
		expect(listRequests(getDb(), teo.id).incoming.map((row) => row.fromId)).toEqual([ana.id]);

		expect(await add(teo.username!, ana)).toEqual({
			add: { outcome: 'sent', message: 'Request sent' }
		});
		expect(called()).toEqual([]);
	});

	it('makes friends of two who asked each other, and tells the first who asked', async () => {
		await add(ana.username!, teo);
		called();
		expect(await add(teo.username!, ana)).toEqual({
			add: { outcome: 'friends', message: "You're now friends" }
		});
		expect(called()).toEqual([['notifyRequestAccepted', ana.id, teo.id]]);
		expect(areFriends(getDb(), ana.id, teo.id)).toBe(true);
	});

	it('refuses with the reason Friends gives, and rings nobody', async () => {
		expect(await add('nobody.has.this', ana)).toEqual({
			status: 404,
			add: { code: 'no_one', message: 'No one has that username' }
		});
		expect(await add(ana.username!, ana)).toEqual({
			status: 400,
			add: { code: 'self', message: "That's you" }
		});
		addFriendship(getDb(), ana.id, teo.id, Date.now());
		expect(await add(teo.username!, ana)).toEqual({
			status: 409,
			add: { code: 'already_friends', message: "You're already friends" }
		});
		expect(await add('a b', ana)).toBe(404);
		expect(called()).toEqual([]);
	});

	it(`shares the lookup limit with Friends: ${LOOKUP_LIMIT} Adds an hour`, async () => {
		for (let i = 0; i < LOOKUP_LIMIT; i++) await add('nobody.has.this', ana);
		expect(await add(teo.username!, ana)).toEqual({
			status: 429,
			add: { code: 'too_many_lookups', message: 'Too many tries. Try again later' }
		});
		expect(listRequests(getDb(), teo.id).incoming).toEqual([]);
	});

	it('sends somebody signed out to sign in, and back to this page', async () => {
		expect(await add(teo.username!.toUpperCase(), null)).toBe(
			`/welcome?next=${encodeURIComponent(`/@${teo.username}`)}`
		);
		expect(await add('Мира', null)).toBe(
			'/welcome?next=%2F%40%25D0%25BC%25D0%25B8%25D1%2580%25D0%25B0'
		);
		expect(listRequests(getDb(), teo.id).incoming).toEqual([]);
	});
});
