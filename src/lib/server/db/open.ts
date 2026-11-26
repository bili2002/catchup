import path from 'node:path';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '#lib/server/db/schema.ts';

/** The handle every domain function takes as its first parameter. */
export type Db = BetterSQLite3Database<typeof schema>;

/**
 * Opens the SQLite file at `filePath` (or `':memory:'`) without touching its schema. Foreign keys
 * are enforced; a file database uses WAL so the server and a second process (backups, the
 * browser-test seed) can work on it together.
 */
export function openDb(filePath: string): Db {
	const client = new Database(filePath);
	client.pragma('journal_mode = WAL');
	client.pragma('foreign_keys = ON');
	client.pragma('busy_timeout = 5000');
	return drizzle(client, { schema });
}

/**
 * Applies the pending migrations in `migrationsFolder` (by default `<cwd>/drizzle`).
 *
 * Foreign keys are switched off while they run. Drizzle runs them in one transaction, and SQLite
 * ignores `PRAGMA foreign_keys` inside a transaction, so the `foreign_keys=OFF` that drizzle-kit
 * writes at the top of a table rebuild (create `__new_x`, copy, DROP, rename) would do nothing
 * and the DROP would cascade into every child table. Afterwards they are switched back on and
 * the whole database is checked; rows that point at nothing make this throw, naming them.
 */
export function migrateDb(
	db: Db,
	migrationsFolder: string = path.join(process.cwd(), 'drizzle')
): void {
	db.run(sql`PRAGMA foreign_keys = OFF`);
	try {
		migrate(db, { migrationsFolder });
	} finally {
		db.run(sql`PRAGMA foreign_keys = ON`);
	}
	const broken = db.all(sql`PRAGMA foreign_key_check`);
	if (broken.length > 0) {
		throw new Error(
			`The database has rows that break a foreign key after migrating: ${JSON.stringify(broken)}`
		);
	}
}

/** `openDb` followed by `migrateDb`: what the server uses. */
export function openMigratedDb(filePath: string): Db {
	const db = openDb(filePath);
	migrateDb(db);
	return db;
}

/** A fresh, private in-memory database with every migration applied. For Vitest. */
export function createTestDb(): Db {
	return openMigratedDb(':memory:');
}
