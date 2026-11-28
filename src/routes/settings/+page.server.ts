import { fail, redirect } from '@sveltejs/kit';
import { changePassword, setCredentials } from '#lib/server/accounts/index.ts';
import { clearSessionCookie, createDeviceLink, revokeSession } from '#lib/server/auth/index.ts';
import { getDb } from '#lib/server/db/index.ts';
import { fieldAtFault, text, usernameAsTyped } from '#lib/server/form-fields.ts';
import { updateProfile } from '#lib/server/users/index.ts';
import { ACCENT_COOKIE, ACCENT_COOKIE_MAX_AGE_S, findAccent } from '#lib/accent.ts';
import type { Actions, PageServerLoad } from './$types';

const DEVICE_LINK_TTL_MS = 15 * 60 * 1000;
const PROFILE_FIELDS = ['displayName', 'phone'] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];

/**
 * `username` is what the person signs in with, or null for somebody who joined before there were
 * passwords and has not chosen one yet: the page then asks for it first. `people` is in the data
 * for the one person who may open the People page, and for nobody else.
 */
export const load: PageServerLoad = ({ locals }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	return {
		profile: { displayName: me.displayName, phone: me.phone ?? '' },
		username: me.username,
		...(me.isAdmin ? { people: true } : {})
	};
};

export const actions: Actions = {
	/**
	 * Saves the name and the phone number one at a time, so one refused field (a phone number
	 * without a country code) never stops the other being saved. Refused fields come back as
	 * typed, each with its reason. A field that was not posted at all is left as it is, and so is
	 * anything else a post carries.
	 *
	 * Either answer carries the row as it is now stored, `profile: { displayName, phone }` (a
	 * number as it was saved, `''` for none): the page takes the saved values from there, never
	 * from its data, which a refresh racing another may not have reloaded yet.
	 */
	profile: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/welcome');
		const userId = locals.user.id;
		const form = await request.formData();
		const typed: Partial<Record<ProfileField, string>> = {};
		const errors: Partial<Record<ProfileField, string>> = {};
		for (const field of PROFILE_FIELDS) {
			const value = form.get(field);
			if (typeof value !== 'string') continue;
			const saved = updateProfile(getDb(), userId, { [field]: value });
			if (saved.ok) {
				// The loads that follow a plain form post read `locals.user` (the layout's name, this
				// page's fields): give them the row as it is now, not as the hook read it.
				locals.user = saved.value;
			} else {
				typed[field] = value;
				errors[field] = saved.error.message;
			}
		}
		const profile = { displayName: locals.user.displayName, phone: locals.user.phone ?? '' };
		if (Object.keys(errors).length > 0) return fail(400, { typed, errors, profile });
		return { saved: true, profile };
	},

	/**
	 * Gives a username and password to somebody who has none. Fields: `username`, `password`.
	 * A refusal comes back as `credentials: { username, field, message }`: the username as typed,
	 * the field the reason is about (`null` for none) and the reason. Never the password.
	 */
	credentials: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/welcome');
		const form = await request.formData();
		const username = text(form, 'username');
		const set = await setCredentials(
			getDb(),
			locals.user.id,
			{ username, password: text(form, 'password') },
			Date.now()
		);
		if (!set.ok) {
			const { code, message } = set.error;
			return fail(code === 'refused' ? 503 : 400, {
				credentials: { username: usernameAsTyped(username), field: fieldAtFault(code), message }
			});
		}
		// The loads that follow a plain form post read `locals.user`: with the row as the hook
		// read it, this page and the feed would go on asking for a username.
		locals.user = set.value;
		return { credentialsSaved: true };
	},

	/**
	 * Changes the password. Fields: `current`, `password` (the new one). Every other device of
	 * this person is signed out; this one stays. A refusal comes back as
	 * `password: { field, message }`, `field` being `current`, `password` or `null`.
	 */
	password: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/welcome');
		const form = await request.formData();
		const changed = await changePassword(
			getDb(),
			locals.user.id,
			{
				current: text(form, 'current'),
				next: text(form, 'password'),
				keepSessionId: locals.sessionId
			},
			Date.now()
		);
		if (!changed.ok) {
			const { code, message } = changed.error;
			const field = code === 'wrong_current' ? ('current' as const) : fieldAtFault(code);
			return fail(code === 'refused' ? 429 : 400, { password: { field, message } });
		}
		return { passwordChanged: true };
	},

	/**
	 * Picks the accent colour for this device. Field: `accent`, the id of one of the presets in
	 * `#lib/accent.ts`; anything else is refused and changes nothing. The choice is a cookie, kept
	 * for a year (HttpOnly, SameSite=Lax and Secure come from SvelteKit's defaults), which the
	 * layout's load reads.
	 *
	 * The answer is a redirect back to the page: without scripts the browser then shows Settings
	 * in the new colour at its own address, and a reload posts nothing again. With scripts the
	 * page takes the redirect as its cue to reload its data where it stands (see `pickColour`).
	 */
	colour: async ({ locals, cookies, request }) => {
		if (!locals.user) redirect(303, '/welcome');
		const picked = findAccent((await request.formData()).get('accent'));
		if (!picked) return fail(400, { colourError: 'Pick one of the colours on offer' });
		cookies.set(ACCENT_COOKIE, picked.id, { path: '/', maxAge: ACCENT_COOKIE_MAX_AGE_S });
		redirect(303, '/settings');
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
