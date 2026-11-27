import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	couldTurnOn,
	keyBytes,
	lastDeliveredText,
	pushSupport,
	refreshSubscription,
	runTest,
	screenFor,
	setSwitch,
	TEST_WAIT_MS,
	testReport,
	thisBrowser,
	turnOff,
	turnOn,
	type Answer,
	type PushBrowser,
	type PushSupport,
	type SubscriptionLike,
	type TestAnswer
} from '#lib/push/client.ts';
import { pushRefused, pushShown, type PushAck } from '#lib/push/payload.ts';

/** A real-sized server key: 65 bytes in base64url. */
const SERVER_KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const MARKER = 'catchup-push';

type Reply = { status: number; body: unknown } | 'signed-out' | 'offline' | 'html';
type Call = { path: string; body: Record<string, unknown> };

/** What the server answers when it takes a subscription for `userId`. */
function taken(userId = 'ana', switches = { notifyNewSlots: true, notifyActivity: true }): Reply {
	return { status: 200, body: { userId, ...switches, lastSuccessAt: null } };
}

function refused(status: number, code: string, message: string): Reply {
	return { status, body: { code, message } };
}

/**
 * A browser with push, in a state a test chooses, that keeps a log of everything it was asked
 * to do, in order.
 */
function fakeBrowser(
	start: {
		support?: PushSupport;
		permission?: NotificationPermission;
		/** What the person answers when asked. */
		answer?: NotificationPermission;
		subscribed?: boolean;
		marker?: Record<string, unknown> | null;
		online?: boolean;
		worker?: 'ok' | 'missing';
		subscribe?: 'ok' | 'fails';
		reply?: (call: Call) => Reply | Promise<Reply>;
	} = {}
) {
	const log: string[] = [];
	const calls: Call[] = [];
	const stored = new Map<string, string>();
	if (start.marker) stored.set(MARKER, JSON.stringify(start.marker));
	const listeners = new Set<(ack: PushAck) => void>();
	let permission = start.permission ?? 'granted';
	let made = 0;
	let current: SubscriptionLike | null = null;
	const keysUsed: Uint8Array[] = [];

	function make(): SubscriptionLike {
		const endpoint = `https://fcm.googleapis.com/fcm/send/device-${++made}`;
		const subscription: SubscriptionLike = {
			endpoint,
			toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }),
			unsubscribe: () => {
				log.push(`unsubscribe ${endpoint}`);
				if (current === subscription) current = null;
				return Promise.resolve(true);
			}
		};
		return subscription;
	}
	if (start.subscribed) current = make();

	const state = {
		reply: start.reply ?? (() => taken()),
		online: start.online ?? true
	};

	const browser: PushBrowser = {
		support: () => start.support ?? 'ready',
		permission: () => permission,
		requestPermission: () => {
			log.push('ask');
			permission = start.answer ?? 'granted';
			return Promise.resolve(permission);
		},
		pushManager: () => {
			if (start.worker === 'missing') {
				return Promise.reject(new Error("this page's background worker didn't start"));
			}
			return Promise.resolve({
				getSubscription: () => Promise.resolve(current),
				subscribe: (options) => {
					log.push('subscribe');
					keysUsed.push(options.applicationServerKey);
					if (start.subscribe === 'fails') {
						return Promise.reject(new Error('Registration failed - push service error'));
					}
					current = make();
					return Promise.resolve(current);
				}
			});
		},
		fetch: async (input, init) => {
			const call = {
				path: input,
				body: JSON.parse(typeof init.body === 'string' ? init.body : 'null') as Record<
					string,
					unknown
				>
			};
			expect(init).toMatchObject({
				method: 'POST',
				headers: { 'content-type': 'application/json' }
			});
			log.push(`post ${input}`);
			calls.push(call);
			const reply = await state.reply(call);
			if (reply === 'offline') throw new TypeError('Failed to fetch');
			if (reply === 'signed-out' || reply === 'html') {
				// A signed-out post is redirected to the welcome page, and `fetch` follows.
				const page = new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
				Object.defineProperties(page, {
					redirected: { value: reply === 'signed-out' },
					url: { value: `https://catchup.example${reply === 'signed-out' ? '/welcome' : '/'}` }
				});
				return page;
			}
			return Response.json(reply.body, { status: reply.status });
		},
		online: () => state.online,
		storage: () => ({
			getItem: (key) => stored.get(key) ?? null,
			setItem: (key, value) => void stored.set(key, value),
			removeItem: (key) => void stored.delete(key)
		}),
		onAck: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		}
	};

	return {
		browser,
		log,
		calls,
		state,
		keysUsed,
		listeners,
		endpoint: () => current?.endpoint ?? null,
		marker: () => JSON.parse(stored.get(MARKER) ?? 'null') as Record<string, unknown> | null,
		ack: (ack: PushAck) => listeners.forEach((listener) => listener(ack))
	};
}

describe('pushSupport', () => {
	const all = { secure: true, serviceWorker: true, pushManager: true, notification: true };
	const none = { secure: true, serviceWorker: true, pushManager: false, notification: false };

	it('is ready where the three features are, whatever the device', () => {
		expect(pushSupport({ ...all, platform: 'android', installed: false })).toBe('ready');
		expect(pushSupport({ ...all, platform: 'ios', installed: true })).toBe('ready');
		expect(pushSupport({ ...all, platform: 'desktop', installed: false })).toBe('ready');
	});

	it('on an iPhone without push: install first, or if installed, iOS is too old', () => {
		expect(pushSupport({ ...none, platform: 'ios', installed: false })).toBe('needs-install');
		expect(pushSupport({ ...none, platform: 'ios', installed: true })).toBe('old-ios');
	});

	it('elsewhere without push: plain http says so, anything else is unsupported', () => {
		const plain = { ...none, secure: false, serviceWorker: false };
		expect(pushSupport({ ...plain, platform: 'android', installed: false })).toBe('insecure');
		expect(pushSupport({ ...plain, platform: 'ios', installed: false })).toBe('insecure');
		expect(pushSupport({ ...none, platform: 'android', installed: false })).toBe('unsupported');
		expect(pushSupport({ ...none, platform: 'desktop', installed: true })).toBe('unsupported');
	});
});

describe('screenFor', () => {
	const ready = {
		configured: true,
		support: 'ready',
		permission: 'default',
		subscribed: false
	} as const;

	it('a server without keys comes before everything else', () => {
		expect(screenFor({ ...ready, configured: false, subscribed: true })).toBe('not-configured');
		expect(screenFor({ ...ready, configured: false, support: 'needs-install' })).toBe(
			'not-configured'
		);
	});

	it('then what the device cannot do, then a refusal, then on or off', () => {
		expect(screenFor({ ...ready, support: 'needs-install' })).toBe('needs-install');
		expect(screenFor({ ...ready, support: 'unsupported', permission: 'denied' })).toBe(
			'unsupported'
		);
		expect(screenFor({ ...ready, permission: 'denied', subscribed: true })).toBe('denied');
		expect(screenFor(ready)).toBe('off');
		expect(screenFor({ ...ready, permission: 'granted' })).toBe('off');
		expect(screenFor({ ...ready, permission: 'granted', subscribed: true })).toBe('on');
	});
});

describe('keyBytes', () => {
	it('decodes a base64url key, with or without the characters base64 lacks', () => {
		expect(keyBytes(SERVER_KEY)).toHaveLength(65);
		expect([...keyBytes('-_-_')]).toEqual([0xfb, 0xff, 0xbf]);
		expect([...keyBytes('AQI')]).toEqual([1, 2]);
	});
});

describe('turnOn', () => {
	it('asks for permission before anything else, subscribes, and tells the server', async () => {
		const device = fakeBrowser({ permission: 'default' });

		const on = await turnOn(device.browser, SERVER_KEY, 'ana');

		expect(device.log).toEqual(['ask', 'subscribe', 'post /api/push/subscribe']);
		expect([...device.keysUsed[0]]).toEqual([...keyBytes(SERVER_KEY)]);
		// The subscription as the browser gives it, and no claim to be a re-send.
		expect(device.calls[0].body).toEqual({
			endpoint: device.endpoint(),
			expirationTime: null,
			keys: { p256dh: 'P', auth: 'A' }
		});
		expect(on).toEqual({
			ok: true,
			value: {
				endpoint: device.endpoint(),
				state: { userId: 'ana', notifyNewSlots: true, notifyActivity: true, lastSuccessAt: null }
			}
		});
		expect(device.marker()).toEqual({
			user: 'ana',
			key: SERVER_KEY,
			newSlots: true,
			activity: true
		});
	});

	it('a refusal is final: nothing is subscribed and nothing is sent', async () => {
		const device = fakeBrowser({ permission: 'default', answer: 'denied' });

		expect(await turnOn(device.browser, SERVER_KEY, 'ana')).toEqual({
			ok: false,
			code: 'denied',
			message: ''
		});
		expect(device.log).toEqual(['ask']);
	});

	it('a prompt closed without an answer leaves them off and says so', async () => {
		const device = fakeBrowser({ permission: 'default', answer: 'default' });

		expect(await turnOn(device.browser, SERVER_KEY, 'ana')).toEqual({
			ok: false,
			code: 'dismissed',
			message: "You didn't allow them, so notifications are still off"
		});
		expect(device.log).toEqual(['ask']);
	});

	it('replaces a subscription the browser already holds, whoever made it', async () => {
		const device = fakeBrowser({ subscribed: true });
		const old = device.endpoint();

		const on = await turnOn(device.browser, SERVER_KEY, 'ana');

		expect(device.log).toEqual([
			'ask',
			`unsubscribe ${old}`,
			'subscribe',
			'post /api/push/subscribe'
		]);
		expect(on.ok && on.value.endpoint).not.toBe(old);
	});

	it('starts with the switches this browser remembers for this person, and nobody else’s', async () => {
		const marker = { user: 'ana', key: SERVER_KEY, newSlots: false, activity: true };
		const anas = fakeBrowser({ marker });
		await turnOn(anas.browser, SERVER_KEY, 'ana');
		expect(anas.calls[0].body).toMatchObject({ notifyNewSlots: false, notifyActivity: true });

		const bobs = fakeBrowser({ marker, reply: () => taken('bob') });
		await turnOn(bobs.browser, SERVER_KEY, 'bob');
		expect(bobs.calls[0].body).not.toHaveProperty('notifyNewSlots');
		expect(bobs.marker()).toMatchObject({ user: 'bob', newSlots: true });
	});

	it('says why when the browser cannot subscribe', async () => {
		const failing = fakeBrowser({ subscribe: 'fails' });
		expect(await turnOn(failing.browser, SERVER_KEY, 'ana')).toEqual({
			ok: false,
			code: 'browser',
			message: "This browser couldn't subscribe (Registration failed - push service error)"
		});
		const noWorker = fakeBrowser({ worker: 'missing' });
		expect(await turnOn(noWorker.browser, SERVER_KEY, 'ana')).toMatchObject({
			message: "This browser couldn't subscribe (this page's background worker didn't start)"
		});
		expect(failing.calls).toEqual([]);
	});

	it('drops the new subscription again when the server will not take it, and says why', async () => {
		const message = "This browser's push service, push.example.org, isn't on Catchup's list yet";
		const device = fakeBrowser({ reply: () => refused(400, 'unknown_host', message) });

		expect(await turnOn(device.browser, SERVER_KEY, 'ana')).toEqual({
			ok: false,
			code: 'unknown_host',
			message
		});
		expect(device.endpoint()).toBeNull();
		expect(device.marker()).toBeNull();
	});

	it('tells signed out, offline and no answer apart', async () => {
		const out = fakeBrowser({ reply: () => 'signed-out' });
		expect(await turnOn(out.browser, SERVER_KEY, 'ana')).toMatchObject({
			code: 'signed_out',
			message: "You're signed out on this device"
		});
		const offline = fakeBrowser({ reply: () => 'offline', online: false });
		expect(await turnOn(offline.browser, SERVER_KEY, 'ana')).toMatchObject({
			code: 'offline',
			message: "You're offline"
		});
		const silent = fakeBrowser({ reply: () => 'offline' });
		expect(await turnOn(silent.browser, SERVER_KEY, 'ana')).toMatchObject({
			code: 'no_answer',
			message: "Catchup didn't answer"
		});
		// A page of HTML that is not the welcome page (a proxy's error page) is not "signed out".
		const proxy = fakeBrowser({ reply: () => 'html' });
		expect(await turnOn(proxy.browser, SERVER_KEY, 'ana')).toMatchObject({
			code: 'no_answer',
			message: 'Catchup answered with something unexpected (200)'
		});
	});
});

describe('refreshSubscription (every time the app opens)', () => {
	const marker = { user: 'ana', key: SERVER_KEY, newSlots: true, activity: false };

	it('never asks for permission and does nothing where it was not given', async () => {
		for (const permission of ['default', 'denied'] as const) {
			const device = fakeBrowser({ permission, subscribed: true, marker });
			expect(await refreshSubscription(device.browser)).toEqual({ kind: 'off' });
			expect(device.log).toEqual([]);
		}
		const noPush = fakeBrowser({ support: 'needs-install', marker });
		expect(await refreshSubscription(noPush.browser)).toEqual({ kind: 'off' });
		expect(noPush.log).toEqual([]);
	});

	it('sends the subscription again, as a re-send for the person the browser remembers', async () => {
		const device = fakeBrowser({
			subscribed: true,
			marker,
			reply: () => taken('ana', { notifyNewSlots: true, notifyActivity: false })
		});

		const refreshed = await refreshSubscription(device.browser);

		expect(device.log).toEqual(['post /api/push/subscribe']);
		expect(device.calls[0].body).toEqual({
			endpoint: device.endpoint(),
			expirationTime: null,
			keys: { p256dh: 'P', auth: 'A' },
			notifyNewSlots: true,
			notifyActivity: false,
			resend: true,
			turnedOnBy: 'ana'
		});
		expect(refreshed).toMatchObject({
			kind: 'on',
			value: { endpoint: device.endpoint(), state: { notifyActivity: false } }
		});
	});

	it('a browser that remembers nobody says so, and learns who it is for from the answer', async () => {
		const device = fakeBrowser({ subscribed: true });

		await refreshSubscription(device.browser, SERVER_KEY);

		expect(device.calls[0].body).toMatchObject({ resend: true, turnedOnBy: null });
		expect(device.calls[0].body).not.toHaveProperty('notifyNewSlots');
		expect(device.marker()).toEqual({
			user: 'ana',
			key: SERVER_KEY,
			newSlots: true,
			activity: true
		});
	});

	it('makes a new subscription, silently, when the browser lost the one that was on', async () => {
		const device = fakeBrowser({ marker });

		const refreshed = await refreshSubscription(device.browser);

		expect(device.log).toEqual(['subscribe', 'post /api/push/subscribe']);
		expect([...device.keysUsed[0]]).toEqual([...keyBytes(SERVER_KEY)]);
		expect(device.calls[0].body).toMatchObject({
			resend: true,
			turnedOnBy: 'ana',
			notifyNewSlots: true,
			notifyActivity: false
		});
		expect(refreshed.kind).toBe('on');
	});

	it('makes none where notifications were never on, or were turned off', async () => {
		const device = fakeBrowser();
		expect(await refreshSubscription(device.browser, SERVER_KEY)).toEqual({ kind: 'off' });
		expect(device.log).toEqual([]);
	});

	it('gives up quietly where the browser will not subscribe without a tap', async () => {
		const device = fakeBrowser({ marker, subscribe: 'fails' });
		expect(await refreshSubscription(device.browser)).toEqual({ kind: 'off' });
		expect(device.calls).toEqual([]);
	});

	it.each([
		['taken', refused(409, 'taken', 'This browser is subscribed for another person')],
		[
			'not_subscribed',
			refused(404, 'not_subscribed', 'Notifications are not on for you on this device')
		],
		['signed_out (the redirect to the welcome page)', 'signed-out' as const],
		[
			'signed_out (the endpoint itself)',
			refused(401, 'signed_out', "You're signed out on this device")
		]
	])("drops a subscription that is not this person's: %s", async (_name, reply) => {
		const device = fakeBrowser({ subscribed: true, marker, reply: () => reply });
		const endpoint = device.endpoint();

		expect(await refreshSubscription(device.browser)).toEqual({ kind: 'off' });

		expect(device.log).toEqual(['post /api/push/subscribe', `unsubscribe ${endpoint}`]);
		expect(device.endpoint()).toBeNull();
		expect(device.marker()).toBeNull();
	});

	it('keeps everything when it could not tell, and says why', async () => {
		const offline = fakeBrowser({
			subscribed: true,
			marker,
			reply: () => 'offline',
			online: false
		});
		expect(await refreshSubscription(offline.browser)).toEqual({
			kind: 'unknown',
			code: 'offline',
			message: "You're offline"
		});
		expect(offline.endpoint()).not.toBeNull();
		expect(offline.marker()).toEqual(marker);

		const proxy = fakeBrowser({ subscribed: true, marker, reply: () => 'html' });
		expect(await refreshSubscription(proxy.browser)).toMatchObject({ kind: 'unknown' });
		expect(proxy.endpoint()).not.toBeNull();

		const message = "This browser's push service, push.example.org, isn't on Catchup's list yet";
		const unlisted = fakeBrowser({
			subscribed: true,
			marker,
			reply: () => refused(400, 'unknown_host', message)
		});
		expect(await refreshSubscription(unlisted.browser)).toEqual({
			kind: 'unknown',
			code: 'unknown_host',
			message
		});

		const noWorker = fakeBrowser({ subscribed: true, marker, worker: 'missing' });
		expect(await refreshSubscription(noWorker.browser)).toEqual({
			kind: 'unknown',
			code: 'browser',
			message: "this page's background worker didn't start"
		});
	});

	it('the app has one browser object, which is what the sharing below goes by', () => {
		expect(thisBrowser()).toBe(thisBrowser());
	});

	it('two at once on the same browser object share one run', async () => {
		const device = fakeBrowser({ subscribed: true, marker });

		const [first, second] = await Promise.all([
			refreshSubscription(device.browser),
			refreshSubscription(device.browser, SERVER_KEY)
		]);

		expect(device.calls).toHaveLength(1);
		expect(second).toBe(first);
		// And the next one runs again.
		await refreshSubscription(device.browser);
		expect(device.calls).toHaveLength(2);
	});

	it('a slow "not yours" to an old question cannot undo a turn-on made since', async () => {
		// The app opened on a browser that still holds someone else's subscription; the server is
		// slow to say so. Meanwhile the person taps "Turn on notifications".
		let answer: (reply: Reply) => void = () => {};
		const slow = new Promise<Reply>((resolve) => (answer = resolve));
		const device = fakeBrowser({
			subscribed: true,
			marker: { user: 'bob', key: SERVER_KEY },
			reply: (call) => (call.body.resend === true ? slow : taken('ana'))
		});
		const stale = device.endpoint();

		const refreshed = refreshSubscription(device.browser);
		const turned = turnOn(device.browser, SERVER_KEY, 'ana');
		await new Promise((resolve) => setTimeout(resolve, 0));
		// The question was put at once, as a tap requires; nothing else of the turn-on has begun.
		expect(device.log).toEqual(['ask', 'post /api/push/subscribe']);

		answer(refused(404, 'not_subscribed', 'Notifications are not on for you on this device'));

		expect(await refreshed).toEqual({ kind: 'off' });
		const on = await turned;
		expect(device.log).toEqual([
			'ask',
			'post /api/push/subscribe',
			`unsubscribe ${stale}`,
			'subscribe',
			'post /api/push/subscribe'
		]);
		expect(on.ok && on.value.endpoint).toBe(device.endpoint());
		expect(device.endpoint()).not.toBeNull();
		expect(device.marker()).toMatchObject({ user: 'ana' });
	});

	it('a turn-off waits for a refresh under way, so the refresh cannot bring them back', async () => {
		let answer: (reply: Reply) => void = () => {};
		const slow = new Promise<Reply>((resolve) => (answer = resolve));
		const device = fakeBrowser({
			subscribed: true,
			marker,
			reply: (call) =>
				call.path.endsWith('/subscribe') ? slow : { status: 200, body: { ok: true } }
		});

		const refreshed = refreshSubscription(device.browser);
		const turned = turnOff(device.browser);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(device.log).toEqual(['post /api/push/subscribe']);
		answer(taken());

		expect((await refreshed).kind).toBe('on');
		expect(await turned).toEqual({ ok: true, value: null });
		expect(device.endpoint()).toBeNull();
		expect(device.marker()).toBeNull();
		expect(device.log.at(-1)).toBe('post /api/push/unsubscribe');
	});

	it('survives storage that holds something else, or refuses to work', async () => {
		const odd = fakeBrowser({ subscribed: true, marker: { user: 7 } });
		await refreshSubscription(odd.browser, SERVER_KEY);
		expect(odd.calls[0].body).toMatchObject({ turnedOnBy: null });

		const device = fakeBrowser({ subscribed: true });
		const browser: PushBrowser = { ...device.browser, storage: () => null };
		expect((await refreshSubscription(browser, SERVER_KEY)).kind).toBe('on');
	});
});

describe('turnOff', () => {
	it('drops the subscription in the browser first, then tells the server which one', async () => {
		const device = fakeBrowser({ subscribed: true, marker: { user: 'ana', key: SERVER_KEY } });
		const endpoint = device.endpoint();

		expect(await turnOff(device.browser)).toEqual({ ok: true, value: null });

		expect(device.log).toEqual([`unsubscribe ${endpoint}`, 'post /api/push/unsubscribe']);
		expect(device.calls[0].body).toEqual({ endpoint });
		expect(device.marker()).toBeNull();
	});

	it('works with no connection: off in the browser is off', async () => {
		const device = fakeBrowser({
			subscribed: true,
			marker: { user: 'ana', key: SERVER_KEY },
			reply: () => 'offline',
			online: false
		});

		expect(await turnOff(device.browser)).toEqual({ ok: true, value: null });
		expect(device.endpoint()).toBeNull();
		// And the app will not turn them back on the next time it opens.
		expect(await refreshSubscription(device.browser)).toEqual({ kind: 'off' });
		expect(device.endpoint()).toBeNull();
	});

	it('says why when the browser cannot', async () => {
		const device = fakeBrowser({ worker: 'missing' });
		expect(await turnOff(device.browser)).toEqual({
			ok: false,
			code: 'browser',
			message: "This browser couldn't turn them off (this page's background worker didn't start)"
		});
	});
});

describe('setSwitch', () => {
	it('sets one switch on the server and remembers both as they are now', async () => {
		const device = fakeBrowser({
			subscribed: true,
			marker: { user: 'ana', key: SERVER_KEY, newSlots: true, activity: true },
			reply: () => taken('ana', { notifyNewSlots: false, notifyActivity: true })
		});

		const changed = await setSwitch(device.browser, device.endpoint()!, 'notifyNewSlots', false);

		expect(device.calls).toEqual([
			{
				path: '/api/push/preferences',
				body: { endpoint: device.endpoint(), notifyNewSlots: false }
			}
		]);
		expect(changed.ok && changed.value.notifyNewSlots).toBe(false);
		expect(device.marker()).toMatchObject({ newSlots: false, activity: true });
	});

	it('leaves what it remembers alone when the server did not take it', async () => {
		const marker = { user: 'ana', key: SERVER_KEY, newSlots: true, activity: true };
		const device = fakeBrowser({ subscribed: true, marker, reply: () => 'offline', online: false });

		expect(await setSwitch(device.browser, 'x', 'notifyActivity', false)).toMatchObject({
			ok: false,
			message: "You're offline"
		});
		expect(device.marker()).toEqual(marker);
	});
});

describe('couldTurnOn (the nudge on a slot page)', () => {
	it('is true where notifications could be on and are not', async () => {
		expect(await couldTurnOn(fakeBrowser({ permission: 'default' }).browser, 'ana')).toBe(true);
		expect(await couldTurnOn(fakeBrowser({ permission: 'granted' }).browser, 'ana')).toBe(true);
		// An iPhone in a browser tab: the link leads to how to install.
		expect(await couldTurnOn(fakeBrowser({ support: 'needs-install' }).browser, 'ana')).toBe(true);
	});

	it('is false where they are on, were refused, or cannot be had', async () => {
		expect(await couldTurnOn(fakeBrowser({ subscribed: true }).browser, 'ana')).toBe(false);
		expect(await couldTurnOn(fakeBrowser({ permission: 'denied' }).browser, 'ana')).toBe(false);
		for (const support of ['unsupported', 'old-ios', 'insecure'] as const) {
			expect(await couldTurnOn(fakeBrowser({ support }).browser, 'ana')).toBe(false);
		}
		expect(await couldTurnOn(fakeBrowser({ worker: 'missing' }).browser, 'ana')).toBe(false);
	});

	it('never asks for anything', async () => {
		const device = fakeBrowser({ permission: 'default' });
		await couldTurnOn(device.browser, 'ana');
		expect(device.log).toEqual([]);
	});

	describe('after "Turn off on this device"', () => {
		const marker = { user: 'ana', key: SERVER_KEY, newSlots: true, activity: true };

		it('leaves the person who turned them off alone, and nobody else', async () => {
			const device = fakeBrowser({ subscribed: true, marker });
			expect(await couldTurnOn(device.browser, 'ana')).toBe(false);

			await turnOff(device.browser, 'ana');

			// Off, and it could be on: but Ana said no, here, herself.
			expect(device.endpoint()).toBeNull();
			expect(await couldTurnOn(device.browser, 'ana')).toBe(false);
			// The next person to use this browser said nothing of the kind.
			expect(await couldTurnOn(device.browser, 'bob')).toBe(true);
		});

		it('is remembered also when the server could not be told, or there was nothing to drop', async () => {
			const offline = fakeBrowser({
				subscribed: true,
				marker,
				reply: () => 'offline',
				online: false
			});
			await turnOff(offline.browser, 'ana');
			expect(await couldTurnOn(offline.browser, 'ana')).toBe(false);

			const none = fakeBrowser();
			await turnOff(none.browser, 'ana');
			expect(await couldTurnOn(none.browser, 'ana')).toBe(false);
		});

		it('is forgotten when they turn notifications on again', async () => {
			const device = fakeBrowser({ subscribed: true, marker });
			await turnOff(device.browser, 'ana');

			await turnOn(device.browser, SERVER_KEY, 'ana');
			expect(await couldTurnOn(device.browser, 'ana')).toBe(false);

			// Off again without having chosen it (the push service called the subscription
			// expired): the line may come back.
			await turnOff(device.browser);
			expect(device.endpoint()).toBeNull();
			expect(await couldTurnOn(device.browser, 'ana')).toBe(true);
		});

		it('is kept when turning on again did not work', async () => {
			const device = fakeBrowser({ subscribed: true, marker });
			await turnOff(device.browser, 'ana');
			device.state.reply = () => 'offline';

			expect((await turnOn(device.browser, SERVER_KEY, 'ana')).ok).toBe(false);

			expect(await couldTurnOn(device.browser, 'ana')).toBe(false);
		});

		it('is not a choice when the subscription was dropped for another reason', async () => {
			const device = fakeBrowser({ subscribed: true, marker });
			await turnOff(device.browser);
			expect(await couldTurnOn(device.browser, 'ana')).toBe(true);
		});

		it('changes nothing on the notifications screen: off, with the button to turn them on', async () => {
			const device = fakeBrowser({ subscribed: true, marker });
			await turnOff(device.browser, 'ana');

			const refreshed = await refreshSubscription(device.browser, SERVER_KEY);

			expect(refreshed).toEqual({ kind: 'off' });
			expect(
				screenFor({
					configured: true,
					support: device.browser.support(),
					permission: device.browser.permission(),
					subscribed: refreshed.kind === 'on'
				})
			).toBe('off');
			// And the app does not turn them back on by itself.
			expect(device.endpoint()).toBeNull();
		});

		it('works without storage: the line just comes back', async () => {
			const device = fakeBrowser({ subscribed: true });
			const browser: PushBrowser = { ...device.browser, storage: () => null };
			expect(await turnOff(browser, 'ana')).toEqual({ ok: true, value: null });
			expect(await couldTurnOn(browser, 'ana')).toBe(true);
		});
	});
});

describe('testReport', () => {
	const accepted: Answer<TestAnswer> = {
		ok: true,
		value: { ok: true, host: 'fcm.googleapis.com', status: 201, lastSuccessAt: 1 }
	};
	const refusedBy = (
		status: number | null,
		reason: string,
		removed = false
	): Answer<TestAnswer> => ({
		ok: true,
		value: { ok: false, host: 'web.push.apple.com', status, reason, removed }
	});

	it('accepted: names the push service and its status, then what the device did', () => {
		expect(testReport(accepted)).toEqual({
			text: 'The push service (fcm.googleapis.com) accepted it: 201. Waiting for it to arrive on this device…',
			failed: false
		});
		expect(testReport(accepted, { kind: 'shown' })).toEqual({
			text: 'The push service (fcm.googleapis.com) accepted it: 201. It arrived and was shown on this device.',
			failed: false
		});
		expect(testReport(accepted, { kind: 'not-shown', reason: 'No permission' })).toEqual({
			text: 'The push service (fcm.googleapis.com) accepted it: 201. It arrived, but this device refused to show it: No permission.',
			failed: true
		});
		expect(testReport(accepted, { kind: 'late' })).toEqual({
			text: "The push service (fcm.googleapis.com) accepted it: 201, but nothing has arrived on this device after 15 seconds. Check that notifications are allowed for Catchup in this device's settings, and that Do Not Disturb and battery saver are off.",
			failed: true
		});
	});

	it('refused: the status and the push service’s own reason', () => {
		expect(testReport(refusedBy(429, 'TooManyRequests'))).toEqual({
			text: 'The push service (web.push.apple.com) refused it: 429 TooManyRequests.',
			failed: true
		});
		expect(testReport(refusedBy(500, '')).text).toBe(
			'The push service (web.push.apple.com) refused it: 500.'
		);
		expect(testReport(refusedBy(403, 'BadJwtToken')).text).toBe(
			"The push service (web.push.apple.com) refused it: 403 BadJwtToken. If the server's keys were changed, turn notifications off and on again."
		);
		expect(testReport(refusedBy(410, 'Unregistered', true)).text).toBe(
			"The push service (web.push.apple.com) refused it: 410 Unregistered. This device's subscription had expired, so it was removed. Turn notifications on again."
		);
	});

	it('never reached: which push service, and the network’s reason', () => {
		expect(testReport(refusedBy(null, 'getaddrinfo ENOTFOUND web.push.apple.com'))).toEqual({
			text: "Catchup's server couldn't reach the push service (web.push.apple.com): getaddrinfo ENOTFOUND web.push.apple.com.",
			failed: true
		});
	});

	it('not sent at all: why', () => {
		expect(
			testReport({
				ok: false,
				code: 'too_many',
				message: 'That is a lot of tests. Try again in a minute'
			})
		).toEqual({
			text: "The test wasn't sent: That is a lot of tests. Try again in a minute.",
			failed: true
		});
	});
});

describe('runTest', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	const accepted = {
		status: 200,
		body: { ok: true, host: 'fcm.googleapis.com', status: 201, lastSuccessAt: 5 }
	};

	/** Starts a test on a subscribed device and collects what it reports. */
	function start(reply: Reply) {
		const device = fakeBrowser({ subscribed: true, reply: () => reply });
		const reports: string[] = [];
		const done = runTest(device.browser, device.endpoint()!, (report) => reports.push(report.text));
		return { device, reports, done };
	}

	it('reports what the push service said, then that the notification was shown', async () => {
		const { device, reports, done } = start(accepted);
		await vi.advanceTimersByTimeAsync(0);
		expect(device.calls).toEqual([
			{ path: '/api/push/test', body: { endpoint: device.endpoint() } }
		]);
		expect(reports).toEqual([
			'The push service (fcm.googleapis.com) accepted it: 201. Waiting for it to arrive on this device…'
		]);

		// News of some other notification is not the test's.
		device.ack(pushShown('slot-abc'));
		await vi.advanceTimersByTimeAsync(1000);
		expect(reports).toHaveLength(1);

		device.ack(pushShown('test'));
		const answer = await done;

		expect(reports[1]).toBe(
			'The push service (fcm.googleapis.com) accepted it: 201. It arrived and was shown on this device.'
		);
		expect(answer).toMatchObject({ ok: true, value: { lastSuccessAt: 5 } });
		expect(device.listeners.size).toBe(0);
	});

	it('hears a notification that arrives before the server has answered', async () => {
		const { device, reports, done } = start(accepted);
		device.ack(pushShown('test'));

		await done;

		expect(reports.at(-1)).toMatch(/It arrived and was shown on this device\.$/);
	});

	it('says so when the device refused to show it', async () => {
		const { device, reports, done } = start(accepted);
		await vi.advanceTimersByTimeAsync(0);
		device.ack(pushRefused('test', new Error('No notification permission has been granted')));
		await done;

		expect(reports.at(-1)).toMatch(
			/It arrived, but this device refused to show it: No notification permission has been granted\.$/
		);
	});

	it('gives up waiting after 15 seconds and says where to look', async () => {
		const { device, reports, done } = start(accepted);
		await vi.advanceTimersByTimeAsync(TEST_WAIT_MS - 1);
		expect(reports).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		await done;

		expect(reports.at(-1)).toMatch(
			/accepted it: 201, but nothing has arrived on this device after 15 seconds\./
		);
		expect(device.listeners.size).toBe(0);
	});

	it('does not wait for a notification the push service refused, or that was never sent', async () => {
		const refusal = start({
			status: 200,
			body: {
				ok: false,
				host: 'fcm.googleapis.com',
				status: 403,
				reason: 'Forbidden',
				removed: false
			}
		});
		await refusal.done;
		expect(refusal.reports).toHaveLength(1);
		expect(refusal.reports[0]).toMatch(
			/^The push service \(fcm\.googleapis\.com\) refused it: 403 Forbidden\./
		);

		const limited = start(
			refused(429, 'too_many', 'That is a lot of tests. Try again in a minute')
		);
		await limited.done;
		expect(limited.reports).toEqual([
			"The test wasn't sent: That is a lot of tests. Try again in a minute."
		]);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('lastDeliveredText', () => {
	const NOW = Date.UTC(2026, 10, 27, 12, 0);

	it('says when, in the viewer’s zone, or that nothing was delivered', () => {
		expect(lastDeliveredText(null, 'Europe/Sofia', NOW)).toBe(
			'Nothing delivered to this device yet.'
		);
		expect(lastDeliveredText(NOW - 20 * 60 * 1000, 'Europe/Sofia', NOW)).toBe(
			'Last delivered to this device: 13:40 today.'
		);
		expect(lastDeliveredText(Date.UTC(2026, 10, 25, 9, 5), 'Europe/Sofia', NOW)).toBe(
			'Last delivered to this device: 11:05 on Wed 25 Nov.'
		);
	});
});
