import { fail, redirect } from '@sveltejs/kit';
import { listMessages, postMessage } from '#lib/server/chat/index.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listFriends } from '#lib/server/friends/index.ts';
import {
	notifyChatMessage,
	notifySlotCancelled,
	notifySlotClaimed,
	notifySlotJoined,
	notifySlotLeft,
	notifySlotOpened,
	notifySlotReleased,
	pushSetup
} from '#lib/server/notify.ts';
import {
	cancelSlot,
	claimSlot,
	closeToMutuals,
	getSlotForViewer,
	joinSlot,
	leaveSlot,
	openToMutuals,
	releaseSlot,
	type SlotDetail
} from '#lib/server/slots/index.ts';
import { audienceOf } from '#lib/server/slots/audience.ts';
import { connectByShare, resolveShare } from '#lib/server/slots/share.ts';
import { audienceLine } from '#lib/audience-text.ts';
import {
	describeWhen,
	keptText,
	noticeFor,
	onAnotherClock,
	sameName,
	shareText,
	wantsNudge
} from './slot-page.ts';
import type { Actions, PageServerLoad } from './$types';

// This folder is public to the route guard: the load and every action check `locals.user`.
//
// Every action answers with a redirect back to this page, whatever the rules said. The page then
// shows the slot as it now is for this viewer, which is the right answer to each refusal too: a
// second tap, a slot that ended meanwhile, one that was never theirs to see. Some outcomes add a
// flag to the address so the page can say what just happened; see `noticeFor`.
//
// An action that changed something calls its `notify*` hook and does not wait for it: the hook
// returns at once and decides who is told after this request is answered. `close` has none.
//
// The one action that can answer with something else is `say`: a message the chat rules refuse
// comes back with its text and the reason, for the person to mend and send again.
//
// A link shared into a chat is this page's address with `?via=<the sharer's invite token>`. What
// that adds is decided by `resolveShare`; without a `via` that is somebody's current token, the
// load does exactly what it did before there were shared links.

/**
 * `slot` is the slot as the viewer may see it, or `null` when they may not (ended, cancelled,
 * someone else's friend's, or never there: the page shows one neutral screen for all of these).
 * It is passed on exactly as the slot rules built it, so contact details, who claimed, whether
 * the call is opened to mutual friends and who joined are present only on the views the rules put
 * them on. The group screens read all they show from it: they add no key of their own.
 *
 * `share` is in the data only on the viewer's own slot while nobody holds it, and only on a slot
 * for all their friends (a link is for people who are not yet one of them): the link to send (it
 * carries the viewer's own invite token, so it goes to nobody else), the sentence to send with
 * it, and `primary` straight after posting (`?posted=1`).
 *
 * `audience` is in the data only on the viewer's own slot, and only when it is not for all their
 * friends: the one line that says whom it is for ("Only Ana, Bob", "Not Mira", `audienceLine`).
 *
 * `sharedBy` is in the data only for a signed-in viewer who opened a shared link of a person they
 * are not connected with: that person's name. It comes with no slot at all: the page offers to
 * connect and shows nothing else.
 *
 * `pushReady` is in the data (and `true`) only for the slot's owner and the people on its call
 * (its claimer, and friends who joined), on a server that can send notifications: the page then
 * offers them the way to turn notifications on (see `wantsNudge`).
 *
 * `chat` is in the data only for the people on a call (its owner, its claimer, friends who
 * joined) until the slot ends: the messages this viewer may read, oldest first, with a line where
 * someone joined, exactly as the chat rules give them (`listMessages`). The rules are not even
 * asked on any other view.
 *
 * None of these keys is sent otherwise, so what everybody else gets is exactly `slot`, `when` and
 * `notice`, as before there were shared links, notifications, a chat or audiences.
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
	const nudged = wantsNudge(slot.view, pushSetup() !== null)
		? { ...plain, pushReady: true }
		: plain;
	// Only the owner's own views ask; `audienceOf` answers nobody else either.
	const audience = isMine(slot) ? audienceOf(db, slot.id, me.id) : null;
	const line = audience ? audienceLine(audience.mode, audience.names) : '';
	const page = line ? { ...nudged, audience: line } : nudged;
	if (onTheCall(slot)) {
		const chat = listMessages(db, slot.id, me.id, now);
		// Who else can read it is not sent: the page names the people on the call already.
		return chat ? { ...page, chat: { items: chat.items } } : page;
	}
	if (slot.view !== 'mine-open' && slot.view !== 'mine-released') return page;
	if (audience?.mode !== 'all') return page;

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

/** The owner's own views: the only ones whose audience is told. */
function isMine(slot: SlotDetail): boolean {
	return slot.view === 'mine-open' || slot.view === 'mine-released' || slot.view === 'mine-claimed';
}

/** The three views of the people on a call, the only ones the chat rules are asked about. */
function onTheCall(slot: SlotDetail | null): boolean {
	return slot?.view === 'mine-claimed' || slot?.view === 'claimed-by-me' || slot?.view === 'joined';
}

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

	/**
	 * The claimer gives the slot back. A second tap finds nothing to give back and changes nothing.
	 *
	 * With nobody else on the call the slot is open again (`?released=1`). With joiners, the
	 * earliest of them has the claimer's place and the call goes on without this person
	 * (`?left=1`).
	 */
	release: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const released = releaseSlot(getDb(), params.id, me.id, Date.now());
		if (!released.ok) redirect(303, url.pathname);
		notifySlotReleased(params.id, me.id, released.value.promotedId);
		redirect(303, `${url.pathname}?${released.value.promotedId === null ? 'released' : 'left'}=1`);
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
		if (cancelled.ok) {
			notifySlotCancelled(params.id, cancelled.value.previousClaimerId, cancelled.value.joinerIds);
		} else if (cancelled.error.code !== 'already_cancelled') redirect(303, url.pathname);
		redirect(303, `${url.pathname}?cancelled=1`);
	},

	/**
	 * The owner or the claimer opens their call to the friends they both have. Opening one that is
	 * open already (a second tap, or the other of the two got there first) changes nothing.
	 *
	 * The owner's form says whom its warning named (`expected`, the claimer's name as the page
	 * showed it): "Friends you and Bob both have will see this". If someone else holds the slot by
	 * the time the owner confirms, that is no longer who it would be shown to, so nothing is
	 * opened: the owner goes back to the page, which now names the new person, and can open it
	 * from there with the right warning in front of them (`?changed=1`). A name is all the page
	 * has of the claimer, so two friends with the same name pass for each other here. The
	 * claimer's own form needs no such check: the two people cannot change without them.
	 */
	open: async ({ locals, params, url, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const expected = (await request.formData()).get('expected');
		const db = getDb();
		const now = Date.now();
		// One `immediate` transaction, so the claimer cannot change between the look and the
		// opening. `openToMutuals` then runs as a savepoint under this transaction's write lock.
		const opened = db.transaction(
			() => {
				const seen = getSlotForViewer(db, params.id, me.id, now);
				if (seen?.view === 'mine-claimed' && !sameName(expected, seen.claimerName)) return null;
				return openToMutuals(db, params.id, me.id, now);
			},
			{ behavior: 'immediate' }
		);
		if (!opened) redirect(303, `${url.pathname}?changed=1`);
		// The rules keep no record of who opened it: only this action knows.
		if (opened.ok && opened.value.firstTime) notifySlotOpened(params.id, me.id);
		redirect(303, url.pathname);
	},

	/**
	 * The owner or the claimer closes the call to their mutual friends again, which only works
	 * while nobody has joined: with a joiner it stays open, and the page says why (`?kept=1`).
	 */
	close: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const closed = closeToMutuals(getDb(), params.id, me.id, Date.now());
		// Nobody is told: nobody had joined, and nothing is kept of the call having been open.
		if (!closed.ok && closed.error.code === 'has_joiners') redirect(303, `${url.pathname}?kept=1`);
		redirect(303, url.pathname);
	},

	/**
	 * A mutual friend joins an opened call. Being on it already (a second tap, or having been
	 * moved into the claimer's place meanwhile) is the same as joining. The last seat gone a
	 * moment before is `?full=1`; every other refusal is the page as it now is for this person.
	 */
	join: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const joined = joinSlot(getDb(), params.id, me.id, Date.now());
		// Not on `already_joined`: the people on the call were told the first time.
		if (joined.ok) notifySlotJoined(params.id, me.id);
		if (!joined.ok && joined.error.code === 'full') redirect(303, `${url.pathname}?full=1`);
		redirect(303, url.pathname);
	},

	/**
	 * A joiner leaves a call that goes on without them. A second leave, or one from someone who
	 * holds no joiner's seat, changes nothing and is answered with the page.
	 */
	leave: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const left = leaveSlot(getDb(), params.id, me.id, Date.now());
		if (!left.ok) redirect(303, url.pathname);
		notifySlotLeft(params.id, me.id);
		redirect(303, `${url.pathname}?left=1`);
	},

	/**
	 * Someone on the call writes in its chat. Field: `body`, the message.
	 *
	 * Anyone who does not have the chat (not on the call, or the slot is open, cancelled, over or
	 * never there) gets the redirect every other action gives, whatever they sent: the rules decide
	 * that before they look at the text. Someone who has it and whose message the rules refuse
	 * (empty, too long, too many at once, the chat is full) gets the page back with the reason and
	 * what they typed, cut to `KEPT_TEXT_MAX` characters if it was far longer.
	 */
	say: async ({ locals, params, url, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		// A missing field, or a file where the text should be, is an empty message, not a crash:
		// the rules want a string.
		const typed = (await request.formData()).get('body');
		const body = typeof typed === 'string' ? typed : '';
		// The time is taken here, after the last `await`: who reads a message is decided by
		// comparing its time with the moment each person came on the call.
		const now = Date.now();
		const db = getDb();
		// Off the call the chat rules are not even asked, as in the load: what a refused post
		// costs is then what a page view costs, so its timing tells nothing about the call.
		if (!onTheCall(getSlotForViewer(db, params.id, me.id, now))) redirect(303, url.pathname);
		const said = postMessage(db, params.id, me.id, body, now);
		if (said.ok) notifyChatMessage(params.id, me.id, said.value.id);
		else if (said.error.code !== 'not_on_call') {
			return fail(400, { say: { body: keptText(body), message: said.error.message } });
		}
		redirect(303, url.pathname);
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
