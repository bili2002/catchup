import { describe, expect, it } from 'vitest';
import { createDeviceLink, redeemDeviceLink } from '#lib/server/auth/device-links.ts';
import { createSession, getUserBySessionToken, revokeSession } from '#lib/server/auth/sessions.ts';
import { cleanUp } from '#lib/server/db/cleanup.ts';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { deviceLinks, sessions, slots } from '#lib/server/db/schema.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('cleanUp', () => {
	it('deletes ended unclaimed and ended cancelled slots, and keeps the rest', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const ended = { startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR };
		insertSlot(db, ana.id, ended, NOW);
		insertSlot(db, ana.id, { ...ended, status: 'cancelled' }, NOW);
		insertSlot(db, ana.id, { ...ended, status: 'cancelled', claimedBy: bob.id }, NOW);
		const keep = [
			insertSlot(db, ana.id, { ...ended, claimedBy: bob.id }, NOW),
			insertSlot(db, ana.id, {}, NOW),
			insertSlot(db, ana.id, { status: 'cancelled' }, NOW),
			insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW + 1 }, NOW)
		];

		expect(cleanUp(db, NOW).slots).toBe(3);
		const left = db.select({ id: slots.id }).from(slots).all();
		expect(left.map((slot) => slot.id).sort()).toEqual(keep.map((slot) => slot.id).sort());
	});

	it('deletes device links a day after they expired or were used', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		createDeviceLink(db, ana.id, { ttlMs: HOUR }, NOW);
		const used = createDeviceLink(db, ana.id, { ttlMs: 7 * DAY }, NOW);
		redeemDeviceLink(db, used, NOW);
		createDeviceLink(db, ana.id, { ttlMs: 7 * DAY }, NOW);

		expect(cleanUp(db, NOW + DAY).deviceLinks).toBe(0);
		expect(cleanUp(db, NOW + DAY + HOUR + 1).deviceLinks).toBe(2);
		expect(db.select().from(deviceLinks).all()).toHaveLength(1);
	});

	it('deletes sessions 30 days after they were revoked, never live ones', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const live = createSession(db, ana.id, NOW);
		const gone = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		revokeSession(db, gone.id, NOW);

		expect(cleanUp(db, NOW + 30 * DAY).sessions).toBe(0);
		expect(cleanUp(db, NOW + 400 * DAY).sessions).toBe(1);
		expect(db.select().from(sessions).all()).toHaveLength(1);
		expect(getUserBySessionToken(db, live)?.user.id).toBe(ana.id);
	});
});
