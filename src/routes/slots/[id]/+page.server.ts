import { redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import {
	notifySlotCancelled,
	notifySlotClaimed,
	notifySlotReleased,
	pushSetup
} from '#lib/server/notify.ts';
import { cancelSlot, claimSlot, getSlotForViewer, releaseSlot } from '#lib/server/slots/index.ts';
import { connectByShare, resolveShare } from '#lib/server/slots/share.ts';
import { describeWhen, noticeFor, onAnotherClock, shareText, wantsNudge } from './slot-page.ts';
import type { Actions, PageServerLoad } from './$types';

// This folder is public to the route guard: the load and every action check `locals.user`.
//
// Every action answers with a redirect back to this page, whatever the rules said. The page then
// shows the slot as it now is for this viewer, which is the right answer to each refusal too: a
// second tap, a slot that ended meanwhile, one that was never theirs to see. Four outcomes add a
// flag to the address so the page can say what just happened; see `noticeFor`.
//
// A link shared into a chat is this page's address with `?via=<the sharer's invite token>`. What
// that adds is decided by `resolveShare`; without a `via` that is somebody's current token, the
// load does exactly what it did before there were shared links.

/**
 * `slot` is the slot as the viewer may see it, or `null` when they may not (ended, cancelled,
 * someone else's friend's, or never there: the page shows one neutral screen for all of these).
 * It is passed on exactly as the slot rules built it, so contact details are present only on the
 * views the rules put them on.
 *
 * `share` is in the data only on the viewer's own slot while nobody holds it: the link to send
 * (it carries the viewer's own invite token, so it goes to nobody else), the sentence to send
 * with it, and `primary` straight after posting (`?posted=1`).
 *
 * `sharedBy` is in the data only for a signed-in viewer who opened a shared link of a person they
 * are not connected with: that person's name. It comes with no slot at all: the page offers to
 * connect and shows nothing else.
 *
 * `pushReady` is in the data (and `true`) only for the slot's owner and its claimer, on a server
 * that can send notifications: the page then offers them the way to turn notifications on (see
 * `wantsNudge`).
 *
 * None of the three keys is sent otherwise, so what everybody else gets is exactly `slot`, `when`
 * and `notice`, as before there were shared links or notifications.
 */
export const load: PageServerLoad = ({ locals, params, url }) => {
	const me = locals.user;
	const db = getDb();

	// A look only. Chat apps fetch a shared link, signed out, to draw its preview: this connects
	// nobody and counts against nobody. They are sent on like any signed-out visitor.
	const shared = resolveShare(db, params.id, url.searchParams.get('via'), me?.id ?? null);
	if (shared.kind === 'join') redirect(303, shared.path);
	if (!me) redirect(303, '/welcome');
	if (shared.kind === 'connect') {
		return { slot: null, when: null, notice: null, sharedBy: shared.sharerName };
	}

	const now = Date.now();
	const slot = getSlotForViewer(db, params.id, me.id, now);
	const when = slot ? describeWhen(slot.startsAt, slot.endsAt, locals.tz, now) : null;
	const plain = { slot, when, notice: noticeFor(url.searchParams, slot?.view ?? null) };
	if (!slot || !when) return plain;
	const page = wantsNudge(slot.view, pushSetup() !== null) ? { ...plain, pushReady: true } : plain;
	if (slot.view !== 'mine-open' && slot.view !== 'mine-released') return page;

	const myTime = onAnotherClock(
		slot.startsAt,
		slot.endsAt,
		locals.tz,
		listFriends(db, me.id).map((friend) => friend.tz)
	);
	return {
		...page,
		share: {
			url: `${url.origin}/slots/${encodeURIComponent(slot.id)}?via=${encodeURIComponent(me.inviteToken)}`,
			text: shareText(when, myTime),
			primary: url.searchParams.has('posted')
		}
	};
};

export const actions: Actions = {
	/** A friend takes the slot. Holding it already (a second tap) is the same as winning it. */
	claim: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const claimed = claimSlot(getDb(), params.id, me.id, Date.now());
		if (claimed.ok) notifySlotClaimed(params.id);
		else if (claimed.error.code === 'already_claimed') redirect(303, `${url.pathname}?lost=1`);
		redirect(303, url.pathname);
	},

	/** The claimer gives the slot back. A second tap finds nothing to give back and changes nothing. */
	release: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const released = releaseSlot(getDb(), params.id, me.id, Date.now());
		if (!released.ok) redirect(303, url.pathname);
		notifySlotReleased(params.id, me.id);
		redirect(303, `${url.pathname}?released=1`);
	},

	/**
	 * The owner takes the slot back. Cancelling twice is still "cancelled".
	 *
	 * The form says which slot its warning was written for (`expected`: `open` or `claimed`). An
	 * owner whose page still showed the slot as open was told "Your friends will stop seeing it".
	 * If a friend has claimed it since, that is no longer what cancelling does (it calls off
	 * someone's call), so nothing is cancelled: the owner goes back to the page, which now shows
	 * who will call, and can cancel from there with the right warning in front of them.
	 */
	cancel: async ({ locals, params, url, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const expected = (await request.formData()).get('expected');
		const db = getDb();
		const now = Date.now();
		// One transaction, so no claim can land between the look and the cancel.
		const cancelled = db.transaction(
			() => {
				if (
					expected === 'open' &&
					getSlotForViewer(db, params.id, me.id, now)?.view === 'mine-claimed'
				) {
					return null;
				}
				return cancelSlot(db, params.id, me.id, now);
			},
			{ behavior: 'immediate' }
		);
		if (!cancelled) redirect(303, `${url.pathname}?claimed=1`);
		if (cancelled.ok) notifySlotCancelled(params.id, cancelled.value.previousClaimerId);
		else if (cancelled.error.code !== 'already_cancelled') redirect(303, url.pathname);
		redirect(303, `${url.pathname}?cancelled=1`);
	},

	/**
	 * A signed-in person who opened a shared link becomes friends with whoever shared it: the
	 * form's `via` must be that person's current invite token. Then back to this page without
	 * the `via`, which now shows the slot if it is that friend's and still there, and "That one's
	 * gone" otherwise (also when the token was replaced meanwhile and nobody was connected).
	 */
	connect: async ({ locals, url, request }) => {
		const field = (await request.formData()).get('via');
		const via = typeof field === 'string' ? field : '';

		const me = locals.user;
		// Signed out in the meantime: back to the shared link, which sends them on to join.
		if (!me) redirect(303, `${url.pathname}?via=${encodeURIComponent(via)}`);

		connectByShare(getDb(), via, me.id, Date.now());
		redirect(303, url.pathname);
	}
};
