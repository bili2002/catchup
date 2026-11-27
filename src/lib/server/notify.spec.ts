import { generateVAPIDKeys } from 'web-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { pushSubscriptions, type Slot, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { insertSubscription } from '#lib/server/push/fixtures.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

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

const HOUR_MS = 60 * 60 * 1000;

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
	let open: Slot;
	let claimed: Slot;
	let released: Slot;
	let cancelled: Slot;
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
		addFriendship(db, ana.id, bob.id, Date.now());
		insertSubscription(db, ana);
		insertSubscription(db, bob);
		const soon = Date.now() + HOUR_MS;
		open = insertSlot(db, ana.id, { startsAt: soon });
		claimed = insertSlot(db, ana.id, { startsAt: soon + 2 * HOUR_MS, claimedBy: bob.id });
		released = insertSlot(db, ana.id, { startsAt: soon + 4 * HOUR_MS, releasedBy: bob.id });
		cancelled = insertSlot(db, ana.id, {
			startsAt: soon + 6 * HOUR_MS,
			claimedBy: bob.id,
			status: 'cancelled'
		});
	});
	afterEach(() => {
		process.off('unhandledRejection', onRejection);
		vi.restoreAllMocks();
	});

	/** Calls all four, each for a slot in the state that hook is called in. */
	function callAll(hooks: Awaited<ReturnType<typeof freshHooks>>): unknown[] {
		return [
			hooks.notifySlotPosted(open.id),
			hooks.notifySlotClaimed(claimed.id),
			hooks.notifySlotReleased(released.id, bob.id),
			hooks.notifySlotCancelled(cancelled.id, bob.id)
		];
	}

	it('return nothing at once and send only after the caller has gone on', async () => {
		const hooks = await configured();
		const sent: string[] = [];
		state.send = (to) => {
			sent.push(to.endpoint);
			return Promise.resolve({ statusCode: 201 });
		};

		expect(callAll(hooks)).toEqual([undefined, undefined, undefined, undefined]);
		// Nothing has happened yet: not a query, not a request.
		expect(sent).toEqual([]);

		await settled();
		// Posted to Bob; claimed and released to Ana; cancelled to Bob.
		expect(sent).toHaveLength(4);
		expect(rejections).toEqual([]);
	});

	it('return nothing for a slot that does not exist, and send nothing', async () => {
		const hooks = await configured();
		const send = vi.fn(state.send);
		state.send = send;

		expect(hooks.notifySlotPosted('missing')).toBeUndefined();
		expect(hooks.notifySlotClaimed('missing')).toBeUndefined();
		expect(hooks.notifySlotReleased('missing', 'nobody')).toBeUndefined();
		expect(hooks.notifySlotCancelled('missing', null)).toBeUndefined();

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

		expect(calls).toBe(4);
		expect(rejections).toEqual([]);
		// Each failure is in the log with its cause.
		expect(log).toHaveBeenCalledTimes(4);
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
		expect(log).toHaveBeenCalledTimes(4);
		expect(log).toHaveBeenCalledWith(
			'[push] claimed notification failed:',
			expect.objectContaining({ message: 'SQLITE_CANTOPEN: unable to open database file' })
		);
	});

	it('do nothing at all on a server without keys, and say so nowhere', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const hooks = await freshHooks({});
		const send = vi.fn(state.send);
		state.send = send;
		// Not even the database is asked for.
		state.brokenDb = true;

		expect(hooks.pushSetup()).toBeNull();
		expect(callAll(hooks)).toEqual([undefined, undefined, undefined, undefined]);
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
