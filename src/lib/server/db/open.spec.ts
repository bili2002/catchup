import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createDeviceLink } from '#lib/server/auth/device-links.ts';
import { createSession, getUserBySessionToken } from '#lib/server/auth/sessions.ts';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, migrateDb, openDb, type Db } from '#lib/server/db/open.ts';
import {
	friendships,
	passwordResets,
	passwords,
	pushSubscriptions,
	sessions,
	slotAudience,
	slots,
	users
} from '#lib/server/db/schema.ts';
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

	it('deletes a chat with its slot, and a person’s messages with them', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		const going = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const staying = insertSlot(db, bob.id, { claimedBy: ana.id, joiners: [mira.id] }, NOW);
		insertMessage(db, going.id, ana.id, {}, NOW);
		insertMessage(db, going.id, bob.id, {}, NOW);
		const anas = insertMessage(db, staying.id, ana.id, {}, NOW);
		insertMessage(db, staying.id, mira.id, {}, NOW);
		const bobs = insertMessage(db, staying.id, bob.id, {}, NOW);
		const messages = () =>
			db.all<{ id: string }>(sql`select id from slot_messages`).map((row) => row.id);
		expect(messages()).toHaveLength(5);

		db.delete(slots).where(eq(slots.id, going.id)).run();
		expect(messages()).toHaveLength(3);

		// Only what Mira wrote goes: the others' messages on that call stay.
		db.delete(users).where(eq(users.id, mira.id)).run();
		expect(messages().sort()).toEqual([anas, bobs].sort());
	});

	it('refuses a message for a slot or by a person that is not there', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const slot = insertSlot(db, ana.id, {}, NOW);

		expect(() => insertMessage(db, 'no-such-slot', ana.id, {}, NOW)).toThrow(/FOREIGN KEY/);
		expect(() => insertMessage(db, slot.id, 'nobody', {}, NOW)).toThrow(/FOREIGN KEY/);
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
		'push_subscriptions',
		'passwords',
		'password_resets',
		'slot_messages',
		'slot_audience'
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
		const slot = insertSlot(
			db,
			ana.id,
			{
				claimedBy: bob.id,
				joiners: [mira.id],
				audience: { mode: 'only', userIds: [bob.id, mira.id] }
			},
			NOW
		);
		insertMessage(db, slot.id, mira.id, {}, NOW);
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
		db.insert(passwords).values({ userId: ana.id, hash: 'not a real hash', updatedAt: NOW }).run();
		db.insert(passwordResets)
			.values({
				id: newId(),
				userId: bob.id,
				tokenHash: 'not a real token hash',
				createdBy: ana.id,
				createdAt: NOW,
				expiresAt: NOW + 1000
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
		'CREATE TABLE `__new_users` (`id` text PRIMARY KEY NOT NULL, `display_name` text NOT NULL, `phone` text, `reach_note` text, `tz` text, `invite_token` text NOT NULL, `created_at` integer NOT NULL, `username` text, `is_admin` integer DEFAULT false NOT NULL);',
		'INSERT INTO `__new_users`("id", "display_name", "phone", "reach_note", "tz", "invite_token", "created_at", "username", "is_admin") SELECT "id", "display_name", "phone", "reach_note", "tz", "invite_token", "created_at", "username", "is_admin" FROM `users`;',
		'DROP TABLE `users`;',
		'ALTER TABLE `__new_users` RENAME TO `users`;',
		'PRAGMA foreign_keys=ON;',
		'CREATE UNIQUE INDEX `users_invite_token_unique` ON `users` (`invite_token`);',
		'CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);'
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
			push_subscriptions: 1,
			passwords: 1,
			password_resets: 1,
			slot_messages: 1,
			slot_audience: 2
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

	/** The real migrations, but only the first `count` of them: the database as it once was. */
	function migrationsUpTo(count: number): string {
		const folder = mkdtempSync(path.join(tmpdir(), 'catchup-migrations-'));
		folders.push(folder);
		cpSync(path.join(process.cwd(), 'drizzle'), folder, { recursive: true });
		const journalPath = path.join(folder, 'meta', '_journal.json');
		const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
		writeFileSync(
			journalPath,
			JSON.stringify({ ...journal, entries: journal.entries.slice(0, count) })
		);
		return folder;
	}

	it('adds accounts (0002) to a populated database: every row survives and exactly the earliest person is the owner', () => {
		const db = openDb(':memory:');
		migrateDb(db, migrationsUpTo(2));
		expect(db.get<{ n: number }>(sql`select count(*) as n from __drizzle_migrations`).n).toBe(2);
		// Written as SQL: the query builder names today's columns, which this database lacks.
		// Two people joined in the same millisecond, before the third: the id breaks the tie.
		for (const statement of [
			`INSERT INTO users (id, display_name, phone, reach_note, tz, invite_token, created_at) VALUES
				('b-second', 'Bob', NULL, NULL, NULL, 'invite-b', ${NOW - 5000}),
				('a-first', 'Ana', '+15550100', 'evenings', 'Europe/Sofia', 'invite-a', ${NOW - 5000}),
				('c-later', 'Mira', NULL, NULL, NULL, 'invite-c', ${NOW})`,
			`INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at) VALUES
				('s1', 'a-first', 'session-hash', ${NOW}, ${NOW})`,
			`INSERT INTO device_links (id, user_id, session_id, token_hash, created_at, expires_at) VALUES
				('d1', 'a-first', 's1', 'link-hash', ${NOW}, ${NOW + 1000})`,
			`INSERT INTO friendships (user_a, user_b, created_at) VALUES ('a-first', 'b-second', ${NOW})`,
			`INSERT INTO slots (id, owner_id, starts_at, ends_at, status, claimed_by, claimed_at, created_at, opened_at) VALUES
				('slot1', 'a-first', ${NOW + 1000}, ${NOW + 2000}, 'claimed', 'b-second', ${NOW}, ${NOW}, ${NOW})`,
			`INSERT INTO slot_participants (slot_id, user_id, joined_at) VALUES ('slot1', 'c-later', ${NOW})`,
			`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES
				('p1', 'a-first', 's1', 'https://push.example/1', 'key', 'auth', ${NOW})`
		]) {
			db.run(sql.raw(statement));
		}
		const old = tables.filter(
			(table) => !['passwords', 'password_resets', 'slot_messages', 'slot_audience'].includes(table)
		);
		const counts = () =>
			Object.fromEntries(
				old.map((table) => [
					table,
					db.get<{ n: number }>(sql.raw(`select count(*) as n from ${table}`)).n
				])
			);
		const people = () =>
			db.all(
				sql`select id, display_name, phone, reach_note, tz, invite_token, created_at from users order by id`
			);
		const before = { counts: counts(), people: people() };

		migrateDb(db);

		expect({ counts: counts(), people: people() }).toEqual(before);
		expect(db.all(sql`select id, username, is_admin from users order by id`)).toEqual([
			{ id: 'a-first', username: null, is_admin: 1 },
			{ id: 'b-second', username: null, is_admin: 0 },
			{ id: 'c-later', username: null, is_admin: 0 }
		]);
		expect(db.select().from(passwords).all()).toEqual([]);
		expect(db.select().from(passwordResets).all()).toEqual([]);
		expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
		expect(() => insertSlot(db, 'nobody', {}, NOW)).toThrow(/FOREIGN KEY/);

		// Nothing promotes anybody afterwards: not a second run, not a person who joins later.
		migrateDb(db);
		const teo = insertUser(db, { displayName: 'Teo' }, NOW - 9000);
		expect(teo).toMatchObject({ username: null, isAdmin: false });
		expect(db.select().from(users).where(eq(users.isAdmin, true)).all()).toMatchObject([
			{ id: 'a-first', displayName: 'Ana', phone: '+15550100' }
		]);
	});

	it('makes nobody the owner when accounts are added to an empty database', () => {
		const db = openDb(':memory:');
		migrateDb(db, migrationsUpTo(2));

		migrateDb(db);
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		// The first account becomes the owner by joining (`joinByInvite`), not by a migration.
		expect(ana.isAdmin).toBe(false);
	});

	it('adds the chat (0003) to a populated database: every row survives and no catch-up has messages', () => {
		const db = openDb(':memory:');
		migrateDb(db, migrationsUpTo(3));
		expect(db.get<{ n: number }>(sql`select count(*) as n from __drizzle_migrations`).n).toBe(3);
		// Written as SQL, as above: this database is the one of the accounts migration.
		for (const statement of [
			`INSERT INTO users (id, display_name, invite_token, created_at, username, is_admin) VALUES
				('a-first', 'Ana', 'invite-a', ${NOW - 5000}, 'ana.m', 1),
				('b-second', 'Bob', 'invite-b', ${NOW - 5000}, NULL, 0),
				('c-later', 'Mira', 'invite-c', ${NOW}, NULL, 0)`,
			`INSERT INTO passwords (user_id, hash, updated_at) VALUES ('a-first', 'not a real hash', ${NOW})`,
			`INSERT INTO password_resets (id, user_id, token_hash, created_by, created_at, expires_at) VALUES
				('r1', 'b-second', 'reset-hash', 'a-first', ${NOW}, ${NOW + 1000})`,
			`INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at) VALUES
				('s1', 'a-first', 'session-hash', ${NOW}, ${NOW})`,
			`INSERT INTO device_links (id, user_id, session_id, token_hash, created_at, expires_at) VALUES
				('d1', 'a-first', 's1', 'link-hash', ${NOW}, ${NOW + 1000})`,
			`INSERT INTO friendships (user_a, user_b, created_at) VALUES ('a-first', 'b-second', ${NOW})`,
			`INSERT INTO slots (id, owner_id, starts_at, ends_at, status, claimed_by, claimed_at, created_at, opened_at) VALUES
				('slot1', 'a-first', ${NOW + 1000}, ${NOW + 2000}, 'claimed', 'b-second', ${NOW}, ${NOW}, ${NOW})`,
			`INSERT INTO slot_participants (slot_id, user_id, joined_at) VALUES ('slot1', 'c-later', ${NOW})`,
			`INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at) VALUES
				('p1', 'a-first', 's1', 'https://push.example/1', 'key', 'auth', ${NOW})`
		]) {
			db.run(sql.raw(statement));
		}
		const old = tables.filter((table) => table !== 'slot_messages' && table !== 'slot_audience');
		const everyRow = () =>
			Object.fromEntries(
				old.map((table) => [table, db.all(sql.raw(`select * from ${table} order by 1, 2`))])
			);
		const before = everyRow();
		// A row in every table that existed, so none can go unnoticed.
		for (const table of old) expect(before[table]).toHaveLength(table === 'users' ? 3 : 1);

		migrateDb(db, migrationsUpTo(4));

		expect(everyRow()).toEqual(before);
		expect(db.all(sql`select * from slot_messages`)).toEqual([]);
		expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
		// The new table works on the migrated rows, and still holds its two references.
		insertMessage(db, 'slot1', 'c-later', {}, NOW);
		expect(() => insertMessage(db, 'slot1', 'nobody', {}, NOW)).toThrow(/FOREIGN KEY/);
		migrateDb(db);
		expect(db.all(sql`select slot_id, author_id from slot_messages`)).toEqual([
			{ slot_id: 'slot1', author_id: 'c-later' }
		]);
	});

	it('adds slot audiences (0005) to a populated database: every row survives, every slot is for all friends', () => {
		const db = openDb(':memory:');
		migrateDb(db, migrationsUpTo(4));
		for (const statement of [
			`INSERT INTO users (id, display_name, invite_token, created_at) VALUES
				('a-first', 'Ana', 'invite-a', ${NOW}), ('b-second', 'Bob', 'invite-b', ${NOW})`,
			`INSERT INTO friendships (user_a, user_b, created_at) VALUES ('a-first', 'b-second', ${NOW})`,
			`INSERT INTO slots (id, owner_id, starts_at, ends_at, status, created_at) VALUES
				('slot1', 'a-first', ${NOW + 1000}, ${NOW + 2000}, 'open', ${NOW})`
		]) {
			db.run(sql.raw(statement));
		}
		const before = db.all<Record<string, unknown>>(sql`select * from slots`);

		migrateDb(db);

		expect(db.all(sql`select * from slots`)).toEqual(
			before.map((slot) => ({ ...slot, audience: 'all' }))
		);
		expect(db.all(sql`select * from slot_audience`)).toEqual([]);
		// The list holds its two references, and goes with its slot and with its person.
		db.run(sql`INSERT INTO slot_audience (slot_id, user_id) VALUES ('slot1', 'b-second')`);
		expect(() =>
			db.insert(slotAudience).values({ slotId: 'slot1', userId: 'nobody' }).run()
		).toThrow(/FOREIGN KEY/);
		db.run(sql`DELETE FROM users WHERE id = 'b-second'`);
		expect(db.all(sql`select * from slot_audience`)).toEqual([]);
		db.run(
			sql`INSERT INTO users (id, display_name, invite_token, created_at) VALUES ('c', 'Mira', 'invite-c', ${NOW})`
		);
		db.run(sql`INSERT INTO slot_audience (slot_id, user_id) VALUES ('slot1', 'c')`);
		db.run(sql`DELETE FROM slots WHERE id = 'slot1'`);
		expect(db.all(sql`select * from slot_audience`)).toEqual([]);
	});

	it('refuses a second holder of a username but any number of people without one', () => {
		const db = createTestDb();
		insertUser(db, { displayName: 'Ana', username: 'ana.m' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		insertUser(db, { displayName: 'Mira' }, NOW);

		expect(() =>
			db.update(users).set({ username: 'ana.m' }).where(eq(users.id, bob.id)).run()
		).toThrow('UNIQUE constraint failed: users.username');
		expect(db.select().from(users).where(eq(users.id, bob.id)).get()?.username).toBeNull();
	});

	it('deletes a person’s password and reset links with them, and keeps a link whose maker left', () => {
		const db = populated();
		const [ana, bob] = db.select().from(users).all();

		// Ana has the password and made Bob's reset link.
		db.delete(users).where(eq(users.id, ana.id)).run();
		expect(db.select().from(passwords).all()).toEqual([]);
		expect(db.select().from(passwordResets).all()).toMatchObject([
			{ userId: bob.id, createdBy: null }
		]);

		db.delete(users).where(eq(users.id, bob.id)).run();
		expect(db.select().from(passwordResets).all()).toEqual([]);
	});
});
