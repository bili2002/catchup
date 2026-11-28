import { error, redirect } from '@sveltejs/kit';
import {
	isUsernameShaped,
	normaliseUsername,
	USERNAME_MAX_TYPED
} from '#lib/server/accounts/usernames.ts';
import { addFriendAction } from '#lib/server/add-friend.ts';
import { shortLinkPath } from '#lib/short-link.ts';
import type { Actions, PageServerLoad } from './$types';

// A person's short link, `/@<username>`: it carries no secret and leads to a friend request.
// Public to the route guard: the action checks `locals.user` itself.
//
// Whether anybody has the username is never read here before an Add: the page is the same, to
// the byte, for a username somebody has and for one nobody has. Only the address shows in it.

/**
 * The username in the address, normalised, or a 404 when it cannot be anybody's (the same rule
 * an Add looks up with): that depends on the text alone.
 */
function usernameIn(param: string): string {
	const username = param.length > USERNAME_MAX_TYPED ? '' : normaliseUsername(param);
	if (!isUsernameShaped(username)) error(404, 'Not Found');
	return username;
}

/** The same for everyone, signed in or not: the username, and nothing read from the database. */
export const load: PageServerLoad = ({ params }) => ({ username: usernameIn(params.username) });

export const actions: Actions = {
	/**
	 * Asks the person with this username to be friends (`sendRequest`, the Add on Friends).
	 * Answers `{ add: { outcome, message } }` or a refusal `{ add: { code, message } }`. Signed
	 * out (the session ended meanwhile): on to sign in, and back here.
	 */
	add: ({ locals, params }) => {
		const username = usernameIn(params.username);
		const me = locals.user;
		if (!me) redirect(303, `/welcome?next=${encodeURIComponent(shortLinkPath(username))}`);
		return addFriendAction(me.id, username, {});
	}
};
