import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { cleanUp } from '#lib/server/db/cleanup.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { slotAudience, slots, users, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import { fakeSender, insertSubscription } from '#lib/server/push/fixtures.ts';
import { announceOpened, announcePosted } from '#lib/server/push/slot-events.ts';
import { resetRateLimits, spent } from '#lib/server/rate-limit.ts';
import {
	audienceOf,
	canSeeSlot,
	sameAudience,
	settleAudience,
	type AudienceChoice
} from '#lib/server/slots/audience.ts';
import {
	claimSlot,
	createSlot,
	getSlotForViewer,
	joinSlot,
	listFeed,
	notVisible
} from '#lib/server/slots/index.ts';
import { sharePreview } from '#lib/server/slots/share.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;

beforeEach(() => resetRateLimits());

/**
 * Ana's friends are Bob, Mira and Teo; Bob and Mira are friends too (so Mira is a mutual friend
 * of Ana and Bob). Niko is nobody's friend.
 */
function people(db: Db) {
	const ana = insertUser(db, { displayName: 'Ana' }, NOW);
	const bob = insertUser(db, { displayName: 'Bob' }, NOW);
	const mira = insertUser(db, { displayName: 'Mira' }, NOW);
	const teo = insertUser(db, { displayName: 'Teo' }, NOW);
	const niko = insertUser(db, { displayName: 'Niko' }, NOW);
	addFriendship(db, ana.id, bob.id, NOW);
	addFriendship(db, ana.id, mira.id, NOW);
	addFriendship(db, ana.id, teo.id, NOW);
	addFriendship(db, bob.id, mira.id, NOW);
	return { ana, bob, mira, teo, niko };
}

const only = (...who: User[]): AudienceChoice => ({ mode: 'only', userIds: who.map((u) => u.id) });
const except = (...who: User[]): AudienceChoice => ({
	mode: 'except',
	userIds: who.map((u) => u.id)
});

function named(db: Db, slotId: string): string[] {
	return db
		.select({ userId: slotAudience.userId })
		.from(slotAudience)
		.where(eq(slotAudience.slotId, slotId))
		.all()
		.map((row) => row.userId)
		.sort();
}

describe('canSeeSlot (seenBy)', () => {
	it('is the owner and every friend for a slot for all friends, and never a stranger', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		expect(canSeeSlot(db, slot.id, ana.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, bob.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, mira.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, niko.id)).toBe(false);
		expect(canSeeSlot(db, 'made-up', ana.id)).toBe(false);
	});

	it('is the owner and the listed friends for `only`', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		const slot = insertSlot(db, ana.id, { audience: only(bob, niko) }, NOW);
		expect(canSeeSlot(db, slot.id, ana.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, bob.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, mira.id)).toBe(false);
		expect(canSeeSlot(db, slot.id, teo.id)).toBe(false);
		// Listed, but not a friend: never, whatever the list says.
		expect(canSeeSlot(db, slot.id, niko.id)).toBe(false);
	});

	it('is the owner and every friend not listed for `except`', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		const slot = insertSlot(db, ana.id, { audience: except(mira) }, NOW);
		expect(canSeeSlot(db, slot.id, ana.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, bob.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, teo.id)).toBe(true);
		expect(canSeeSlot(db, slot.id, mira.id)).toBe(false);
		expect(canSeeSlot(db, slot.id, niko.id)).toBe(false);
	});

	it('lets a friend made after posting see an `except` slot, not an `only` one', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		const onlyBob = insertSlot(db, ana.id, { audience: only(bob) }, NOW);
		const notMira = insertSlot(db, ana.id, { audience: except(mira) }, NOW);
		addFriendship(db, ana.id, niko.id, NOW + 1);
		expect(canSeeSlot(db, notMira.id, niko.id)).toBe(true);
		expect(canSeeSlot(db, onlyBob.id, niko.id)).toBe(false);
	});

	it('follows the friendship: unfriending keeps the list, and a friend again is listed again', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { audience: only(bob) }, NOW);
		removeFriendship(db, ana.id, bob.id, NOW + 1);
		expect(canSeeSlot(db, slot.id, bob.id)).toBe(false);
		expect(named(db, slot.id)).toEqual([bob.id]);
		addFriendship(db, ana.id, bob.id, NOW + 2);
		expect(canSeeSlot(db, slot.id, bob.id)).toBe(true);
	});
});

describe('settleAudience', () => {
	it('keeps only current friends, once each, in the order of the friends list', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		expect(
			settleAudience(db, ana.id, {
				mode: 'only',
				userIds: [teo.id, niko.id, bob.id, teo.id, 'made-up']
			})
		).toEqual({ ok: true, value: { mode: 'only', userIds: [bob.id, teo.id] } });
		expect(settleAudience(db, ana.id, except(mira, mira))).toEqual({
			ok: true,
			value: { mode: 'except', userIds: [mira.id] }
		});
	});

	it('refuses `only` with nobody and `except` with everybody', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		expect(settleAudience(db, ana.id, only())).toEqual({
			ok: false,
			error: { code: 'audience_empty', message: 'Pick at least one friend' }
		});
		// Naming only people who are not friends is naming nobody.
		expect(settleAudience(db, ana.id, only(niko)).ok).toBe(false);
		expect(settleAudience(db, ana.id, except(bob, mira, teo))).toEqual({
			ok: false,
			error: { code: 'audience_everyone', message: 'Pick at least one friend to show it to' }
		});
		expect(settleAudience(db, ana.id, except(bob, mira, teo, niko)).ok).toBe(false);
	});

	it('takes `except` with nobody, and `all` with anybody, as all friends', () => {
		const db = createTestDb();
		const { ana, bob, niko } = people(db);
		const all = { ok: true, value: { mode: 'all', userIds: [] } };
		expect(settleAudience(db, ana.id, except())).toEqual(all);
		expect(settleAudience(db, ana.id, except(niko))).toEqual(all);
		expect(settleAudience(db, ana.id, { mode: 'all', userIds: [bob.id] })).toEqual(all);
		// A mode that is none of the three, however it got here, names nobody.
		const bogus = { mode: 'bogus', userIds: [bob.id] } as unknown as AudienceChoice;
		expect(settleAudience(db, ana.id, bogus)).toEqual(all);
		const made = createSlot(
			db,
			ana.id,
			{ startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR, audience: bogus },
			NOW
		);
		expect(made.ok && made.value.audience).toBe('all');
		expect(made.ok && named(db, made.value.id)).toEqual([]);
	});
});

describe('createSlot with an audience', () => {
	const window = { startsAt: NOW + HOUR, endsAt: NOW + 2 * HOUR };

	it('stores the audience and the friends it names', () => {
		const db = createTestDb();
		const { ana, bob, teo, niko } = people(db);
		const made = createSlot(db, ana.id, { ...window, audience: only(teo, bob, niko) }, NOW);
		expect(made.ok).toBe(true);
		if (!made.ok) return;
		expect(made.value.audience).toBe('only');
		expect(named(db, made.value.id)).toEqual([bob.id, teo.id].sort());
	});

	it('stores no list for all friends, and is all friends without an audience', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const made = createSlot(db, ana.id, window, NOW);
		expect(made.ok && made.value.audience).toBe('all');
		const exceptNobody = createSlot(
			db,
			ana.id,
			{ startsAt: NOW + 3 * HOUR, endsAt: NOW + 4 * HOUR, audience: except() },
			NOW
		);
		expect(exceptNobody.ok && exceptNobody.value.audience).toBe('all');
		expect(db.select().from(slotAudience).all()).toEqual([]);
	});

	it('refuses an audience that is nobody or everybody, and posts nothing', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		expect(createSlot(db, ana.id, { ...window, audience: only() }, NOW)).toEqual({
			ok: false,
			error: { code: 'audience_empty', message: 'Pick at least one friend' }
		});
		expect(createSlot(db, ana.id, { ...window, audience: except(bob, mira, teo) }, NOW)).toEqual({
			ok: false,
			error: { code: 'audience_everyone', message: 'Pick at least one friend to show it to' }
		});
		expect(db.select().from(slots).all()).toEqual([]);
	});

	it('refuses `only` for a poster with no friends', () => {
		const db = createTestDb();
		const { niko, bob } = people(db);
		const made = createSlot(db, niko.id, { ...window, audience: only(bob) }, NOW);
		expect(made.ok || made.error.code).toBe('audience_empty');
	});
});

describe('sameAudience', () => {
	it('is true for the very choice the slot was posted with, and false for any other', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const slot = insertSlot(db, ana.id, { audience: only(bob, teo) }, NOW);
		expect(sameAudience(db, slot.id, ana.id, only(teo, bob))).toBe(true);
		expect(sameAudience(db, slot.id, ana.id, only(bob))).toBe(false);
		expect(sameAudience(db, slot.id, ana.id, except(mira))).toBe(false);
		expect(sameAudience(db, slot.id, ana.id, { mode: 'all', userIds: [] })).toBe(false);
		// Somebody else's slot.
		expect(sameAudience(db, slot.id, bob.id, only(teo, bob))).toBe(false);
		const all = insertSlot(db, ana.id, {}, NOW);
		expect(sameAudience(db, all.id, ana.id, { mode: 'all', userIds: [] })).toBe(true);
		expect(sameAudience(db, all.id, ana.id, except())).toBe(true);
	});
});

describe('audienceOf', () => {
	it('names, for the owner only, the friends it is for or kept from', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const onlyThem = insertSlot(db, ana.id, { audience: only(teo, bob) }, NOW);
		const notMira = insertSlot(db, ana.id, { audience: except(mira) }, NOW);
		const all = insertSlot(db, ana.id, {}, NOW);
		expect(audienceOf(db, onlyThem.id, ana.id)).toEqual({ mode: 'only', names: ['Bob', 'Teo'] });
		expect(audienceOf(db, notMira.id, ana.id)).toEqual({ mode: 'except', names: ['Mira'] });
		expect(audienceOf(db, all.id, ana.id)).toEqual({ mode: 'all', names: [] });
		expect(audienceOf(db, onlyThem.id, bob.id)).toBeNull();
		expect(audienceOf(db, 'made-up', ana.id)).toBeNull();
	});

	it('leaves out people who are no longer friends', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const onlyBob = insertSlot(db, ana.id, { audience: only(bob) }, NOW);
		const notMira = insertSlot(db, ana.id, { audience: except(mira) }, NOW);
		removeFriendship(db, ana.id, bob.id, NOW);
		removeFriendship(db, ana.id, mira.id, NOW);
		expect(audienceOf(db, onlyBob.id, ana.id)).toEqual({ mode: 'only', names: [] });
		expect(audienceOf(db, notMira.id, ana.id)).toEqual({ mode: 'except', names: [] });
	});
});

describe('the paths that use it', () => {
	it('the feed and the slot leave out a friend the audience leaves out, as for a stranger', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, niko } = people(db);
		const onlyBob = insertSlot(db, ana.id, { startsAt: NOW + HOUR, audience: only(bob) }, NOW);
		const notTeo = insertSlot(db, ana.id, { startsAt: NOW + 2 * HOUR, audience: except(teo) }, NOW);
		for (const viewer of [mira, niko]) {
			expect(getSlotForViewer(db, onlyBob.id, viewer.id, NOW)).toBeNull();
		}
		expect(getSlotForViewer(db, notTeo.id, teo.id, NOW)).toBeNull();
		expect(listFeed(db, teo.id, NOW).map((row) => row.id)).toEqual([]);
		expect(listFeed(db, mira.id, NOW).map((row) => row.id)).toEqual([notTeo.id]);
		expect(listFeed(db, bob.id, NOW).map((row) => row.id)).toEqual([onlyBob.id, notTeo.id]);
		expect(listFeed(db, ana.id, NOW).map((row) => row.view)).toEqual(['mine-open', 'mine-open']);
		expect(getSlotForViewer(db, onlyBob.id, bob.id, NOW)?.view).toBe('open');
	});

	it('a friend left out cannot claim, and is told what a stranger is told', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		const slot = insertSlot(db, ana.id, { audience: only(bob) }, NOW);
		expect(claimSlot(db, slot.id, mira.id, NOW)).toEqual(notVisible());
		expect(claimSlot(db, slot.id, niko.id, NOW)).toEqual(notVisible());
		expect(db.select().from(slots).where(eq(slots.id, slot.id)).get()?.status).toBe('open');
		expect(claimSlot(db, slot.id, bob.id, NOW)).toEqual({ ok: true, value: undefined });
	});

	it('a mutual friend left out may not join an opened call, and sees nothing of it', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		// Teo is a friend of both too, and in the audience.
		addFriendship(db, bob.id, teo.id, NOW);
		const slot = insertSlot(
			db,
			ana.id,
			{ claimedBy: bob.id, openedAt: NOW, audience: except(mira) },
			NOW
		);
		expect(getSlotForViewer(db, slot.id, teo.id, NOW)?.view).toBe('joinable');
		expect(getSlotForViewer(db, slot.id, mira.id, NOW)).toBeNull();
		expect(joinSlot(db, slot.id, mira.id, NOW)).toEqual(notVisible());
		expect(joinSlot(db, slot.id, teo.id, NOW)).toEqual({ ok: true, value: undefined });
	});

	it('"a friend is free" rings only the audience, and the cap is spent only when it rings', async () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const toMira = insertSubscription(db, mira, {}, NOW);
		const toTeo = insertSubscription(db, teo, {}, NOW);
		const nobodyRung = insertSlot(db, ana.id, { audience: only(bob) }, NOW);
		const { sender, sent } = fakeSender();
		await announcePosted(db, sender, nobodyRung.id, NOW);
		expect(sent).toEqual([]);
		for (const friend of [bob, mira, teo]) {
			expect(spent(`push-posted:${ana.id}:${friend.id}`, 1, NOW)).toBe(false);
		}

		const notMira = insertSlot(db, ana.id, { audience: except(mira) }, NOW);
		await announcePosted(db, sender, notMira.id, NOW);
		expect(sent.map((one) => one.endpoint)).toEqual([toTeo.endpoint]);
		expect(sent.map((one) => one.endpoint)).not.toContain(toMira.endpoint);
	});

	it('"Ana and Bob are catching up" rings no mutual friend the audience leaves out', async () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		addFriendship(db, bob.id, teo.id, NOW);
		const toMira = insertSubscription(db, mira, {}, NOW);
		const toTeo = insertSubscription(db, teo, {}, NOW);
		const slot = insertSlot(
			db,
			ana.id,
			{ claimedBy: bob.id, openedAt: NOW, audience: except(mira) },
			NOW
		);
		const { sender, sent } = fakeSender();
		await announceOpened(db, sender, slot.id, bob.id, NOW);
		expect(sent.map((one) => one.endpoint)).toEqual([toTeo.endpoint]);
		expect(sent.map((one) => one.endpoint)).not.toContain(toMira.endpoint);
	});

	/**
	 * What Mira gets of a slot she may see, posted (or opened) after `restricted` slots she may
	 * not: her feed and the messages to her browser. Bob and Sam, in every audience, have browsers
	 * too, so the earlier slots do ring somebody.
	 */
	async function miraAfter(restricted: number, event: 'posted' | 'opened') {
		resetRateLimits();
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const sam = insertUser(db, { displayName: 'Sam' }, NOW);
		addFriendship(db, ana.id, sam.id, NOW);
		addFriendship(db, bob.id, sam.id, NOW);
		const toMira = insertSubscription(db, mira, {}, NOW).endpoint;
		for (const person of [ana, bob, sam]) insertSubscription(db, person, {}, NOW);
		const { sender, sent } = fakeSender();
		const call = event === 'opened' ? { claimedBy: bob.id, openedAt: NOW } : {};
		for (let i = 0; i < restricted; i++) {
			const audience = event === 'opened' ? except(mira) : only(bob, sam);
			const slot = insertSlot(
				db,
				ana.id,
				{ startsAt: NOW + (i + 1) * HOUR, audience, ...call },
				NOW
			);
			if (event === 'opened') await announceOpened(db, sender, slot.id, bob.id, NOW);
			else await announcePosted(db, sender, slot.id, NOW);
		}
		expect(sent.length > 0).toBe(restricted > 0);
		const seen = insertSlot(db, ana.id, { startsAt: NOW + 10 * HOUR, ...call }, NOW);
		if (event === 'opened') await announceOpened(db, sender, seen.id, bob.id, NOW);
		else await announcePosted(db, sender, seen.id, NOW);
		return {
			feed: listFeed(db, mira.id, NOW).map((row) => row.view),
			rung: sent.filter((one) => one.endpoint === toMira).map((one) => one.payload.body)
		};
	}

	it('slots a friend is left out of take nothing from what rings them about the ones they see', async () => {
		const posted = await miraAfter(0, 'posted');
		expect(posted.rung).toHaveLength(1);
		for (const restricted of [1, 2, 5]) {
			expect(await miraAfter(restricted, 'posted')).toEqual(posted);
		}
		const opened = await miraAfter(0, 'opened');
		expect(opened.rung).toHaveLength(1);
		for (const restricted of [1, 3, 5]) {
			expect(await miraAfter(restricted, 'opened')).toEqual(opened);
		}
	});

	it('a shared link draws a card only for a slot for all friends', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const all = insertSlot(db, ana.id, { note: 'walk' }, NOW);
		const onlyBob = insertSlot(db, ana.id, { note: 'walk', audience: only(bob) }, NOW);
		const notMira = insertSlot(db, ana.id, { note: 'walk', audience: except(mira) }, NOW);
		expect(sharePreview(db, all.id, ana.id, NOW)).not.toBeNull();
		expect(sharePreview(db, onlyBob.id, ana.id, NOW)).toBeNull();
		expect(sharePreview(db, notMira.id, ana.id, NOW)).toBeNull();
	});

	it('the list goes with its slot and with its person', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const ended = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR, audience: only(bob) },
			NOW - 3 * HOUR
		);
		const live = insertSlot(db, ana.id, { audience: only(bob, mira) }, NOW);
		cleanUp(db, NOW);
		expect(named(db, ended.id)).toEqual([]);
		db.delete(users).where(eq(users.id, mira.id)).run();
		expect(named(db, live.id)).toEqual([bob.id]);
		expect(db.get<{ n: number }>(sql`select count(*) as n from slot_audience`).n).toBe(1);
	});
});
