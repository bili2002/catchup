import { generateVAPIDKeys } from 'web-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { friendRequests, pushSubscriptions, type Slot, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { insertSubscription } from '#lib/server/push/fixtures.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import { joinSlot } from '#lib/server/slots/index.ts';

// The hooks ask for the app's one connection and read the server's keys: give them a database
// of this file's own, a fresh key pair, and a push service that never needs the network.
type Send = (to: { endpoint: string }) => Promise<{ statusCode: number }>;
type Env = Record<string, string | undefined>;
const state = vi.hoisted(() => {
	const send: Send = () => Promise.resolve({ statusCode: 201 });
	const env: Env = {};
	return { send, brokenDb: false, env };
});

vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return {
		getDb: () => {
			if (state.brokenDb) throw new Error('SQLITE_CANTOPEN: unable to open database file');
			return db;
		}
	};
});
vi.mock('web-push', async (original) => ({
	...(await original<typeof import('web-push')>()),
	sendNotification: (to: { endpoint: string }) => state.send(to)
}));
vi.mock('$app/env/private', () => ({
	get VAPID_PUBLIC_KEY() {
		return state.env.VAPID_PUBLIC_KEY;
	},
	get VAPID_PRIVATE_KEY() {
		return state.env.VAPID_PRIVATE_KEY;
	},
	get VAPID_SUBJECT() {
		return state.env.VAPID_SUBJECT;
	}
}));

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** The hooks as a server that has just started would have them: settings not read yet. */
async function freshHooks(env: Record<string, string | undefined>) {
	state.env = env;
	vi.resetModules();
	return import('#lib/server/notify.ts');
}

function configured() {
	const keys = generateVAPIDKeys();
	return freshHooks({
		VAPID_PUBLIC_KEY: keys.publicKey,
		VAPID_PRIVATE_KEY: keys.privateKey,
		VAPID_SUBJECT: 'https://catchup.example'
	});
}

/** Lets everything the hooks started run to its end. */
async function settled(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

describe('the notify hooks', () => {
	let ana: User;
	let bob: User;
	/** A friend of both. */
	let mira: User;
	let open: Slot;
	let claimed: Slot;
	let released: Slot;
	let cancelled: Slot;
	/** Ana's and Bob's call, opened to the friends of both. Mira has just left it. */
	let opened: Slot;
	/** The same, with Mira on it. */
	let joined: Slot;
	/** Bob gave it back with Mira on it: she has his place. */
	let promoted: Slot;
	/** What Bob wrote in the chat of `joined`, after Mira had come on it. */
	let said: string;
	/** A stranger who asked Ana to be friends. */
	let niko: User;
	let rejections: unknown[];
	const onRejection = (reason: unknown) => rejections.push(reason);

	beforeEach(() => {
		resetRateLimits();
		state.brokenDb = false;
		state.send = () => Promise.resolve({ statusCode: 201 });
		rejections = [];
		process.on('unhandledRejection', onRejection);

		const db = getDb();
		db.delete(pushSubscriptions).run();
		ana = insertUser(db, { displayName: 'Ana' });
		bob = insertUser(db, { displayName: 'Bob' });
		mira = insertUser(db, { displayName: 'Mira' });
		addFriendship(db, ana.id, bob.id, Date.now());
		addFriendship(db, ana.id, mira.id, Date.now());
		addFriendship(db, bob.id, mira.id, Date.now());
		insertSubscription(db, ana);
		insertSubscription(db, bob);
		insertSubscription(db, mira);
		const soon = Date.now() + HOUR_MS;
		// Everybody took their seat a minute ago: a hook tells of someone leaving only those who
		// were on the call before.
		const before = Date.now() - MINUTE_MS;
		const call = (hoursOn: number, input: Parameters<typeof insertSlot>[2] = {}) =>
			insertSlot(db, ana.id, { startsAt: soon + hoursOn * HOUR_MS, ...input }, before);
		open = call(0);
		claimed = call(2, { claimedBy: bob.id });
		released = call(4, { releasedBy: bob.id });
		cancelled = call(6, { claimedBy: bob.id, joiners: [mira.id], status: 'cancelled' });
		opened = call(8, { claimedBy: bob.id, openedAt: before });
		joined = call(10, { claimedBy: bob.id, joiners: [mira.id] });
		promoted = call(12, { claimedBy: mira.id, openedAt: before });
		said = insertMessage(db, joined.id, bob.id);
		niko = insertUser(db, { displayName: 'Niko' });
		db.insert(friendRequests).values({ fromId: niko.id, toId: ana.id, createdAt: before }).run();
	});
	afterEach(() => {
		process.off('unhandledRejection', onRejection);
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	/**
	 * Calls every hook, each for a slot in the state that hook is called in. With everyone
	 * listening, `SENDS` messages come of it:
	 * - posted to Bob and Mira; claimed, and released with the slot open again, to Ana;
	 * - cancelled to Bob and Mira, who were on it;
	 * - opened to Ana (Bob did it) and to Mira, who may join; joined to Ana and Bob;
	 * - left to Ana and Bob; released with Mira in Bob's place to Ana and Mira;
	 * - Bob's chat message to Ana and Mira;
	 * - Niko's request to Ana; Bob accepting Ana's (they are friends) to Ana.
	 */
	function callAll(hooks: Awaited<ReturnType<typeof freshHooks>>): unknown[] {
		return [
			hooks.notifySlotPosted(open.id),
			hooks.notifySlotClaimed(claimed.id),
			hooks.notifySlotReleased(released.id, bob.id, null),
			hooks.notifySlotCancelled(cancelled.id, bob.id, [mira.id]),
			hooks.notifySlotOpened(opened.id, bob.id),
			hooks.notifySlotJoined(joined.id, mira.id),
			hooks.notifySlotLeft(opened.id, mira.id),
			hooks.notifySlotReleased(promoted.id, bob.id, mira.id),
			hooks.notifyChatMessage(joined.id, bob.id, said),
			hooks.notifyFriendRequest(niko.id, ana.id),
			hooks.notifyRequestAccepted(bob.id, ana.id)
		];
	}
	const HOOKS = 11;
	const SENDS = 18;
	const NOTHING = Array.from({ length: HOOKS }, () => undefined);

	it('return nothing at once and send only after the caller has gone on', async () => {
		const hooks = await configured();
		const sent: string[] = [];
		state.send = (to) => {
			sent.push(to.endpoint);
			return Promise.resolve({ statusCode: 201 });
		};

		expect(callAll(hooks)).toEqual(NOTHING);
		// Nothing has happened yet: not a query, not a request.
		expect(sent).toEqual([]);

		await settled();
		expect(sent).toHaveLength(SENDS);
		expect(rejections).toEqual([]);
	});

	// Who was on a call with someone who left is settled when the hook is called. Whoever takes a
	// seat between that moment and the sending never had the leaver's name on their page.
	it('tell of someone leaving only those on the call when the hook was called, not when it sends', async () => {
		const hooks = await configured();
		const db = getDb();
		const teo = insertUser(db, { displayName: 'Teo' });
		for (const friend of [ana, bob, mira]) addFriendship(db, teo.id, friend.id, Date.now());
		const teos = insertSubscription(db, teo);
		const sent: string[] = [];
		state.send = (to) => {
			sent.push(to.endpoint);
			return Promise.resolve({ statusCode: 201 });
		};
		// Only the clock is played: the hooks' own waiting is real.
		vi.useFakeTimers({ toFake: ['Date'] });
		const then = Date.now();

		// Mira leaves one call, and Bob gives another to her. Before anything is sent, Teo takes
		// a seat on each ...
		hooks.notifySlotLeft(opened.id, mira.id);
		hooks.notifySlotReleased(promoted.id, bob.id, mira.id);
		for (const slot of [opened, promoted]) {
			expect(joinSlot(db, slot.id, teo.id, then)).toMatchObject({ ok: true });
		}
		// ... and the sending happens a minute later.
		vi.setSystemTime(then + MINUTE_MS);
		await settled();

		// Ana and Bob of the one, Ana and Mira of the other.
		expect(sent).toHaveLength(4);
		expect(sent).not.toContain(teos.endpoint);
		expect(rejections).toEqual([]);
	});

	it('return nothing for a slot that does not exist, and send nothing', async () => {
		const hooks = await configured();
		const send = vi.fn(state.send);
		state.send = send;

		expect(hooks.notifySlotPosted('missing')).toBeUndefined();
		expect(hooks.notifySlotClaimed('missing')).toBeUndefined();
		expect(hooks.notifySlotReleased('missing', 'nobody', null)).toBeUndefined();
		expect(hooks.notifySlotReleased('missing', 'nobody', 'nobody-else')).toBeUndefined();
		expect(hooks.notifySlotCancelled('missing', null, [])).toBeUndefined();
		expect(hooks.notifySlotCancelled('missing', 'nobody', ['nobody-else'])).toBeUndefined();
		expect(hooks.notifySlotOpened('missing', 'nobody')).toBeUndefined();
		expect(hooks.notifySlotJoined('missing', 'nobody')).toBeUndefined();
		expect(hooks.notifySlotLeft('missing', 'nobody')).toBeUndefined();
		expect(hooks.notifyChatMessage('missing', 'nobody', 'no-message')).toBeUndefined();
		expect(hooks.notifyChatMessage(joined.id, bob.id, 'no-message')).toBeUndefined();

		await settled();
		expect(send).not.toHaveBeenCalled();
		expect(rejections).toEqual([]);
	});

	it('never throw or reject when every push service refuses or cannot be reached', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const hooks = await configured();
		let calls = 0;
		state.send = () =>
			calls++ % 2 === 0
				? Promise.reject(new Error('getaddrinfo ENOTFOUND fcm.googleapis.com'))
				: Promise.reject(Object.assign(new Error('refused'), { statusCode: 500, body: 'down' }));

		expect(() => callAll(hooks)).not.toThrow();
		await settled();

		expect(calls).toBe(SENDS);
		expect(rejections).toEqual([]);
		// Each failure is in the log with its cause.
		expect(log).toHaveBeenCalledTimes(SENDS);
		expect(log.mock.calls.flat().join('\n')).toMatch(/failed: no answer getaddrinfo ENOTFOUND/);
		expect(log.mock.calls.flat().join('\n')).toMatch(/failed: 500 down/);
	});

	it('never throw or reject when the sender itself throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const hooks = await configured();
		state.send = () => {
			throw new Error('To send a message with a payload, the subscription must have keys');
		};

		expect(() => callAll(hooks)).not.toThrow();
		await settled();

		expect(rejections).toEqual([]);
	});

	it('never throw or reject when the database cannot be opened, and log why', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const hooks = await configured();
		state.brokenDb = true;

		expect(() => callAll(hooks)).not.toThrow();
		await settled();

		expect(rejections).toEqual([]);
		expect(log).toHaveBeenCalledTimes(HOOKS);
		for (const what of [
			'posted',
			'claimed',
			'released',
			'cancelled',
			'opened',
			'joined',
			'left',
			'chat'
		]) {
			expect(log).toHaveBeenCalledWith(
				`[push] ${what} notification failed:`,
				expect.objectContaining({ message: 'SQLITE_CANTOPEN: unable to open database file' })
			);
		}
	});

	it('do nothing at all on a server without keys, and say so nowhere', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const hooks = await freshHooks({});
		const send = vi.fn(state.send);
		state.send = send;
		// Not even the database is asked for.
		state.brokenDb = true;

		expect(hooks.pushSetup()).toBeNull();
		expect(callAll(hooks)).toEqual(NOTHING);
		await settled();

		expect(send).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
		expect(rejections).toEqual([]);
	});

	it('are off, with the reason logged once, when the keys are set but wrong', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const keys = generateVAPIDKeys();
		const hooks = await freshHooks({
			VAPID_PUBLIC_KEY: keys.publicKey,
			VAPID_PRIVATE_KEY: keys.privateKey
		});
		const send = vi.fn(state.send);
		state.send = send;

		expect(hooks.pushSetup()).toBeNull();
		callAll(hooks);
		await settled();

		expect(send).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledExactlyOnceWith(
			'[push] Notifications are off: VAPID_SUBJECT is not set'
		);
	});

	it('pushSetup gives the public key a browser subscribes with', async () => {
		const keys = generateVAPIDKeys();
		const hooks = await freshHooks({
			VAPID_PUBLIC_KEY: keys.publicKey,
			VAPID_PRIVATE_KEY: keys.privateKey,
			VAPID_SUBJECT: 'mailto:ana@catchup.example'
		});

		expect(hooks.pushSetup()?.publicKey).toBe(keys.publicKey);
		expect(JSON.stringify(hooks.pushSetup())).not.toContain(keys.privateKey);
	});
});
