// What the three `/api/push/*` endpoints share. They are a JSON API on an app that otherwise posts
// forms, so they bring their own checks instead of leaning on the ones forms get:
//
// - **Signed in.** The route guard already turns a signed-out request away (a 303 to `/welcome`,
//   which a `fetch` follows to a page of HTML: the client checks for that). The endpoint checks
//   again, so it stays closed should the guard's list of public routes ever change.
// - **Same origin.** SvelteKit's own cross-site check covers posts with a form content type or
//   none; it lets `application/json` through, because a browser asks permission (a preflight)
//   before sending that across sites, and this server never grants it. Here the `Origin` header
//   must also be this site's, whatever the content type, in development too. The session cookie
//   is SameSite=Lax besides, so a post from another site would not carry it.
// - **JSON only**, at most 4 KB, and an object: nothing else is read.

import { json, type RequestEvent } from '@sveltejs/kit';
import type { Caller } from '#lib/server/push/index.ts';

export const MAX_BODY_BYTES = 4096;

/** A refusal: `{ code, message }` with `message` written for the person, shown as it is. */
export function refuse(status: number, code: string, message: string): Response {
	return json({ code, message }, { status });
}

export function notConfigured(): Response {
	return refuse(503, 'not_configured', "Notifications aren't set up on this server yet");
}

type JsonRequest =
	{ ok: true; caller: Caller; body: Record<string, unknown> } | { ok: false; response: Response };

/** The signed-in caller and the request's JSON object, or the response that refuses it. */
export async function readJsonBody({
	request,
	url,
	locals
}: Pick<RequestEvent, 'request' | 'url' | 'locals'>): Promise<JsonRequest> {
	const no = (status: number, code: string, message: string): JsonRequest => ({
		ok: false,
		response: refuse(status, code, message)
	});

	if (!locals.user || !locals.sessionId) {
		return no(401, 'signed_out', "You're signed out on this device");
	}
	if (request.headers.get('origin') !== url.origin) {
		return no(403, 'cross_site', 'Requests from other sites are refused');
	}
	const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	if (contentType !== 'application/json') {
		return no(415, 'not_json', 'This address takes JSON only');
	}
	const tooLarge = () => no(413, 'too_large', 'That is more than this address takes');
	if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return tooLarge();
	const text = await request.text();
	if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return tooLarge();

	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return no(400, 'bad_json', 'That is not JSON');
	}
	if (typeof body !== 'object' || body === null || Array.isArray(body)) {
		return no(400, 'bad_json', 'That is not a JSON object');
	}
	return {
		ok: true,
		caller: { userId: locals.user.id, sessionId: locals.sessionId },
		body: body as Record<string, unknown>
	};
}

/** The switches a request names. Anything that is not `true` or `false` is as if not sent. */
export function switchesIn(body: Record<string, unknown>): {
	notifyNewSlots?: boolean;
	notifyActivity?: boolean;
} {
	return {
		...(typeof body.notifyNewSlots === 'boolean' ? { notifyNewSlots: body.notifyNewSlots } : {}),
		...(typeof body.notifyActivity === 'boolean' ? { notifyActivity: body.notifyActivity } : {})
	};
}
