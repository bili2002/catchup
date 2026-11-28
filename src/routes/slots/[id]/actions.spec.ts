import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listMessages, postMessage } from '#lib/server/chat/index.ts';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { Slot, User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { actions } from './+page.server.ts';

// Which notification hook each of the slot page's actions calls, and with what. Only the action
// knows who tapped, who was moved into the claimer's place and who a slot was cancelled on, so
// what it hands over decides who is told. Who is then told is `push/slot-events.spec.ts`.

// The actions ask for the app's one connection: give them a database of this file's own.
vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});

const hooks = vi.hoisted(() => {
	const hook = () => vi.fn<(...given: unknown[]) => void>();
	return {
		notifySlotPosted: hook(),
		notifySlotClaimed: hook(),
		notifySlotReleased: hook(),
		notifySlotCancelled: hook(),
		notifySlotOpened: hook(),
		notifySlotJoined: hook(),
		notifySlotLeft: hook(),
		notifyChatMessage: hook()
	};
});
vi.mock('#lib/server/notify.ts', () => ({ ...hooks, pushSetup: () => null }));

// The chat rules as they are, watched: `?/say` must not even ask them for someone off the call.
vi.mock('#lib/server/chat/index.ts', async (original) => {
	const real = await original<typeof import('#lib/server/chat/index.ts')>();
	return { ...real, postMessage: vi.fn(real.postMessage) };
});

type Action = Exclude<keyof typeof actions, 'connect'>;
type ActionEvent = Parameters<(typeof actions)[Action]>[0];

/**
 * `user` posts `form` to `?/<action>` of the slot: the address the action sends them on to, or
 * what it answered with instead of a redirect (only `say` does, when it refuses a message).
 */
async function answer(
	action: Action,
	slot: Slot,
	user: User | null,
	form: Record<string, string | Blob> = {}
): Promise<unknown> {
	const url = new URL(`http://localhost/slots/${slot.id}?/${action}`);
	const body = new FormData();
	for (const [name, value] of Object.entries(form)) body.set(name, value);
	const event = {
		locals: { user, sessionId: null, tz: 'UTC' },
		params: { id: slot.id },
		url,
		request: new Request(url, { method: 'POST', body })
	} as unknown as ActionEvent;
	try {
		return await actions[action](event);
	} catch (thrown) {
		if (isRedirect(thrown)) return thrown.location.replace(`/slots/${slot.id}`, '');
		throw thrown;
	}
}

/** `user` posts `form` to `?/<action>` of the slot; the address the action sends them on to. */
async function post(
	action: Action,
	slot: Slot,
	user: User | null,
	form: Record<string, string> = {}
): Promise<string> {
	const answered = await answer(action, slot, user, form);
	if (typeof answered !== 'string') throw new Error(`?/${action} did not redirect`);
	return answered;
}

/** Every hook call since the last look, as `[hook, ...arguments]`. */
function called(): unknown[][] {
	const calls = Object.entries(hooks).flatMap(([name, hook]) =>
		hook.mock.calls.map((given) => [name, ...given])
	);
	for (const hook of Object.values(hooks)) hook.mockClear();
	return calls;
}

describe('the slot page tells the notification hooks what only it knows', () => {
	let ana: User;
	let bob: User;
	/** A friend of both Ana and Bob. */
	let mira: User;
	/** A friend of Ana only. */
	let niko: User;

	const slotOf = (input: Parameters<typeof insertSlot>[2] = {}) =>
		insertSlot(getDb(), ana.id, input);

	beforeEach(() => {
		called();
		const db = getDb();
		ana = insertUser(db, { displayName: 'Ana' });
		bob = insertUser(db, { displayName: 'Bob' });
		mira = insertUser(db, { displayName: 'Mira' });
		niko = insertUser(db, { displayName: 'Niko' });
		for (const [a, b] of [
			[ana, bob],
			[ana, mira],
			[bob, mira],
			[ana, niko]
		]) {
			addFriendship(db, a.id, b.id, Date.now());
		}
	});

	it('claim: the slot, once; not for a second tap, a lost race, or nobody signed in', async () => {
		const slot = slotOf();

		expect(await post('claim', slot, bob)).toBe('');
		expect(called()).toEqual([['notifySlotClaimed', slot.id]]);

		expect(await post('claim', slot, bob)).toBe('');
		expect(await post('claim', slot, mira)).toBe('?lost=1');
		expect(await post('claim', slotOf(), null)).toBe('/welcome');
		expect(called()).toEqual([]);
	});

	it('release: who gave it back, and nobody in their place when nobody had joined', async () => {
		const slot = slotOf({ claimedBy: bob.id });

		expect(await post('release', slot, mira)).toBe('');
		expect(called()).toEqual([]);

		expect(await post('release', slot, bob)).toBe('?released=1');
		expect(called()).toEqual([['notifySlotReleased', slot.id, bob.id, null]]);

		expect(await post('release', slot, bob)).toBe('');
		expect(called()).toEqual([]);
	});

	it('release: who gave it back and who has their place, when a friend had joined', async () => {
		const slot = slotOf({ claimedBy: bob.id, joiners: [mira.id] });

		expect(await post('release', slot, bob)).toBe('?left=1');

		expect(called()).toEqual([['notifySlotReleased', slot.id, bob.id, mira.id]]);
	});

	it('cancel: who had claimed it and who had joined; not for a second tap or a stale warning', async () => {
		const open = slotOf();
		const group = slotOf({ claimedBy: bob.id, joiners: [mira.id, niko.id] });

		// The warning was written for an open slot, and it is claimed now: nothing is cancelled.
		expect(await post('cancel', group, ana, { expected: 'open' })).toBe('?claimed=1');
		expect(await post('cancel', group, bob, { expected: 'claimed' })).toBe('');
		expect(called()).toEqual([]);

		expect(await post('cancel', group, ana, { expected: 'claimed' })).toBe('?cancelled=1');
		expect(called()).toEqual([['notifySlotCancelled', group.id, bob.id, [mira.id, niko.id]]]);

		expect(await post('cancel', group, ana, { expected: 'claimed' })).toBe('?cancelled=1');
		expect(called()).toEqual([]);

		expect(await post('cancel', open, ana, { expected: 'open' })).toBe('?cancelled=1');
		expect(called()).toEqual([['notifySlotCancelled', open.id, null, []]]);
	});

	it('open: who opened it, the first time only; not when the claimer is not who the owner was shown', async () => {
		const slot = slotOf({ claimedBy: bob.id });

		expect(await post('open', slot, ana, { expected: 'Mira' })).toBe('?changed=1');
		expect(await post('open', slot, mira)).toBe('');
		expect(called()).toEqual([]);

		expect(await post('open', slot, bob)).toBe('');
		expect(called()).toEqual([['notifySlotOpened', slot.id, bob.id]]);

		// Open already: a second tap, or the other of the two a moment later.
		expect(await post('open', slot, bob)).toBe('');
		expect(await post('open', slot, ana, { expected: 'Bob' })).toBe('');
		expect(called()).toEqual([]);

		const another = slotOf({ claimedBy: bob.id });
		expect(await post('open', another, ana, { expected: 'Bob' })).toBe('');
		expect(called()).toEqual([['notifySlotOpened', another.id, ana.id]]);
	});

	it('close: nobody is told, whether it closed or a friend had joined', async () => {
		const opened = slotOf({ claimedBy: bob.id, openedAt: Date.now() });
		const joined = slotOf({ claimedBy: bob.id, joiners: [mira.id] });

		expect(await post('close', opened, bob)).toBe('');
		expect(await post('close', joined, ana)).toBe('?kept=1');

		expect(called()).toEqual([]);
	});

	it('join: who joined, once; not for a second tap, a full call, or one they may not join', async () => {
		const slot = slotOf({ claimedBy: bob.id, openedAt: Date.now() });
		const four = ['Mira Two', 'Niko Two', 'Teo', 'Teo Two'].map((displayName) => {
			const joiner = insertUser(getDb(), { displayName });
			addFriendship(getDb(), ana.id, joiner.id, Date.now());
			addFriendship(getDb(), bob.id, joiner.id, Date.now());
			return joiner.id;
		});
		const full = slotOf({ claimedBy: bob.id, joiners: four });

		// Niko is no friend of Bob's.
		expect(await post('join', slot, niko)).toBe('');
		expect(await post('join', full, mira)).toBe('?full=1');
		expect(called()).toEqual([]);

		expect(await post('join', slot, mira)).toBe('');
		expect(called()).toEqual([['notifySlotJoined', slot.id, mira.id]]);

		expect(await post('join', slot, mira)).toBe('');
		expect(called()).toEqual([]);
	});

	it('leave: who left, once; not for a second tap, or for one of the two', async () => {
		const slot = slotOf({ claimedBy: bob.id, joiners: [mira.id] });

		expect(await post('leave', slot, bob)).toBe('');
		expect(called()).toEqual([]);

		expect(await post('leave', slot, mira)).toBe('?left=1');
		expect(called()).toEqual([['notifySlotLeft', slot.id, mira.id]]);

		expect(await post('leave', slot, mira)).toBe('');
		expect(called()).toEqual([]);
	});

	it('say: who wrote which message, once it is written; not for a refused one, or from off the call', async () => {
		const slot = slotOf({ claimedBy: bob.id, joiners: [mira.id] });
		const bodies = () =>
			listMessages(getDb(), slot.id, ana.id, Date.now())!.items.flatMap((item) =>
				item.kind === 'message' ? [item.body] : []
			);

		// Niko is not on the call: the redirect every action gives, whatever he sends, and no word
		// of why. The same for someone on a slot nobody holds, and for nobody signed in.
		// The chat rules are not even asked then (so the time a refusal takes says nothing about
		// the call): not by a friend of the owner off the call, by someone who is nobody's friend
		// here, on an open slot, on a cancelled one, or on one that was never there.
		const stranger = insertUser(getDb(), { displayName: 'Teo' });
		vi.mocked(postMessage).mockClear();
		expect(await post('say', slot, niko, { body: 'hello' })).toBe('');
		expect(await post('say', slot, niko, { body: '' })).toBe('');
		expect(await post('say', slot, niko, { body: 'x'.repeat(3000) })).toBe('');
		expect(await post('say', slot, stranger, { body: 'hello' })).toBe('');
		expect(await post('say', slotOf(), ana, { body: 'hello' })).toBe('');
		expect(await post('say', slotOf({ status: 'cancelled' }), ana, { body: 'hello' })).toBe('');
		expect(await post('say', { ...slot, id: 'no-such-slot' }, bob, { body: 'hello' })).toBe('');
		expect(await post('say', slot, null, { body: 'hello' })).toBe('/welcome');
		expect(postMessage).not.toHaveBeenCalled();
		expect(called()).toEqual([]);
		expect(bodies()).toEqual([]);

		expect(await post('say', slot, bob, { body: '  Calling in 5 ' })).toBe('');
		expect(postMessage).toHaveBeenCalledTimes(1);
		expect(bodies()).toEqual(['Calling in 5']);
		// The hook is handed the id of the message that was written, to look it up by.
		const [[hook, slotId, authorId, messageId]] = called();
		expect([hook, slotId, authorId]).toEqual(['notifyChatMessage', slot.id, bob.id]);
		expect(
			listMessages(getDb(), slot.id, ana.id, Date.now())!.items.find(
				(item) => item.kind === 'message' && item.id === messageId
			)
		).toMatchObject({ authorName: 'Bob', body: 'Calling in 5' });

		// A joiner and the owner write too.
		expect(await post('say', slot, mira, { body: 'ok' })).toBe('');
		expect(await post('say', slot, ana, { body: 'ok!' })).toBe('');
		expect(called().map(([name, , author]) => [name, author])).toEqual([
			['notifyChatMessage', mira.id],
			['notifyChatMessage', ana.id]
		]);
	});

	it('say: a refused message comes back with its text and the reason, and tells nobody', async () => {
		const slot = slotOf({ claimedBy: bob.id });
		const refused = async (form: Record<string, string | Blob>) => {
			const answered = await answer('say', slot, bob, form);
			if (!isActionFailure(answered)) throw new Error('?/say did not refuse');
			return [answered.status, answered.data];
		};

		expect(await refused({ body: ' \t ' })).toEqual([
			400,
			{ say: { body: ' \t ', message: 'Type a message' } }
		]);
		// No field at all is an empty message, not a crash.
		expect(await refused({})).toEqual([400, { say: { body: '', message: 'Type a message' } }]);
		expect(await refused({ body: 'a'.repeat(501) })).toEqual([
			400,
			{ say: { body: 'a'.repeat(501), message: 'Keep it to 500 characters or fewer' } }
		]);
		// Far too long: the reason, and the first 2000 characters of it.
		expect(await refused({ body: 'ab'.repeat(5000) })).toEqual([
			400,
			{ say: { body: 'ab'.repeat(1000), message: 'Keep it to 500 characters or fewer' } }
		]);

		expect(called()).toEqual([]);
		expect(listMessages(getDb(), slot.id, ana.id, Date.now())!.items).toEqual([]);
	});

	it('say: a file where the text should be is an empty message, not a crash', async () => {
		const slot = slotOf({ claimedBy: bob.id });

		const answered = await answer('say', slot, bob, { body: new Blob(['hello']) });

		expect(isActionFailure(answered) && answered.data).toEqual({
			say: { body: '', message: 'Type a message' }
		});
		expect(called()).toEqual([]);
	});
});
