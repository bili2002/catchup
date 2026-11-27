import { generateVAPIDKeys } from 'web-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { getDb } from '#lib/server/db/index.ts';
import { pushSubscriptions, type User } from '#lib/server/db/schema.ts';
import { signedIn, subscriptionKeys } from '#lib/server/push/fixtures.ts';
import type { Caller } from '#lib/server/push/index.ts';
import { POST as preferences } from './preferences/+server.ts';
import { MAX_BODY_BYTES } from './request.ts';
import { POST as subscribe } from './subscribe/+server.ts';
import { POST as unsubscribe } from './unsubscribe/+server.ts';

const state = vi.hoisted(() => {
	const env: Record<string, string | undefined> = {};
	return { env };
});

vi.mock('#lib/server/db/index.ts', async () => {
	const { createTestDb } = await import('#lib/server/db/open.ts');
	const db = createTestDb();
	return { getDb: () => db };
});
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

const keys = generateVAPIDKeys();
state.env = {
	VAPID_PUBLIC_KEY: keys.publicKey,
	VAPID_PRIVATE_KEY: keys.privateKey,
	VAPID_SUBJECT: 'https://catchup.example'
};

const ORIGIN = 'https://catchup.example';
/** Any of the three: each is typed for its own route, and all take the same parts of an event. */
type Handler = (event: never) => Response | Promise<Response>;
type Who = { user: User; caller: Caller } | null;

/** A browser's JSON post to one of the endpoints, as the hook hands it on. */
function post(
	handler: Handler,
	who: Who,
	body: unknown,
	headers: Record<string, string> = {}
): Promise<Response> {
	const request = new Request(`${ORIGIN}/api/push/x`, {
		method: 'POST',
		headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
	const event = {
		request,
		url: new URL(request.url),
		locals: {
			user: who?.user ?? null,
			sessionId: who?.caller.sessionId ?? null,
			tz: 'Europe/Sofia'
		}
	};
	return Promise.resolve(handler(event as never));
}

/** What a browser posts: the JSON of its `PushSubscription`. */
function browserSubscription(host?: string) {
	const { endpoint, p256dh, auth } = subscriptionKeys(host);
	return { endpoint, keys: { p256dh, auth } };
}

function rows() {
	return getDb().select().from(pushSubscriptions).all();
}

let ana: NonNullable<Who>;
let bob: NonNullable<Who>;

beforeEach(() => {
	const db = getDb();
	db.delete(pushSubscriptions).run();
	const [a, b] = [insertUser(db, { displayName: 'Ana' }), insertUser(db, { displayName: 'Bob' })];
	ana = { user: a, caller: signedIn(db, a) };
	bob = { user: b, caller: signedIn(db, b) };
});
afterEach(() => vi.restoreAllMocks());

describe('every endpoint', () => {
	const endpoints: [string, Handler][] = [
		['subscribe', subscribe],
		['preferences', preferences],
		['unsubscribe', unsubscribe]
	];

	it.each(endpoints)('%s refuses a caller who is not signed in', async (_name, handler) => {
		const response = await post(handler, null, browserSubscription());
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({
			code: 'signed_out',
			message: "You're signed out on this device"
		});
	});

	it.each(endpoints)(
		'%s refuses a post from another site, or with no origin',
		async (_name, handler) => {
			for (const origin of ['https://evil.example', 'http://catchup.example', 'null', '']) {
				const response = await post(handler, ana, browserSubscription(), { origin });
				expect(response.status, origin).toBe(403);
				expect(await response.json()).toMatchObject({ code: 'cross_site' });
			}
			expect(rows()).toEqual([]);
		}
	);

	it.each(endpoints)('%s takes JSON only', async (_name, handler) => {
		const body = JSON.stringify(browserSubscription());
		// The types a form on another site can post without asking, and none at all.
		for (const type of [
			'text/plain',
			'application/x-www-form-urlencoded',
			'multipart/form-data',
			''
		]) {
			const response = await post(handler, ana, body, { 'content-type': type });
			expect(response.status, type).toBe(415);
		}
		for (const notAnObject of ['{"endpoint":', '[]', '"endpoint"', 'null', '7']) {
			const response = await post(handler, ana, notAnObject);
			expect(response.status, notAnObject).toBe(400);
			expect(await response.json()).toMatchObject({ code: 'bad_json' });
		}
		expect(rows()).toEqual([]);
	});

	it.each(endpoints)('%s reads at most 4 KB', async (_name, handler) => {
		const big = { ...browserSubscription(), padding: 'x'.repeat(MAX_BODY_BYTES) };
		const response = await post(handler, ana, big);
		expect(response.status).toBe(413);
		// Counted in bytes, not characters.
		const wide = await post(handler, ana, { padding: 'й'.repeat(MAX_BODY_BYTES / 2) });
		expect(wide.status).toBe(413);
		expect(rows()).toEqual([]);
	});

	it('accepts a content type with a character set', async () => {
		const response = await post(subscribe, ana, browserSubscription(), {
			'content-type': 'application/json; charset=utf-8'
		});
		expect(response.status).toBe(200);
	});
});

describe('POST /api/push/subscribe', () => {
	it('records the subscription for the caller and answers with the switches, never the address', async () => {
		const subscription = browserSubscription();

		const response = await post(subscribe, ana, { ...subscription, expirationTime: null });

		expect(response.status).toBe(200);
		const answer = await response.text();
		expect(JSON.parse(answer)).toEqual({
			userId: ana.user.id,
			notifyNewSlots: true,
			notifyActivity: true,
			lastSuccessAt: null
		});
		expect(answer).not.toContain(subscription.endpoint);
		expect(rows()).toEqual([
			expect.objectContaining({ ...ana.caller, endpoint: subscription.endpoint })
		]);
	});

	it('names the push service it does not know, to the person and in the log', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});

		const response = await post(subscribe, ana, browserSubscription('push.example.org'));

		const message = "This browser's push service, push.example.org, isn't on Catchup's list yet";
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ code: 'unknown_host', message });
		expect(log).toHaveBeenCalledExactlyOnceWith(`[push] ${message}`);
		expect(rows()).toEqual([]);
	});

	it('refuses a subscription that is not one, without logging what was sent', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const response = await post(subscribe, ana, { endpoint: 'http://100.102.96.122:8082/x' });
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ code: 'invalid' });
		expect(log).not.toHaveBeenCalled();
	});

	it("leaves another person's subscription alone: 409", async () => {
		const subscription = browserSubscription();
		await post(subscribe, ana, subscription);
		const stored = rows();

		const response = await post(subscribe, bob, { ...subscription, notifyActivity: false });

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: 'taken' });
		expect(rows()).toEqual(stored);
	});

	it('starts a new row with the switches the browser remembers', async () => {
		const response = await post(subscribe, ana, {
			...browserSubscription(),
			notifyNewSlots: false,
			notifyActivity: 'no'
		});
		expect(await response.json()).toMatchObject({ notifyNewSlots: false, notifyActivity: true });
	});

	it('a re-send signs up nobody the browser does not remember: 404', async () => {
		const subscription = browserSubscription();
		for (const turnedOnBy of [ana.user.id, null, undefined, 7]) {
			const response = await post(subscribe, bob, { ...subscription, resend: true, turnedOnBy });
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({ code: 'not_subscribed' });
		}
		expect(rows()).toEqual([]);

		const own = await post(subscribe, bob, {
			...subscription,
			resend: true,
			turnedOnBy: bob.user.id
		});
		expect(own.status).toBe(200);
		expect(rows()).toHaveLength(1);
	});
});

describe('POST /api/push/preferences and /unsubscribe', () => {
	it("set a switch on, and delete, only the caller's own subscription", async () => {
		const subscription = browserSubscription();
		await post(subscribe, ana, subscription);
		const { endpoint } = subscription;

		const notBobs = await post(preferences, bob, { endpoint, notifyNewSlots: false });
		expect(notBobs.status).toBe(404);
		expect(await notBobs.json()).toMatchObject({ code: 'not_subscribed' });
		expect((await post(unsubscribe, bob, { endpoint })).status).toBe(200);
		expect(rows()).toEqual([expect.objectContaining({ notifyNewSlots: true })]);

		const changed = await post(preferences, ana, { endpoint, notifyNewSlots: false });
		expect(await changed.json()).toMatchObject({ notifyNewSlots: false, notifyActivity: true });
		expect(rows()).toEqual([expect.objectContaining({ notifyNewSlots: false })]);

		const gone = await post(unsubscribe, ana, { endpoint });
		expect(await gone.json()).toEqual({ ok: true });
		expect(rows()).toEqual([]);
		// Again: nothing to delete, same answer.
		expect((await post(unsubscribe, ana, { endpoint })).status).toBe(200);
	});

	it('say what is missing', async () => {
		const { endpoint } = browserSubscription();
		expect((await post(preferences, ana, { endpoint })).status).toBe(400);
		expect((await post(preferences, ana, { endpoint, notifyNewSlots: 'off' })).status).toBe(400);
		expect((await post(preferences, ana, { notifyNewSlots: false })).status).toBe(400);
		expect((await post(unsubscribe, ana, {})).status).toBe(400);
	});
});

describe('on a server without keys', () => {
	it('subscribe says so; forgetting a subscription still works', async () => {
		const subscription = browserSubscription();
		await post(subscribe, ana, subscription);
		const configured = state.env;
		state.env = {};
		vi.resetModules();
		try {
			const [subscribing, unsubscribing] = await Promise.all([
				import('./subscribe/+server.ts'),
				import('./unsubscribe/+server.ts')
			]);
			const response = await post(subscribing.POST, ana, subscription);
			expect(response.status).toBe(503);
			expect(await response.json()).toEqual({
				code: 'not_configured',
				message: "Notifications aren't set up on this server yet"
			});
			expect((await post(unsubscribing.POST, ana, subscription)).status).toBe(200);
			expect(rows()).toEqual([]);
		} finally {
			state.env = configured;
			vi.resetModules();
		}
	});
});
