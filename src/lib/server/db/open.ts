import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '#lib/server/db/schema.ts';

/** The handle every domain function takes as its first parameter. */
export type Db = BetterSQLite3Database<typeof schema>;

/**
 * Opens the SQLite file at `filePath` (or `':memory:'`) and brings it up to date with the
 * migrations in `<cwd>/drizzle`. Foreign keys are enforced; a file database uses WAL so the server
 * and a second process (backups, the browser-test seed) can work on it together.
 */
export function openDb(filePath: string): Db {
	const client = new Database(filePath);
	client.pragma('journal_mode = WAL');
	client.pragma('foreign_keys = ON');
	client.pragma('busy_timeout = 5000');
	const db = drizzle(client, { schema });
	migrate(db, { migrationsFolder: path.join(process.cwd(), 'drizzle') });
	return db;
}

/** A fresh, private in-memory database with every migration applied. For Vitest. */
export function createTestDb(): Db {
	return openDb(':memory:');
}
