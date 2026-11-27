import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createDeviceLink } from '#lib/server/auth/device-links.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, migrateDb, openDb, type Db } from '#lib/server/db/open.ts';
import { friendships, pushSubscriptions, sessions, slots, users } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { newId } from '#lib/server/ids.ts';
import { joinersOf, seatJoiner } from '#lib/server/slots/seats.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);

describe('createTestDb', () => {
	it('gives each caller its own migrated database', () => {
		const one = createTestDb();
		const two = createTestDb();
		insertUser(one, { displayName: 'Ana' }, NOW);
		expect(one.select().from(users).all()).toHaveLength(1);
		expect(two.select().from(users).all()).toHaveLength(0);
	});

	it('enforces foreign keys', () => {
		const db = createTestDb();
		expect(() => insertSlot(db, 'nobody', {}, NOW)).toThrow(/FOREIGN KEY/);
	});

	it('deletes everything a person owns with them, and clears them as the claimer of other slots', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		createSession(db, ana.id, NOW);
		addFriendship(db, ana.id, bob.id, NOW);
		insertSlot(db, ana.id, {}, NOW);
		const bobs = insertSlot(db, bob.id, { claimedBy: ana.id }, NOW);

		db.delete(users).where(eq(users.id, ana.id)).run();

		expect(db.select().from(sessions).all()).toHaveLength(0);
		expect(db.select().from(friendships).all()).toHaveLength(0);
		const left = db.select().from(slots).all();
		expect(left.map((slot) => slot.id)).toEqual([bobs.id]);
		// Only the reference goes: the slot is still `claimed`. Account deletion, when it is built,
		// must reopen such slots itself (see docs/changes/1-foundation.md).
		expect(left[0]).toMatchObject({ claimedBy: null, status: 'claimed' });
	});

	it('deletes a joiner’s seat with the slot it is on, and with the person', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		const teo = insertUser(db, { displayName: 'Teo' }, NOW);
		const going = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id, teo.id] }, NOW);
		const staying = insertSlot(db, bob.id, { claimedBy: ana.id, joiners: [mira.id, teo.id] }, NOW);
		const seats = () => db.all(sql`select slot_id, user_id from slot_participants`);
		expect(seats()).toHaveLength(4);

		db.delete(slots).where(eq(slots.id, going.id)).run();
		expect(seats()).toHaveLength(2);
		expect(joinersOf(db, staying.id).map((joiner) => joiner.userId)).toEqual([mira.id, teo.id]);

		db.delete(users).where(eq(users.id, mira.id)).run();
		expect(seats()).toEqual([{ slot_id: staying.id, user_id: teo.id }]);
	});

	it('refuses a seat for a slot or a person that is not there, and a second seat for the same person', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);

		expect(() => seatJoiner(db, 'no-such-slot', mira.id, NOW)).toThrow(/FOREIGN KEY/);
		expect(() => seatJoiner(db, slot.id, 'nobody', NOW)).toThrow(/FOREIGN KEY/);
		expect(() => seatJoiner(db, slot.id, mira.id, NOW + 1)).toThrow(/UNIQUE|PRIMARY KEY/);
	});

	it('refuses a friendship stored the wrong way round and an unknown slot status', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const [low, high] = [ana.id, bob.id].sort();
		expect(() =>
			db.insert(friendships).values({ userA: high, userB: low, createdAt: NOW }).run()
		).toThrow(/CHECK/);
		expect(() =>
			db
				.update(slots)
				.set({ status: 'pending' as never })
				.where(eq(slots.id, insertSlot(db, ana.id, {}, NOW).id))
				.run()
		).toThrow(/CHECK/);
	});
});

describe('migrateDb', () => {
	const tables = [
		'users',
		'sessions',
		'device_links',
		'friendships',
		'slots',
		'slot_participants',
		'push_subscriptions'
	];

	const folders: string[] = [];
	afterEach(() => {
		for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
	});

	/** A copy of the real migrations plus one more, as drizzle-kit would have written it. */
	function migrationsWith(extraSql: string): string {
		const folder = mkdtempSync(path.join(tmpdir(), 'catchup-migrations-'));
		folders.push(folder);
		cpSync(path.join(process.cwd(), 'drizzle'), folder, { recursive: true });
		const journalPath = path.join(folder, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
			entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
		};
		const last = journal.entries[journal.entries.length - 1];
		journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: '9999_extra' });
		writeFileSync(journalPath, JSON.stringify(journal));
		writeFileSync(path.join(folder, '9999_extra.sql'), extraSql);
		return folder;
	}

	/** A database on today's schema with a row in every table. */
	function populated() {
		const db = openDb(':memory:');
		migrateDb(db);
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		const session = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		createDeviceLink(db, ana.id, { ttlMs: 1000, sessionId: session.id }, NOW);
		addFriendship(db, ana.id, bob.id, NOW);
		insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id] }, NOW);
		db.insert(pushSubscriptions)
			.values({
				id: newId(),
				userId: ana.id,
				sessionId: session.id,
				endpoint: 'https://push.example/1',
				p256dh: 'key',
				auth: 'auth',
				createdAt: NOW
			})
			.run();
		return db;
	}

	function rowCounts(db: Db) {
		return Object.fromEntries(
			tables.map((table) => [
				table,
				db.get<{ n: number }>(sql.raw(`select count(*) as n from ${table}`)).n
			])
		);
	}

	// The shape drizzle-kit generates for most SQLite column changes: rebuild the table.
	const REBUILD_USERS = [
		'PRAGMA foreign_keys=OFF;',
		'CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, `display_name` text NOT NULL, `phone` text, `reach_note` text, `tz` text, `invite_token` text NOT NULL, `created_at` integer NOT NULL);',
		'INSERT INTO `__new_users`("id", "display_name", "phone", "reach_note", "tz", "invite_token", "created_at") SELECT "id", "display_name", "phone", "reach_note", "tz", "invite_token", "created_at" FROM `users`;',
		'DROP TABLE `users`;',
		'ALTER TABLE `__new_users` RENAME TO `users`;',
		'PRAGMA foreign_keys=ON;',
		'CREATE UNIQUE INDEX `users_invite_token_unique` ON `users` (`invite_token`);'
	].join('--> statement-breakpoint\n');

	it('keeps child rows when a migration rebuilds their parent table', () => {
		const db = populated();
		const before = rowCounts(db);
		expect(before).toEqual({
			users: 3,
			sessions: 1,
			device_links: 1,
			friendships: 1,
			slots: 1,
			slot_participants: 1,
			push_subscriptions: 1
		});
		const folder = migrationsWith(REBUILD_USERS);

		migrateDb(db, folder);

		expect(rowCounts(db)).toEqual(before);
	});

	it('enforces foreign keys again once the migrations have run', () => {
		const db = populated();
		const folder = migrationsWith(REBUILD_USERS);
		migrateDb(db, folder);

		expect(() => insertSlot(db, 'nobody', {}, NOW)).toThrow(/FOREIGN KEY/);
		const [ana] = db.select().from(users).all();
		db.delete(users).where(eq(users.id, ana.id)).run();
		expect(rowCounts(db).users).toBe(2);
	});

	it('refuses to carry on, naming the rows, when a migration leaves orphans behind', () => {
		const db = populated();
		const folder = migrationsWith('DELETE FROM `users`;');

		expect(() => migrateDb(db, folder)).toThrow(/break a foreign key.*"table":"sessions"/);
		// Foreign keys are back on even though migrating failed.
		expect(() => insertSlot(db, 'nobody', {}, NOW)).toThrow(/FOREIGN KEY/);
	});

	it('does nothing the second time', () => {
		const db = populated();
		const before = rowCounts(db);
		migrateDb(db);
		expect(rowCounts(db)).toEqual(before);
	});
});
