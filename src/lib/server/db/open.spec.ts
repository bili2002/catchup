import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { friendships, sessions, slots, users } from '#lib/server/db/schema.ts';
import { createSession } from '#lib/server/auth/sessions.ts';
import { addFriendship } from '#lib/server/friends/index.ts';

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

	it('deletes everything a person owns with them, and frees slots they had claimed', () => {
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
		expect(left[0].claimedBy).toBeNull();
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
