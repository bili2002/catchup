import { fail, redirect } from '@sveltejs/kit';
import { clearSessionCookie, createDeviceLink, revokeSession } from '#lib/server/auth/index.ts';
import { getDb } from '#lib/server/db/index.ts';
import { REACH_NOTE_MAX_LENGTH, updateProfile } from '#lib/server/users/index.ts';
import type { Actions, PageServerLoad } from './$types';

const DEVICE_LINK_TTL_MS = 15 * 60 * 1000;
const PROFILE_FIELDS = ['displayName', 'phone', 'reachNote'] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];

export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	return {
		profile: { displayName: me.displayName, phone: me.phone ?? '', reachNote: me.reachNote ?? '' },
		reachNoteMaxLength: REACH_NOTE_MAX_LENGTH
	};
};

export const actions: Actions = {
	/**
	 * Saves name, phone and note one at a time, so one refused field (a phone number without a
	 * country code) never stops the others being saved. Refused fields come back as typed, each
	 * with its reason.
	 */
	profile: async ({ locals, request }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const form = await request.formData();
		const typed = {} as Record<ProfileField, string>;
		const errors: Partial<Record<ProfileField, string>> = {};
		for (const field of PROFILE_FIELDS) {
			const value = form.get(field);
			typed[field] = typeof value === 'string' ? value : '';
			const saved = updateProfile(getDb(), me.id, { [field]: typed[field] });
			if (!saved.ok) errors[field] = saved.error.message;
		}
		if (Object.keys(errors).length > 0) return fail(400, { typed, errors });
		return { saved: true };
	},

	/** Makes a one-time link that signs another phone or browser in as me. */
	addDevice: ({ locals, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const token = createDeviceLink(getDb(), me.id, { ttlMs: DEVICE_LINK_TTL_MS }, Date.now());
		return { deviceUrl: `${url.origin}/device/${token}` };
	},

	signOut: ({ locals, cookies }) => {
		if (locals.sessionId) revokeSession(getDb(), locals.sessionId, Date.now());
		clearSessionCookie(cookies);
		redirect(303, '/welcome');
	}
};
