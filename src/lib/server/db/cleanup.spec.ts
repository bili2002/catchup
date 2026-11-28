import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDeviceLink, redeemDeviceLink } from '#lib/server/auth/device-links.ts';
import {
	createSession,
	getUserBySessionToken,
	revokeSession,
	touchSession
} from '#lib/server/auth/sessions.ts';
import { cleanUp } from '#lib/server/db/cleanup.ts';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import {
	deviceLinks,
	passwordResets,
	pushSubscriptions,
	sessions,
	slots
} from '#lib/server/db/schema.ts';
import { newId } from '#lib/server/ids.ts';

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

	it('forgets that a slot was opened to mutual friends once it has ended with nobody having joined', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		const ended = { startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR, claimedBy: bob.id };
		const nobodyJoined = insertSlot(db, ana.id, { ...ended, openedAt: NOW - 2 * HOUR }, NOW);
		const joined = insertSlot(db, ana.id, { ...ended, joiners: [mira.id] }, NOW);
		const stillOn = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		const row = (id: string) => db.select().from(slots).where(eq(slots.id, id)).get();

		// Kept, as every ended claimed slot is: none of these counts as deleted.
		expect(cleanUp(db, NOW).slots).toBe(0);

		// The row is now what it would be had it never been opened.
		expect(row(nobodyJoined.id)).toEqual({ ...nobodyJoined, openedAt: null });
		expect(row(joined.id)).toEqual(joined);
		expect(row(stillOn.id)).toEqual(stillOn);
	});

	it('erases the chat of every slot that has ended, and keeps the ended claimed slot itself', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		const claimed = { claimedBy: bob.id, joiners: [mira.id] };
		const ended = insertSlot(
			db,
			ana.id,
			{ ...claimed, startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR },
			NOW
		);
		// Over at this very millisecond: ended, as the slot rules have it.
		const endingNow = insertSlot(
			db,
			ana.id,
			{ ...claimed, startsAt: NOW - HOUR, endsAt: NOW },
			NOW
		);
		const stillOn = insertSlot(
			db,
			ana.id,
			{ ...claimed, startsAt: NOW - HOUR, endsAt: NOW + 1 },
			NOW
		);
		const later = insertSlot(db, ana.id, claimed, NOW);
		for (const slot of [ended, endingNow, stillOn, later]) {
			for (const author of [ana, bob, mira]) insertMessage(db, slot.id, author.id, {}, NOW - 1);
		}
		const chats = () =>
			db.all<{ slot_id: string; n: number }>(
				sql`select slot_id, count(*) as n from slot_messages group by slot_id`
			);

		// Ended claimed slots are kept, so nothing counts as deleted, and the result names no chat.
		expect(cleanUp(db, NOW)).toEqual({ slots: 0, deviceLinks: 0, passwordResets: 0, sessions: 0 });

		expect(chats().sort((a, b) => a.slot_id.localeCompare(b.slot_id))).toEqual(
			[stillOn, later]
				.map((slot) => ({ slot_id: slot.id, n: 3 }))
				.sort((a, b) => a.slot_id.localeCompare(b.slot_id))
		);
		expect(db.select().from(slots).all()).toHaveLength(4);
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

	it('deletes password reset links a day after they expired or were used', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const reset = (id: string, expiresAt: number, usedAt: number | null) =>
			db
				.insert(passwordResets)
				.values({
					id,
					userId: ana.id,
					tokenHash: `hash of ${id}`,
					createdAt: NOW,
					expiresAt,
					usedAt
				})
				.run();
		reset('expired', NOW + HOUR, null);
		reset('used', NOW + DAY, NOW + HOUR);
		reset('unused', NOW + 3 * DAY, null);
		const left = () =>
			db
				.select({ id: passwordResets.id })
				.from(passwordResets)
				.all()
				.map((row) => row.id)
				.sort();

		// Exactly a day after the earliest expiry or use: nothing yet.
		expect(cleanUp(db, NOW + HOUR + DAY).passwordResets).toBe(0);
		expect(cleanUp(db, NOW + HOUR + DAY + 1).passwordResets).toBe(2);
		expect(left()).toEqual(['unused']);
		expect(cleanUp(db, NOW + 4 * DAY + 1).passwordResets).toBe(1);
		expect(left()).toEqual([]);
	});

	it('deletes sessions 30 days after they were revoked, never live ones', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const live = createSession(db, ana.id, NOW);
		const gone = getUserBySessionToken(db, createSession(db, ana.id, NOW))!.session;
		revokeSession(db, gone.id, NOW);

		expect(cleanUp(db, NOW + 30 * DAY).sessions).toBe(0);
		expect(cleanUp(db, NOW + 30 * DAY + 1).sessions).toBe(1);
		expect(db.select().from(sessions).all()).toHaveLength(1);
		expect(getUserBySessionToken(db, live)?.user.id).toBe(ana.id);
	});

	it('deletes sessions not used for more than 400 days, with their push subscriptions', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const idleToken = createSession(db, ana.id, NOW);
		const idle = getUserBySessionToken(db, idleToken)!.session;
		const usedToken = createSession(db, ana.id, NOW);
		const used = getUserBySessionToken(db, usedToken)!.session;
		touchSession(db, used.id, NOW + 100 * DAY);
		for (const session of [idle, used]) {
			db.insert(pushSubscriptions)
				.values({
					id: newId(),
					userId: ana.id,
					sessionId: session.id,
					endpoint: `https://push.example/${session.id}`,
					p256dh: 'key',
					auth: 'auth',
					createdAt: NOW
				})
				.run();
		}

		expect(cleanUp(db, NOW + 400 * DAY).sessions).toBe(0);
		expect(cleanUp(db, NOW + 400 * DAY + 1).sessions).toBe(1);

		expect(getUserBySessionToken(db, idleToken)).toBeNull();
		expect(getUserBySessionToken(db, usedToken)?.session.id).toBe(used.id);
		const subscriptions = db.select().from(pushSubscriptions).all();
		expect(subscriptions.map((row) => row.sessionId)).toEqual([used.id]);
	});
});
