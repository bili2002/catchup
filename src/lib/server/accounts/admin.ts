// What only the owner may do. Whether somebody is the owner is read from the database each time,
// never taken from the caller: `locals.user` is the row as it was when the request came in.

import { asc, eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/open.ts';
import { users } from '#lib/server/db/schema.ts';
import { err, ok, type Result } from '#lib/server/result.ts';

export type AdminPerson = {
	id: string;
	displayName: string;
	/** Null for somebody who has not chosen one yet. */
	username: string | null;
	joinedAt: number;
};

export function isAdmin(db: Db, userId: string): boolean {
	const row = db.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, userId)).get();
	return row?.isAdmin === true;
}

/** No screen says "owner" or "admin": to anyone else these pages are simply not there. */
export function notAdmin() {
	return err('not_admin', 'Not found');
}

/**
 * Everyone who has joined, earliest first, for the owner's People page: `not_admin` for anybody
 * else. A deliberate exception to "every query that returns people filters by friendship" (the
 * other is `sharePreview`): the owner makes reset links for people who are not their friends.
 * Never the phone number, reach note or invite link.
 */
export function listPeopleForAdmin(db: Db, adminId: string): Result<AdminPerson[], 'not_admin'> {
	if (!isAdmin(db, adminId)) return notAdmin();
	return ok(
		db
			.select({
				id: users.id,
				displayName: users.displayName,
				username: users.username,
				joinedAt: users.createdAt
			})
			.from(users)
			.orderBy(asc(users.createdAt), asc(users.id))
			.all()
	);
}
