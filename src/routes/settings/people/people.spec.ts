import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import { peekPasswordReset } from '#lib/server/accounts/index.ts';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { passwordResets, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { actions, load } from './+page.server.ts';

// The route asks for the app's one connection: give it a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});

type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.reset>[0];

/** What `work` threw, as a short description: `404 Not Found`, `→ /welcome`. */
async function thrownBy(work: () => unknown): Promise<string> {
	try {
		await work();
	} catch (thrown) {
		if (isHttpError(thrown)) return `${thrown.status} ${thrown.body.message}`;
		if (isRedirect(thrown)) return `→ ${thrown.location}`;
		throw thrown;
	}
	return 'nothing';
}

function open(me: User | null) {
	const headers: Record<string, string> = {};
	const event = {
		locals: { user: me, sessionId: null, tz: 'UTC' },
		setHeaders: (more: Record<string, string>) => void Object.assign(headers, more)
	} as unknown as LoadEvent;
	return { data: load(event), headers };
}

function post(me: User | null, userId: string) {
	const url = new URL('http://localhost/settings/people?/reset');
	return actions.reset({
		locals: { user: me, sessionId: null, tz: 'UTC' },
		url,
		request: new Request(url, { method: 'POST', body: new URLSearchParams({ userId }) })
	} as unknown as ActionEvent);
}

// An owner who has not chosen a username yet, as on a site that existed before passwords.
const ana = insertUser(getDb(), { displayName: 'Ana', isAdmin: true, phone: '+15550100' });
const bob = insertUser(getDb(), {
	displayName: 'Bob',
	username: 'bob.b',
	password: 'correct horse battery',
	phone: '+15550101',
	reachNote: 'evenings only'
});
// Not Ana's friend: she lists him all the same, and nothing about whose friend he is.
const teo = insertUser(getDb(), { displayName: 'Teo' });
addFriendship(getDb(), ana.id, bob.id, Date.now());
addFriendship(getDb(), bob.id, teo.id, Date.now());
insertSlot(getDb(), teo.id, { note: 'walking the dog' });

describe('/settings/people, opened', () => {
	it('lists everyone to the owner: id, name, username and joined date, and nothing else', async () => {
		const { data, headers } = open(ana);

		expect(await data).toEqual({
			people: [
				{ id: ana.id, displayName: 'Ana', username: null, joinedAt: ana.createdAt },
				{ id: bob.id, displayName: 'Bob', username: 'bob.b', joinedAt: bob.createdAt },
				{ id: teo.id, displayName: 'Teo', username: null, joinedAt: teo.createdAt }
			]
		});
		const sent = JSON.stringify(await data);
		for (const absent of [
			'1555010',
			'evenings only',
			'scrypt',
			'walking the dog',
			bob.inviteToken
		]) {
			expect(sent, absent).not.toContain(absent);
		}
		expect(headers).toEqual({ 'cache-control': 'no-store' });
	});

	it('answers anybody else as an address that does not exist, and a signed-out visitor with the sign-in screen', async () => {
		expect(await thrownBy(() => open(bob))).toBe('404 Not Found');
		expect(await thrownBy(() => open(teo))).toBe('404 Not Found');
		expect(await thrownBy(() => open(null))).toBe('→ /welcome');
	});
});

describe('/settings/people ?/reset', () => {
	it('makes the owner a reset link for anybody, a friend or not, and returns it once', async () => {
		const answer = await post(ana, teo.id);

		if (!answer || isActionFailure(answer)) throw new Error('No link was made');
		// `isActionFailure` does not leave the type of what the action returned.
		const made = answer as unknown as { userId: string; resetUrl: string; expiresAt: number };
		expect(made).toEqual({
			userId: teo.id,
			resetUrl: expect.stringMatching(/^http:\/\/localhost\/reset\/[\w-]{43}$/) as string,
			expiresAt: expect.any(Number) as number
		});
		const token = made.resetUrl.split('/reset/')[1];
		expect(peekPasswordReset(getDb(), token, Date.now())).toMatchObject({ userId: teo.id });
		// The link is in the answer only: what the page loads afterwards does not hold it.
		expect(JSON.stringify(await open(ana).data)).not.toContain(token);
	});

	it('says so when the person is no longer there', async () => {
		const refused = await post(ana, 'no-such-person');

		// The reason and nothing else: what was posted is not sent back.
		if (!isActionFailure(refused)) throw new Error('The action did not refuse the post');
		expect(refused.status).toBe(404);
		expect(refused.data).toEqual({ message: 'That person is no longer here' });
	});

	it('makes nobody else a link: the same answer as an address that does not exist', async () => {
		const before = getDb().select().from(passwordResets).all().length;

		expect(await thrownBy(() => post(bob, teo.id))).toBe('404 Not Found');
		expect(await thrownBy(() => post(bob, bob.id))).toBe('404 Not Found');
		expect(await thrownBy(() => post(null, teo.id))).toBe('→ /welcome');

		expect(getDb().select().from(passwordResets).all()).toHaveLength(before);
	});
});
