// Notifications as the browser sees them: whether this device can have them, turning them on
// and off, keeping the server's copy of the subscription fresh, and the test button's report.
//
// Everything here works on a `PushBrowser`, the few browser features push needs. The app uses
// `thisBrowser()`; tests hand in their own, so every path runs without a phone.
//
// Rules this file keeps:
// - The browser is asked for permission only inside `turnOn`, which runs from a tap. Nothing here
//   prompts by itself.
// - "On" means the browser holds a subscription AND the server has it for the signed-in person.
//   A subscription the server will not take for this person (someone else's, or nobody's) is
//   dropped in the browser too, so one person's notifications never arrive for the next.
// - An endpoint goes to this app's own server and nowhere else.

import { isInstalled } from '#lib/installed.ts';
import { platformOf, type Platform } from '#lib/platform.ts';
import {
	isPushAck,
	TEST_TAG,
	type Delivery,
	type PushAck,
	type SubscriptionState
} from '#lib/push/payload.ts';
import { dayLabel, formatTime } from '#lib/time.ts';

/** Whether this browser can have notifications at all, and if not, why. */
export type PushSupport = 'ready' | 'insecure' | 'needs-install' | 'old-ios' | 'unsupported';

/**
 * - `ready`: service workers, push and notifications are all there.
 * - `insecure`: the page is on plain http, where browsers offer none of them.
 * - `needs-install`: an iPhone or iPad in a browser tab. Push exists there only for a page opened
 *   from the Home Screen.
 * - `old-ios`: opened from the Home Screen, still no push: iOS older than 16.4.
 * - `unsupported`: any other browser without them.
 */
export function pushSupport(browser: {
	secure: boolean;
	serviceWorker: boolean;
	pushManager: boolean;
	notification: boolean;
	platform: Platform;
	installed: boolean;
}): PushSupport {
	if (browser.serviceWorker && browser.pushManager && browser.notification) return 'ready';
	if (!browser.secure) return 'insecure';
	if (browser.platform === 'ios') return browser.installed ? 'old-ios' : 'needs-install';
	return 'unsupported';
}

/** What the notifications screen shows. */
export type PushScreen = 'not-configured' | Exclude<PushSupport, 'ready'> | 'denied' | 'off' | 'on';

export function screenFor(device: {
	/** The server has its keys. */
	configured: boolean;
	support: PushSupport;
	permission: NotificationPermission;
	subscribed: boolean;
}): PushScreen {
	if (!device.configured) return 'not-configured';
	if (device.support !== 'ready') return device.support;
	if (device.permission === 'denied') return 'denied';
	return device.subscribed ? 'on' : 'off';
}

/** A browser's push subscription, as far as it is used here. */
export type SubscriptionLike = {
	endpoint: string;
	toJSON(): unknown;
	unsubscribe(): Promise<boolean>;
};

export type PushManagerLike = {
	getSubscription(): Promise<SubscriptionLike | null>;
	subscribe(options: {
		userVisibleOnly: true;
		applicationServerKey: Uint8Array<ArrayBuffer>;
	}): Promise<SubscriptionLike>;
};

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The browser features push needs. `thisBrowser()` is the real one. */
export type PushBrowser = {
	support(): PushSupport;
	/** Only when `support()` is `ready`. */
	permission(): NotificationPermission;
	/** Shows the browser's permission prompt. Must be called from a tap. */
	requestPermission(): Promise<NotificationPermission>;
	/** The service worker's push manager; rejects with the reason if the worker is not there. */
	pushManager(): Promise<PushManagerLike>;
	fetch(input: string, init: RequestInit): Promise<Response>;
	online(): boolean;
	/** Null when the browser refuses storage (private windows do). */
	storage(): Store | null;
	/** Calls `listener` for each push the service worker reports. Returns the way to stop. */
	onAck(listener: (ack: PushAck) => void): () => void;
};

/** How long to wait for the service worker before saying it did not start. */
const WORKER_TIMEOUT_MS = 5000;
/** How long to wait for this app's server (which may itself wait 10 seconds on a push service). */
const REQUEST_TIMEOUT_MS = 20_000;

let own: PushBrowser | undefined;

/**
 * This browser. One object for the whole app, however often it is asked for: the app opening
 * and the notifications screen must share it, because what is done to notifications is kept in
 * step per browser object (see `inTurn`).
 */
export function thisBrowser(): PushBrowser {
	own ??= realBrowser();
	return own;
}

function realBrowser(): PushBrowser {
	return {
		support: () =>
			pushSupport({
				secure: window.isSecureContext,
				serviceWorker: 'serviceWorker' in navigator,
				pushManager: 'PushManager' in window,
				notification: 'Notification' in window,
				platform: platformOf(navigator.userAgent, navigator.maxTouchPoints),
				installed: isInstalled()
			}),
		permission: () => Notification.permission,
		requestPermission: () => Notification.requestPermission(),
		pushManager: async () => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("this page's background worker didn't start")),
					WORKER_TIMEOUT_MS
				);
			});
			try {
				return (await Promise.race([navigator.serviceWorker.ready, late])).pushManager;
			} finally {
				clearTimeout(timer);
			}
		},
		// A request that hangs must not hold up everything queued behind it.
		fetch: (input, init) =>
			fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
		online: () => navigator.onLine,
		storage: () => {
			try {
				return window.localStorage;
			} catch {
				return null;
			}
		},
		onAck: (listener) => {
			const onMessage = (event: MessageEvent) => {
				if (isPushAck(event.data)) listener(event.data);
			};
			navigator.serviceWorker.addEventListener('message', onMessage);
			return () => navigator.serviceWorker.removeEventListener('message', onMessage);
		}
	};
}

// --- What this browser remembers -----------------------------------------------------------

const MARKER_KEY = 'catchup-push';

/**
 * Kept in the browser's storage while notifications are on here: who turned them on, the server
 * key they subscribed with, and the switches as last seen. It lets the app repair a subscription
 * the browser lost (iPhones drop them without a word) for that same person, with their switches
 * as they left them. Nothing in it is secret.
 */
type Marker = { user: string; key: string; newSlots: boolean; activity: boolean };

function readMarker(browser: PushBrowser): Marker | null {
	try {
		const parsed: unknown = JSON.parse(browser.storage()?.getItem(MARKER_KEY) ?? 'null');
		if (typeof parsed !== 'object' || parsed === null) return null;
		const { user, key, newSlots, activity } = parsed as Record<string, unknown>;
		if (typeof user !== 'string' || typeof key !== 'string') return null;
		return { user, key, newSlots: newSlots !== false, activity: activity !== false };
	} catch {
		return null;
	}
}

function writeMarker(browser: PushBrowser, marker: Marker | null): void {
	try {
		if (marker) browser.storage()?.setItem(MARKER_KEY, JSON.stringify(marker));
		else browser.storage()?.removeItem(MARKER_KEY);
	} catch {
		// Storage is full or refused: the app works without the marker, it just cannot repair.
	}
}

const TURNED_OFF_KEY = 'catchup-push-off';

/**
 * The id of the person who chose "Turn off on this device" here, or null. Kept so that the line
 * on a slot's page ("Want to hear about this straight away?") leaves them alone afterwards:
 * they said no, deliberately. It is theirs only (the next person on this browser is still
 * offered notifications) and it goes when they turn notifications on again. The notifications
 * screen itself takes no notice of it.
 */
function turnedOffBy(browser: PushBrowser): string | null {
	try {
		return browser.storage()?.getItem(TURNED_OFF_KEY) ?? null;
	} catch {
		return null;
	}
}

function rememberTurnedOff(browser: PushBrowser, userId: string | null): void {
	try {
		if (userId) browser.storage()?.setItem(TURNED_OFF_KEY, userId);
		else browser.storage()?.removeItem(TURNED_OFF_KEY);
	} catch {
		// No storage: the line on a slot's page simply comes back.
	}
}

// --- Talking to the server -----------------------------------------------------------------

/** A request that did not do what was asked. `message` is for the person, without a full stop. */
export type Failure = { ok: false; code: string; message: string };
export type Answer<T> = { ok: true; value: T } | Failure;

function failure(code: string, message: string): Failure {
	return { ok: false, code, message };
}

function causeOf(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * Posts JSON to one of the `/api/push/*` endpoints. A signed-out request is redirected to the
 * welcome page, which `fetch` follows to a page of HTML with status 200: that is told apart here
 * and reported as `signed_out`, as is anything else that is not this API's JSON.
 */
async function call<T>(browser: PushBrowser, endpoint: string, body: unknown): Promise<Answer<T>> {
	let response: Response;
	try {
		response = await browser.fetch(`/api/push/${endpoint}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
	} catch {
		return browser.online()
			? failure('no_answer', "Catchup didn't answer")
			: failure('offline', "You're offline");
	}
	if (response.redirected && new URL(response.url).pathname === '/welcome') {
		return failure('signed_out', "You're signed out on this device");
	}
	let data: unknown = null;
	if (response.headers.get('content-type')?.startsWith('application/json')) {
		data = await response.json().catch(() => null);
	}
	if (typeof data !== 'object' || data === null) {
		return failure('no_answer', `Catchup answered with something unexpected (${response.status})`);
	}
	if (!response.ok) {
		const { code, message } = data as Record<string, unknown>;
		return failure(
			typeof code === 'string' ? code : 'failed',
			typeof message === 'string' ? message : `Catchup answered ${response.status}`
		);
	}
	return { ok: true, value: data as T };
}

/** The bytes of a base64url string: what `pushManager.subscribe` wants the server key as. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
	const base64 = key.replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Notifications are on here: the browser's endpoint and the server's record of it. */
export type DeviceOn = { endpoint: string; state: SubscriptionState };

/**
 * Sends the browser's subscription to the server and, when the server took it, remembers who it
 * is for. `resend` marks a send nobody tapped for; `key` is the server key it was made with.
 */
async function register(
	browser: PushBrowser,
	subscription: SubscriptionLike,
	key: string,
	how: { resend: boolean; userId?: string }
): Promise<Answer<DeviceOn>> {
	const marker = readMarker(browser);
	// The switches a new row starts with, if this browser knows them for this very person.
	const mine = marker && (how.resend || marker.user === how.userId) ? marker : null;
	const sent = await call<SubscriptionState>(browser, 'subscribe', {
		...(subscription.toJSON() as object),
		...(mine ? { notifyNewSlots: mine.newSlots, notifyActivity: mine.activity } : {}),
		...(how.resend ? { resend: true, turnedOnBy: marker?.user ?? null } : {})
	});
	if (!sent.ok) return sent;
	writeMarker(browser, {
		user: sent.value.userId,
		key,
		newSlots: sent.value.notifyNewSlots,
		activity: sent.value.notifyActivity
	});
	return { ok: true, value: { endpoint: subscription.endpoint, state: sent.value } };
}

// --- One thing at a time -------------------------------------------------------------------

const queues = new WeakMap<PushBrowser, Promise<unknown>>();

/**
 * Runs `work` once everything started earlier on this browser has finished. A refresh, a
 * turn-on, a turn-off and a switch each read and write the same three things (the browser's
 * subscription, the marker, the server's row); run side by side, a slow answer to an old
 * question could undo what the person did since: a late "this subscription is not yours" would
 * drop the one they just made. In turn, an answer always belongs to the state it was asked about.
 */
function inTurn<T>(browser: PushBrowser, work: () => Promise<T>): Promise<T> {
	const run = (queues.get(browser) ?? Promise.resolve()).then(work, work);
	queues.set(
		browser,
		run.catch(() => undefined)
	);
	return run;
}

// --- Turning on and off --------------------------------------------------------------------

export type TurnedOn =
	| { ok: true; value: DeviceOn }
	/** The person said no, for good: the browser will not ask again. */
	| { ok: false; code: 'denied'; message: '' }
	| Failure;

/**
 * Turns notifications on for `userId` on this device. Call it straight from the tap, and before
 * anything else is awaited: asking for permission is the first thing it does, and an iPhone only
 * shows the question while it still counts as part of the tap.
 *
 * A subscription the browser already holds is replaced by a new one: whoever it was made for,
 * and with whatever server key, the new one is this person's and matches the server's key now.
 * If the server then will not take it, the browser's copy is dropped again, so the screen never
 * says "on" for a device the server does not send to.
 */
export async function turnOn(
	browser: PushBrowser,
	publicKey: string,
	userId: string
): Promise<TurnedOn> {
	let permission: NotificationPermission;
	try {
		permission = await browser.requestPermission();
	} catch (error) {
		return failure('browser', `This browser didn't ask for permission (${causeOf(error)})`);
	}
	if (permission === 'denied') return { ok: false, code: 'denied', message: '' };
	if (permission !== 'granted') {
		return failure('dismissed', "You didn't allow them, so notifications are still off");
	}

	// The question had to be put at once. The rest waits its turn: a refresh still under way
	// finishes first, so its answer cannot land on the subscription made here.
	return inTurn(browser, async () => {
		let subscription: SubscriptionLike;
		try {
			const manager = await browser.pushManager();
			await (await manager.getSubscription())?.unsubscribe();
			subscription = await manager.subscribe({
				userVisibleOnly: true,
				applicationServerKey: keyBytes(publicKey)
			});
		} catch (error) {
			return failure('browser', `This browser couldn't subscribe (${causeOf(error)})`);
		}

		const registered = await register(browser, subscription, publicKey, {
			resend: false,
			userId
		});
		if (!registered.ok) await subscription.unsubscribe().catch(() => false);
		// On again: whoever turned them off here before is no longer to be left alone.
		else rememberTurnedOff(browser, null);
		return registered;
	});
}

/**
 * Turns notifications off on this device. The browser's subscription goes first: that is what
 * stops them, also with no connection, and what keeps the app from sending it to the server
 * again. Telling the server comes second and may fail quietly (it finds out by itself the next
 * time the push service answers "gone").
 *
 * `chosenBy` is the id of the person who tapped "Turn off on this device". Their choice is
 * remembered on the device, so that slot pages stop offering them notifications (`couldTurnOn`).
 * Leave it out when the subscription is dropped for another reason (the push service called it
 * expired): nobody said no then.
 */
export function turnOff(browser: PushBrowser, chosenBy?: string): Promise<Answer<null>> {
	return inTurn(browser, async () => {
		try {
			const subscription = await (await browser.pushManager()).getSubscription();
			writeMarker(browser, null);
			if (subscription) await subscription.unsubscribe();
			// Off in the browser is off: remembered now, whatever becomes of telling the server.
			if (chosenBy) rememberTurnedOff(browser, chosenBy);
			if (subscription) await call(browser, 'unsubscribe', { endpoint: subscription.endpoint });
			return { ok: true, value: null };
		} catch (error) {
			return failure('browser', `This browser couldn't turn them off (${causeOf(error)})`);
		}
	});
}

/** Sets one switch. The marker follows, so a repaired subscription keeps the choice. */
export function setSwitch(
	browser: PushBrowser,
	endpoint: string,
	name: 'notifyNewSlots' | 'notifyActivity',
	value: boolean
): Promise<Answer<SubscriptionState>> {
	return inTurn(browser, async () => {
		const changed = await call<SubscriptionState>(browser, 'preferences', {
			endpoint,
			[name]: value
		});
		const marker = readMarker(browser);
		if (changed.ok && marker) {
			writeMarker(browser, {
				...marker,
				newSlots: changed.value.notifyNewSlots,
				activity: changed.value.notifyActivity
			});
		}
		return changed;
	});
}

// --- Keeping the server's copy fresh -------------------------------------------------------

export type Refreshed =
	| { kind: 'on'; value: DeviceOn }
	| { kind: 'off' }
	/** Could not tell (no connection, the worker did not start, the server refused it). */
	| { kind: 'unknown'; code: string; message: string };

/** These answers to a re-send mean the browser's subscription is not this person's to keep. */
const NOT_OURS = ['taken', 'not_subscribed', 'signed_out'];

async function refresh(browser: PushBrowser, publicKey?: string): Promise<Refreshed> {
	if (browser.support() !== 'ready' || browser.permission() !== 'granted') return { kind: 'off' };
	const marker = readMarker(browser);
	let subscription: SubscriptionLike | null;
	// The server key the subscription was made with: this server's, or what the browser recalls.
	const key = publicKey ?? marker?.key ?? '';
	try {
		const manager = await browser.pushManager();
		subscription = await manager.getSubscription();
		if (!subscription) {
			if (!marker || !key) return { kind: 'off' };
			// It was on, and the browser has lost the subscription: make a new one, without a word.
			try {
				subscription = await manager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: keyBytes(key)
				});
			} catch {
				// Not without a tap, on this browser: the screen offers "Turn on" again.
				return { kind: 'off' };
			}
		}
	} catch (error) {
		return { kind: 'unknown', code: 'browser', message: causeOf(error) };
	}

	const registered = await register(browser, subscription, key, { resend: true });
	if (registered.ok) return { kind: 'on', value: registered.value };
	if (NOT_OURS.includes(registered.code)) {
		await subscription.unsubscribe().catch(() => false);
		writeMarker(browser, null);
		return { kind: 'off' };
	}
	return { kind: 'unknown', code: registered.code, message: registered.message };
}

const refreshing = new WeakMap<PushBrowser, Promise<Refreshed>>();

/**
 * Finds out whether notifications are on here and makes the server's copy match the browser's.
 * The app runs it every time it opens, and the notifications screen when it is shown. It never
 * prompts and never rejects.
 *
 * - The browser holds a subscription → it is sent to the server again (iPhones change and drop
 *   subscriptions silently, and the server deletes one a push service once called gone).
 * - It holds none, but remembers that notifications were on → a new one is made and sent.
 * - The server answers that the subscription is another person's, that nobody remembered here
 *   turned them on for the person now signed in, or that nobody is signed in → the browser's
 *   subscription is dropped and forgotten: off.
 *
 * `publicKey` is the server's key when the caller has it (the notifications screen does; the app
 * opening does not, and goes by what the browser remembers).
 *
 * Calls for the same browser object share one run while one is waiting or under way: the app
 * opening straight onto the notifications screen asks twice and posts once. That, and the order
 * `inTurn` keeps, depend on both callers using `thisBrowser()`, which is one object.
 */
export function refreshSubscription(browser: PushBrowser, publicKey?: string): Promise<Refreshed> {
	let running = refreshing.get(browser);
	if (!running) {
		running = inTurn(browser, () => refresh(browser, publicKey))
			.catch((error: unknown): Refreshed => {
				return { kind: 'unknown', code: 'browser', message: causeOf(error) };
			})
			.finally(() => refreshing.delete(browser));
		refreshing.set(browser, running);
	}
	return running;
}

/** After this long in the background, coming back counts as opening the app again. */
const REOPENED_AFTER_MS = 60 * 60 * 1000;

/**
 * Starts the app-open re-send: once now, and again whenever the app comes back to the front
 * after an hour or more (an installed app is seldom really closed). Returns at once.
 */
export function startPushSync(browser: PushBrowser = thisBrowser()): void {
	let last = Date.now();
	void refreshSubscription(browser);
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState !== 'visible' || Date.now() - last < REOPENED_AFTER_MS) return;
		last = Date.now();
		void refreshSubscription(browser);
	});
}

/**
 * Whether to show "Want to hear about this straight away?" to `userId`: this device could have
 * notifications and has none, and the person has not said no, neither to the browser's question
 * nor by turning them off here themselves. An iPhone in a browser tab counts: the link leads to
 * how to install. Never prompts, never rejects.
 */
export async function couldTurnOn(browser: PushBrowser, userId: string): Promise<boolean> {
	try {
		const support = browser.support();
		if (support === 'needs-install') return true;
		if (support !== 'ready' || browser.permission() === 'denied') return false;
		if (turnedOffBy(browser) === userId) return false;
		return (await (await browser.pushManager()).getSubscription()) === null;
	} catch {
		return false;
	}
}

// --- The test button -----------------------------------------------------------------------

/** What `/api/push/test` answers: how the push service took the message. */
export type TestAnswer = Delivery & { lastSuccessAt?: number };

/** What became of an accepted test on this device. */
export type Arrival =
	| { kind: 'waiting' }
	| { kind: 'shown' }
	| { kind: 'not-shown'; reason: string }
	/** Nothing after `TEST_WAIT_MS`. */
	| { kind: 'late' };

/** How long the screen waits for an accepted test to arrive before saying it has not. */
export const TEST_WAIT_MS = 15_000;

export type TestReport = { text: string; failed: boolean };

/**
 * The test's outcome in words. Whenever a push service was asked, its host and its answer are in
 * the text: this line is what the owner reads to find out where a notification got stuck.
 */
export function testReport(
	answer: Answer<TestAnswer>,
	arrival: Arrival = { kind: 'waiting' }
): TestReport {
	if (!answer.ok) return { text: `The test wasn't sent: ${answer.message}.`, failed: true };
	const sent = answer.value;
	const service = `The push service (${sent.host})`;

	if (sent.ok) {
		const accepted = `${service} accepted it: ${sent.status}`;
		switch (arrival.kind) {
			case 'waiting':
				return { text: `${accepted}. Waiting for it to arrive on this device…`, failed: false };
			case 'shown':
				return { text: `${accepted}. It arrived and was shown on this device.`, failed: false };
			case 'not-shown':
				return {
					text: `${accepted}. It arrived, but this device refused to show it: ${arrival.reason}.`,
					failed: true
				};
			case 'late':
				return {
					text:
						`${accepted}, but nothing has arrived on this device after ` +
						`${TEST_WAIT_MS / 1000} seconds. Check that notifications are allowed for Catchup ` +
						"in this device's settings, and that Do Not Disturb and battery saver are off.",
					failed: true
				};
		}
	}

	if (sent.status === null) {
		return {
			text: `Catchup's server couldn't reach the push service (${sent.host}): ${sent.reason}.`,
			failed: true
		};
	}
	const refused = `${service} refused it: ${sent.status}${sent.reason ? ` ${sent.reason}` : ''}.`;
	if (sent.removed) {
		return {
			text: `${refused} This device's subscription had expired, so it was removed. Turn notifications on again.`,
			failed: true
		};
	}
	if (sent.status === 401 || sent.status === 403) {
		return {
			text: `${refused} If the server's keys were changed, turn notifications off and on again.`,
			failed: true
		};
	}
	return { text: refused, failed: true };
}

/**
 * Sends a test notification to this device and follows it all the way: `report` is called with
 * what the push service answered, and again when the service worker says the notification was
 * shown (or refused), or when nothing has arrived after `TEST_WAIT_MS`. Resolves with the
 * server's answer once the last report is made.
 */
export async function runTest(
	browser: PushBrowser,
	endpoint: string,
	report: (report: TestReport) => void
): Promise<Answer<TestAnswer>> {
	// Listening starts before the request: the notification can beat the server's answer back.
	let arrived: (arrival: Arrival) => void = () => {};
	const arrival = new Promise<Arrival>((resolve) => (arrived = resolve));
	const stop = browser.onAck((ack) => {
		if (ack.tag !== TEST_TAG) return;
		arrived(ack.shown ? { kind: 'shown' } : { kind: 'not-shown', reason: ack.reason });
	});
	try {
		const answer = await call<TestAnswer>(browser, 'test', { endpoint });
		report(testReport(answer));
		if (answer.ok && answer.value.ok) {
			const timer = setTimeout(() => arrived({ kind: 'late' }), TEST_WAIT_MS);
			report(testReport(answer, await arrival));
			clearTimeout(timer);
		}
		return answer;
	} finally {
		stop();
	}
}

/** The line that makes a subscription nothing reaches any more visible. */
export function lastDeliveredText(lastSuccessAt: number | null, tz: string, now: number): string {
	if (lastSuccessAt === null) return 'Nothing delivered to this device yet.';
	const day = dayLabel(lastSuccessAt, tz, now);
	const when = `${formatTime(lastSuccessAt, tz)} ${day === 'today' ? day : `on ${day}`}`;
	return `Last delivered to this device: ${when}.`;
}
