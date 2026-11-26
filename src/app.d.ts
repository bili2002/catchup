// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
import type { User } from '#lib/server/db/schema.ts';

declare global {
	namespace App {
		interface Error {
			/**
			 * Set for unexpected errors: the reference under which the server logged the cause.
			 * `message` already ends with it.
			 */
			ref?: string;
		}
		/** Set for every request by `src/hooks.server.ts`. */
		interface Locals {
			/** The signed-in person, or null. */
			user: User | null;
			/** Their session's id (for sign-out and push subscriptions), or null when signed out. */
			sessionId: string | null;
			/** The IANA zone to render times in: the `tz` cookie, else `users.tz`, else UTC. */
			tz: string;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
