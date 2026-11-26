import { DATABASE_URL } from '$app/env/private';
import { openMigratedDb, type Db } from '#lib/server/db/open.ts';

let db: Db | undefined;

/**
 * The app's one database connection. Opened (and migrated) on the first call, never at import
 * time. Routes and hooks call this and pass the result to domain functions; domain modules never
 * import this file.
 */
export function getDb(): Db {
	db ??= openMigratedDb(DATABASE_URL);
	return db;
}
