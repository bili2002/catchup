// What travels inside a push message, and what the service worker says back to an open page.
// Shared by the server (which writes a payload), the service worker (which reads one and must
// show a notification whatever it finds) and the settings screen (which waits for the answer to
// its test). No browser, worker or Node globals in here: all three import it.

/** One notification, as JSON in the encrypted push message. */
export type PushPayload = {
	title: string;
	body: string;
	/** Notifications with the same tag replace each other on the device: one per slot. */
	tag: string;
	/** The page a tap opens: a path on this site, e.g. `/slots/<id>`. */
	url: string;
};

/** The tag of "Send a test notification". */
export const TEST_TAG = 'test';

/**
 * Shown when a push arrives whose payload cannot be read. Something is always shown: an iPhone
 * takes the subscription away from a page that receives pushes and shows nothing.
 */
export const FALLBACK_PAYLOAD: PushPayload = {
	title: 'Catchup',
	body: 'Something changed. Open Catchup to see.',
	tag: 'catchup',
	url: '/'
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A slash, then printable ASCII only: no space, no tab or line break, nothing above `~`. */
const PRINTABLE_PATH = /^\/[\x21-\x7e]*$/;

/**
 * `url` if it is plainly a path on this site, else `/`. Refused: anything not starting with one
 * slash (an absolute address, a scheme-relative `//host`), a backslash (which browsers read as a
 * slash), and any character that is not printable ASCII. That last rule matters: browsers drop
 * tabs and line breaks when they read an address, so `/<tab>/host` would become `//host`.
 */
export function sitePath(url: unknown): string {
	if (typeof url !== 'string' || !PRINTABLE_PATH.test(url)) return '/';
	if (url.startsWith('//') || url.includes('\\')) return '/';
	return url;
}

/**
 * The address a tap on a notification opens: `url` on `origin`, or the site's home page. Checked
 * twice over: `sitePath` first, and then the address it resolves to must still be on `origin`,
 * whatever a browser's reading of it turned out to be.
 */
export function siteUrl(url: unknown, origin: string): URL {
	const target = new URL(sitePath(url), origin);
	return target.origin === new URL(origin).origin ? target : new URL('/', origin);
}

/**
 * The payload in a push message's parsed JSON, or the fallback when it is not one: no title, or
 * not an object at all. A missing body is an empty one; a missing tag or a bad address take the
 * fallback's.
 */
export function readPayload(input: unknown): PushPayload {
	if (!isRecord(input) || typeof input.title !== 'string' || input.title === '') {
		return FALLBACK_PAYLOAD;
	}
	return {
		title: input.title,
		body: typeof input.body === 'string' ? input.body : '',
		tag: typeof input.tag === 'string' && input.tag !== '' ? input.tag : FALLBACK_PAYLOAD.tag,
		url: sitePath(input.url)
	};
}

/** The two switches. Per browser, not per person. */
export type PushPreferences = { notifyNewSlots: boolean; notifyActivity: boolean };

/**
 * What the server tells a browser about its own subscription. Never the endpoint or the keys.
 */
export type SubscriptionState = PushPreferences & {
	/** Whose it is: the browser keeps this, to tell later whether it is still that person's. */
	userId: string;
	/** When a push service last accepted a message for this browser, or null. */
	lastSuccessAt: number | null;
};

/**
 * How one send to a push service ended; also what the test button is answered with. `host` is
 * the push service's host name (never the rest of the address). `status` is what it answered, or
 * null when it did not answer at all; `reason` is its own explanation, or the network error.
 * `removed` says the subscription was deleted because the push service called it gone.
 */
export type Delivery =
	| { ok: true; host: string; status: number }
	| { ok: false; host: string; status: number | null; reason: string; removed: boolean };

/**
 * What the service worker posts to every open page after a push arrived: whether the device
 * showed the notification, and if not, the browser's reason.
 */
export type PushAck = { type: 'catchup-push'; tag: string; shown: boolean; reason: string };

/** The device showed the notification with this tag. */
export function pushShown(tag: string): PushAck {
	return { type: 'catchup-push', tag, shown: true, reason: '' };
}

/** The device refused to show it; `failure` is what `showNotification` threw. */
export function pushRefused(tag: string, failure: unknown): PushAck {
	const reason =
		failure instanceof Error && failure.message
			? failure.message
			: typeof failure === 'string' && failure !== ''
				? failure
				: 'the browser gave no reason';
	return { type: 'catchup-push', tag, shown: false, reason };
}

export function isPushAck(data: unknown): data is PushAck {
	return (
		isRecord(data) &&
		data.type === 'catchup-push' &&
		typeof data.tag === 'string' &&
		typeof data.shown === 'boolean' &&
		typeof data.reason === 'string'
	);
}
