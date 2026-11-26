import type { LayoutServerLoad } from './$types';

/** Available to every page as `data.user` and `data.tz`. Never contact details or tokens. */
export const load: LayoutServerLoad = ({ locals }) => ({
	user: locals.user ? { id: locals.user.id, displayName: locals.user.displayName } : null,
	tz: locals.tz
});
