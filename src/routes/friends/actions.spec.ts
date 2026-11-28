import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { User } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import { INCOMING_SHOWN, listRequests } from '#lib/server/friends/requests.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { actions, load } from './+page.server.ts';

// What the Friends page's request actions answer, and which notification hook each calls with
// what. Who is then told is `push/friend-events.spec.ts`.

vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});

const hooks = vi.hoisted(() => ({
	notifyFriendRequest: vi.fn<(...given: unknown[]) => void>(),
	notifyRequestAccepted: vi.fn<(...given: unknown[]) => void>()
}));
vi.mock('#lib/server/notify.ts', () => ({ ...hooks, pushSetup: () => null }));

type Action = 'add' | 'accept' | 'decline' | 'cancel' | 'remove';
type ActionEvent = Parameters<(typeof actions)[Action]>[0];

/** `user` posts `form` to `?/<action>`: where it redirected, or what it answered. */
async function post(
	action: Action,
	user: User | null,
	form: Record<string, string> = {}
): Promise<unknown> {
	const url = new URL(`http://localhost/friends?/${action}`);
	const body = new FormData();
	for (const [name, value] of Object.entries(form)) body.set(name, value);
	const event = {
		locals: { user, sessionId: null, tz: 'UTC' },
		url,
		request: new Request(url, { method: 'POST', body })
	} as unknown as ActionEvent;
	try {
		const answered = await actions[action](event);
		return isActionFailure(answered)
			? { status: answered.status, ...(answered.data as unknown as object) }
			: answered;
	} catch (thrown) {
		if (isRedirect(thrown)) return thrown.location;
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
	ana = insertUser(getDb(), { displayName: 'Ana', username: `ana${count}`, phone: '+15550100' });
	teo = insertUser(getDb(), { displayName: 'Teo', username: `teo${count}`, phone: '+15550101' });
});

describe('?/add', () => {
	it('stores a request and rings the recipient once; asking again rings nobody', async () => {
		expect(await post('add', ana, { username: teo.username!.toUpperCase() })).toEqual({
			add: { outcome: 'sent', message: 'Request sent' }
		});
		expect(called()).toEqual([['notifyFriendRequest', ana.id, teo.id]]);

		expect(await post('add', ana, { username: teo.username! })).toEqual({
			add: { outcome: 'sent', message: 'Request sent' }
		});
		expect(called()).toEqual([]);
	});

	it('makes friends of two who asked each other, and tells the first who asked', async () => {
		await post('add', teo, { username: ana.username! });
		called();
		expect(await post('add', ana, { username: teo.username! })).toEqual({
			add: { outcome: 'friends', message: "You're now friends" }
		});
		expect(called()).toEqual([['notifyRequestAccepted', ana.id, teo.id]]);
		expect(areFriends(getDb(), ana.id, teo.id)).toBe(true);
	});

	it('refuses with a reason, the typed text and a status, and rings nobody', async () => {
		expect(await post('add', ana, { username: 'nobody.at.all' })).toEqual({
			status: 404,
			add: { code: 'no_one', message: 'No one has that username', typed: 'nobody.at.all' }
		});
		expect(await post('add', ana, { username: ana.username! })).toMatchObject({
			status: 400,
			add: { code: 'self', message: "That's you" }
		});
		addFriendship(getDb(), ana.id, teo.id, Date.now());
		expect(await post('add', ana, { username: teo.username! })).toMatchObject({
			status: 409,
			add: { code: 'already_friends', message: "You're already friends" }
		});
		// Too long to put back in the field.
		expect(await post('add', ana, { username: 'x'.repeat(300) })).toMatchObject({
			add: { typed: '' }
		});
		expect(await post('add', ana, {})).toMatchObject({ status: 404, add: { code: 'no_one' } });
		for (let i = 0; i < 6; i++) await post('add', ana, { username: 'nobody.at.all' });
		expect(await post('add', ana, { username: 'nobody.at.all' })).toMatchObject({
			status: 429,
			add: { code: 'too_many_lookups', message: 'Too many tries. Try again later' }
		});
		expect(called()).toEqual([]);
	});

	it(`rings nobody for a request beyond the ${INCOMING_SHOWN} the recipient is shown`, async () => {
		for (let i = 0; i < INCOMING_SHOWN; i++) {
			const niko = insertUser(getDb(), { displayName: 'Niko', username: `niko${count}x${i}` });
			await post('add', niko, { username: teo.username! });
		}
		called();
		expect(await post('add', ana, { username: teo.username! })).toEqual({
			add: { outcome: 'sent', message: 'Request sent' }
		});
		expect(called()).toEqual([]);
	});

	it('sends somebody signed out to sign in', async () => {
		expect(await post('add', null, { username: teo.username! })).toBe('/welcome');
	});
});

describe('?/accept, ?/decline, ?/cancel', () => {
	it('accept makes friends, tells the one who asked, and goes back to Friends', async () => {
		await post('add', ana, { username: teo.username! });
		called();
		expect(await post('accept', teo, { userId: ana.id })).toBe('/friends?connected=1');
		expect(called()).toEqual([['notifyRequestAccepted', teo.id, ana.id]]);
		expect(areFriends(getDb(), ana.id, teo.id)).toBe(true);

		// Again, or with nothing waiting: nothing happens, nobody is told, nothing is said.
		expect(await post('accept', teo, { userId: ana.id })).toBe('/friends');
		expect(await post('accept', teo, {})).toBe('/friends');
		expect(called()).toEqual([]);
	});

	it('accepting a request taken back meanwhile connects nobody and says nothing', async () => {
		await post('add', ana, { username: teo.username! });
		await post('cancel', ana, { username: teo.username! });
		called();
		expect(await post('accept', teo, { userId: ana.id })).toBe('/friends');
		expect(called()).toEqual([]);
		expect(areFriends(getDb(), ana.id, teo.id)).toBe(false);
	});

	it('decline takes it off the recipient’s list only, and tells nobody', async () => {
		await post('add', ana, { username: teo.username! });
		called();
		expect(await post('decline', teo, { userId: ana.id })).toBe('/friends');
		expect(called()).toEqual([]);
		expect(listRequests(getDb(), teo.id).incoming).toEqual([]);
		expect(listRequests(getDb(), ana.id).outgoing).toEqual([{ username: teo.username }]);
	});

	it('cancel takes back my request by the username I typed', async () => {
		await post('add', ana, { username: teo.username! });
		called();
		expect(await post('cancel', ana, { username: teo.username! })).toBe('/friends');
		expect(called()).toEqual([]);
		expect(listRequests(getDb(), teo.id).incoming).toEqual([]);
	});

	it('a remove posted for somebody who is not a friend leaves their request as it was', async () => {
		await post('add', ana, { username: teo.username! });
		await post('remove', teo, { friendId: ana.id });
		expect(listRequests(getDb(), ana.id).outgoing).toEqual([{ username: teo.username }]);
		expect(listRequests(getDb(), teo.id).incoming).toHaveLength(1);
	});

	it('send somebody signed out to sign in, and change nothing', async () => {
		await post('add', ana, { username: teo.username! });
		for (const action of ['accept', 'decline'] as const) {
			expect(await post(action, null, { userId: ana.id })).toBe('/welcome');
		}
		expect(await post('cancel', null, { username: teo.username! })).toBe('/welcome');
		expect(listRequests(getDb(), teo.id).incoming).toHaveLength(1);
	});
});

describe('the load', () => {
	it('gives each side only its own view of a request', async () => {
		await post('add', ana, { username: teo.username! });
		const loadFor = (user: User) =>
			load({
				locals: { user },
				url: new URL('http://localhost/friends')
			} as unknown as Parameters<typeof load>[0]);

		const anas = JSON.stringify(await loadFor(ana));
		const teos = JSON.stringify(await loadFor(teo));
		expect(anas).toContain(`"outgoing":[{"username":"${teo.username}"}]`);
		expect(anas).not.toContain(teo.id);
		expect(anas).not.toContain('"Teo"');
		expect(teos).toContain(
			`"incoming":[{"fromId":"${ana.id}","displayName":"Ana","username":"${ana.username}"}]`
		);
		for (const page of [anas, teos]) expect(page).not.toContain('+1555');
	});

	it('gives the short link to somebody with a username, and none to somebody without', async () => {
		const loadFor = async (user: User) =>
			(await load({
				locals: { user },
				url: new URL('http://localhost/friends')
			} as unknown as Parameters<typeof load>[0])) as { shortUrl: string | null };
		expect((await loadFor(ana)).shortUrl).toBe(`http://localhost/@${ana.username}`);
		const mira = insertUser(getDb(), { displayName: 'Mira' });
		expect((await loadFor(mira)).shortUrl).toBeNull();
	});
});
