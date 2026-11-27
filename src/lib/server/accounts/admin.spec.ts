import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { isAdmin, listPeopleForAdmin } from '#lib/server/accounts/admin.ts';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { users } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';

const NOW = Date.UTC(2026, 10, 27, 12, 0);

describe('listPeopleForAdmin', () => {
	it('lists everyone for the owner, friends or not, earliest first, with nothing but name, username and joined date', () => {
		const db = createTestDb();
		const owner = insertUser(db, { displayName: 'Mira', username: 'mira', isAdmin: true }, NOW);
		const ana = insertUser(
			db,
			{ displayName: 'Ana', username: 'ana.m', phone: '+15550100', reachNote: 'evenings' },
			NOW + 2
		);
		// Joined before passwords existed, and no friend of the owner's.
		const bob = insertUser(db, { displayName: 'Bob' }, NOW + 1);
		addFriendship(db, owner.id, ana.id, NOW + 3);

		const listed = listPeopleForAdmin(db, owner.id);

		expect(listed).toEqual({
			ok: true,
			value: [
				{ id: owner.id, displayName: 'Mira', username: 'mira', joinedAt: NOW },
				{ id: bob.id, displayName: 'Bob', username: null, joinedAt: NOW + 1 },
				{ id: ana.id, displayName: 'Ana', username: 'ana.m', joinedAt: NOW + 2 }
			]
		});
		const sent = JSON.stringify(listed);
		for (const kept of ['+15550100', 'evenings', ana.inviteToken, bob.inviteToken]) {
			expect(sent).not.toContain(kept);
		}
	});

	it('is not there for anybody else', () => {
		const db = createTestDb();
		const owner = insertUser(db, { displayName: 'Mira', isAdmin: true }, NOW);
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		addFriendship(db, owner.id, ana.id, NOW);
		const refused = { ok: false, error: { code: 'not_admin', message: 'Not found' } };

		expect(listPeopleForAdmin(db, ana.id)).toEqual(refused);
		expect(listPeopleForAdmin(db, 'nobody')).toEqual(refused);
		expect(listPeopleForAdmin(db, '')).toEqual(refused);
	});

	it('asks the database each time who the owner is', () => {
		const db = createTestDb();
		const owner = insertUser(db, { displayName: 'Mira', isAdmin: true }, NOW);
		expect(isAdmin(db, owner.id)).toBe(true);

		db.update(users).set({ isAdmin: false }).where(eq(users.id, owner.id)).run();

		expect(isAdmin(db, owner.id)).toBe(false);
		expect(listPeopleForAdmin(db, owner.id).ok).toBe(false);
	});
});
