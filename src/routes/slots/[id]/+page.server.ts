import { redirect } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { notifySlotCancelled, notifySlotClaimed, notifySlotReleased } from '#lib/server/notify.ts';
import { cancelSlot, claimSlot, getSlotForViewer, releaseSlot } from '#lib/server/slots/index.ts';
import { describeWhen, noticeFor } from './slot-page.ts';
import type { Actions, PageServerLoad } from './$types';

// This folder is public to the route guard: the load and every action check `locals.user`.
//
// Every action answers with a redirect back to this page, whatever the rules said. The page then
// shows the slot as it now is for this viewer, which is the right answer to each refusal too: a
// second tap, a slot that ended meanwhile, one that was never theirs to see. Three outcomes add a
// flag to the address so the page can say what just happened; see `noticeFor`.

/**
 * `slot` is the slot as the viewer may see it, or `null` when they may not (ended, cancelled,
 * someone else's friend's, or never there: the page shows one neutral screen for all of these).
 * It is passed on exactly as the slot rules built it, so contact details are present only on the
 * views the rules put them on.
 */
export const load: PageServerLoad = ({ locals, params, url }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');

	const now = Date.now();
	const slot = getSlotForViewer(getDb(), params.id, me.id, now);
	return {
		slot,
		when: slot ? describeWhen(slot.startsAt, slot.endsAt, locals.tz, now) : null,
		notice: noticeFor(url.searchParams, slot?.view ?? null)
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

	/** The owner takes the slot back. Cancelling twice is still "cancelled". */
	cancel: ({ locals, params, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');

		const cancelled = cancelSlot(getDb(), params.id, me.id, Date.now());
		if (cancelled.ok) notifySlotCancelled(params.id, cancelled.value.previousClaimerId);
		else if (cancelled.error.code !== 'already_cancelled') redirect(303, url.pathname);
		redirect(303, `${url.pathname}?cancelled=1`);
	}
};
