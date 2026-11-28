import { error, fail, redirect } from '@sveltejs/kit';
import { createPasswordReset, listPeopleForAdmin } from '#lib/server/accounts/index.ts';
import { getDb } from '#lib/server/db/index.ts';
import { text } from '#lib/server/form-fields.ts';
import type { Actions, PageServerLoad } from './$types';

// For one person only, decided by the rules from the database each time (`users.is_admin`), never
// by what the page was told. To everybody else this address answers as one that does not exist.

/** What an address nobody has answers: SvelteKit's own words for it. */
function notFound(): never {
	error(404, 'Not Found');
}

/**
 * Everyone who has joined, earliest first: id, name, username (null for none yet) and when they
 * joined, and nothing else about them. A deliberate exception to "people are listed to their
 * friends only": see `listPeopleForAdmin`.
 */
export const load: PageServerLoad = ({ locals, setHeaders }) => {
	const me = locals.user;
	if (!me) redirect(303, '/welcome');
	const people = listPeopleForAdmin(getDb(), me.id);
	if (!people.ok) notFound();
	// After a link was made the page holds it: no cache keeps the page, the browser's included.
	setHeaders({ 'cache-control': 'no-store' });
	return {
		people: people.value.map(({ id, displayName, username, joinedAt }) => ({
			id,
			displayName,
			username,
			joinedAt
		}))
	};
};

export const actions: Actions = {
	/**
	 * Makes a reset link for one person. Field: `userId`. The answer is the only place the link
	 * ever is: `{ userId, resetUrl, expiresAt }`, shown once and stored nowhere. It replaces that
	 * person's earlier unused links.
	 */
	reset: async ({ locals, request, url }) => {
		const me = locals.user;
		if (!me) redirect(303, '/welcome');
		const userId = text(await request.formData(), 'userId');
		const made = createPasswordReset(getDb(), me.id, userId, Date.now());
		if (!made.ok) {
			if (made.error.code === 'not_admin') notFound();
			return fail(404, { userId, message: made.error.message });
		}
		return {
			userId,
			resetUrl: `${url.origin}/reset/${made.value.token}`,
			expiresAt: made.value.expiresAt
		};
	}
};
