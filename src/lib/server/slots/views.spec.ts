import { eq, or } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, users, type Slot } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends, removeFriendship } from '#lib/server/friends/index.ts';
import {
	cancelSlot,
	claimSlot,
	getSlotForViewer,
	listFeed,
	releaseSlot
} from '#lib/server/slots/index.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;

const ANA_PHONE = '+15550100';
const ANA_NOTE = 'WhatsApp is best';
const BOB_PHONE = '+15550101';
const BOB_NOTE = 'call the landline';

/**
 * Ana is friends with Bob, Mira and Teo; Bob and Mira are friends too. Niko knows nobody.
 * Ana and Bob have a phone number, and a reach note stored from before the number was the only
 * contact detail: no view carries that note any more.
 */
function people(db: Db) {
	const ana = insertUser(db, { displayName: 'Ana', phone: ANA_PHONE, reachNote: ANA_NOTE }, NOW);
	const bob = insertUser(db, { displayName: 'Bob', phone: BOB_PHONE, reachNote: BOB_NOTE }, NOW);
	const mira = insertUser(db, { displayName: 'Mira' }, NOW);
	const teo = insertUser(db, { displayName: 'Teo' }, NOW);
	const niko = insertUser(db, { displayName: 'Niko' }, NOW);
	addFriendship(db, ana.id, bob.id, NOW);
	addFriendship(db, ana.id, mira.id, NOW);
	addFriendship(db, ana.id, teo.id, NOW);
	addFriendship(db, bob.id, mira.id, NOW);
	return { ana, bob, mira, teo, niko };
}

/** What the two people of a call that was never opened get beside the rest: nobody joined. */
const alone = { opened: false, others: [] };

/** The part of a slot every viewer gets. */
function core(slot: Slot, ownerName: string) {
	return {
		id: slot.id,
		ownerName,
		startsAt: slot.startsAt,
		endsAt: slot.endsAt,
		note: slot.note
	};
}

describe('listFeed', () => {
	it('shows my own and my friends’ open and claimed slots, earliest start first', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		const later = insertSlot(db, ana.id, { startsAt: NOW + 5 * HOUR, note: 'after dinner' }, NOW);
		const bobs = insertSlot(db, bob.id, { startsAt: NOW + 3 * HOUR }, NOW);
		const underway = insertSlot(db, mira.id, { startsAt: NOW - HOUR, endsAt: NOW + HOUR }, NOW);
		const held = insertSlot(db, teo.id, { startsAt: NOW + 2 * HOUR, claimedBy: ana.id }, NOW);
		const gone = insertSlot(db, mira.id, { startsAt: NOW + 4 * HOUR, claimedBy: bob.id }, NOW);

		expect(listFeed(db, ana.id, NOW)).toEqual([
			{ ...core(underway, 'Mira'), view: 'open' },
			{ ...core(held, 'Teo'), view: 'claimed-by-me', ...alone },
			{ ...core(bobs, 'Bob'), view: 'open' },
			{ ...core(gone, 'Mira'), view: 'taken' },
			{ ...core(later, 'Ana'), note: 'after dinner', view: 'mine-open' }
		]);
	});

	it('lists slots that start at the same moment in a fixed order, by id', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo } = people(db);
		// Six, so that the order they were stored in is almost never the order of their ids.
		const sameStart = [ana, bob, mira, teo, bob, mira].map((owner) =>
			insertSlot(db, owner.id, { startsAt: NOW + 2 * HOUR }, NOW)
		);
		const earlier = insertSlot(db, bob.id, { startsAt: NOW + HOUR }, NOW);

		const ids = listFeed(db, ana.id, NOW).map((row) => row.id);

		expect(ids).toEqual([earlier.id, ...sameStart.map((slot) => slot.id).sort()]);
		expect(listFeed(db, ana.id, NOW).map((row) => row.id)).toEqual(ids);
	});

	it('shows nothing from people who are not my friends, and nothing of mine to them', () => {
		const db = createTestDb();
		const { ana, bob, teo, niko } = people(db);
		// Every slot has its own start: the feed is ordered by start, and the lists below by it.
		const anas = insertSlot(db, ana.id, { startsAt: NOW + HOUR }, NOW);
		const teos = insertSlot(db, teo.id, { startsAt: NOW + 2 * HOUR }, NOW);
		const taken = insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, claimedBy: bob.id }, NOW);
		const nikos = insertSlot(db, niko.id, { startsAt: NOW + 4 * HOUR }, NOW);

		// A stranger sees only their own slot.
		expect(listFeed(db, niko.id, NOW)).toEqual([{ ...core(nikos, 'Niko'), view: 'mine-open' }]);
		expect(listFeed(db, ana.id, NOW).map((row) => row.id)).not.toContain(nikos.id);
		// A friend of a friend is a stranger: Bob knows Ana, Ana knows Teo, Bob does not know Teo.
		expect(listFeed(db, bob.id, NOW).map((row) => row.id)).toEqual([anas.id, taken.id]);
		expect(listFeed(db, teo.id, NOW).map((row) => row.id)).toEqual([anas.id, teos.id, taken.id]);
	});

	it('hides slots at once in both directions when two people stop being friends', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const anas = insertSlot(db, ana.id, {}, NOW);
		const bobs = insertSlot(db, bob.id, { startsAt: NOW + 3 * HOUR }, NOW);
		const cancelledOnBob = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 5 * HOUR, status: 'cancelled', claimedBy: bob.id },
			NOW
		);
		expect(listFeed(db, bob.id, NOW).map((row) => row.id)).toEqual([
			anas.id,
			bobs.id,
			cancelledOnBob.id
		]);
		expect(listFeed(db, ana.id, NOW).map((row) => row.id)).toEqual([anas.id, bobs.id]);

		removeFriendship(db, ana.id, bob.id, NOW);

		expect(listFeed(db, bob.id, NOW).map((row) => row.id)).toEqual([bobs.id]);
		expect(listFeed(db, ana.id, NOW).map((row) => row.id)).toEqual([anas.id]);
		for (const slot of [anas, cancelledOnBob]) {
			expect(getSlotForViewer(db, slot.id, bob.id, NOW)).toBe(null);
		}
		expect(getSlotForViewer(db, bobs.id, ana.id, NOW)).toBe(null);
	});

	it('names the claimer to the owner only; other friends see "taken" and nothing else', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW);

		expect(listFeed(db, ana.id, NOW)).toEqual([
			{ ...core(slot, 'Ana'), view: 'mine-claimed', claimerName: 'Bob', ...alone }
		]);
		expect(listFeed(db, bob.id, NOW)).toEqual([
			{ ...core(slot, 'Ana'), view: 'claimed-by-me', ...alone }
		]);

		const third = listFeed(db, mira.id, NOW);
		expect(third).toEqual([{ ...core(slot, 'Ana'), view: 'taken' }]);
		expect(JSON.stringify(third)).not.toContain('Bob');
		expect(JSON.stringify(third)).not.toContain(bob.id);
	});

	it('never carries a phone number or reach note, whoever is looking', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		insertSlot(db, bob.id, { startsAt: NOW + 3 * HOUR, claimedBy: ana.id }, NOW);

		for (const viewer of [ana, bob, mira]) {
			const feed = JSON.stringify(listFeed(db, viewer.id, NOW));
			for (const secret of [ANA_PHONE, ANA_NOTE, BOB_PHONE, BOB_NOTE]) {
				expect(feed).not.toContain(secret);
			}
		}
	});

	it('tells the owner who gave a slot back, until the next claim; friends just see it open', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW);
		releaseSlot(db, slot.id, bob.id, NOW);

		expect(listFeed(db, ana.id, NOW)).toEqual([
			{ ...core(slot, 'Ana'), view: 'mine-released', releaserName: 'Bob' }
		]);
		expect(listFeed(db, mira.id, NOW)).toEqual([{ ...core(slot, 'Ana'), view: 'open' }]);
		expect(listFeed(db, bob.id, NOW)).toEqual([{ ...core(slot, 'Ana'), view: 'open' }]);

		claimSlot(db, slot.id, mira.id, NOW);

		const mine = listFeed(db, ana.id, NOW);
		expect(mine).toEqual([
			{ ...core(slot, 'Ana'), view: 'mine-claimed', claimerName: 'Mira', ...alone }
		]);
		expect(JSON.stringify(mine)).not.toContain('Bob');
	});

	it('stops naming whoever gave a slot back once they are no longer my friend', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { releasedBy: bob.id }, NOW);
		expect(listFeed(db, ana.id, NOW)[0].view).toBe('mine-released');

		removeFriendship(db, ana.id, bob.id, NOW);

		expect(listFeed(db, ana.id, NOW)).toEqual([{ ...core(slot, 'Ana'), view: 'mine-open' }]);
		expect(getSlotForViewer(db, slot.id, ana.id, NOW)).toEqual({
			...core(slot, 'Ana'),
			view: 'mine-open'
		});
	});

	it('shows a slot cancelled while claimed to its former claimer only, until it would have ended', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW);
		cancelSlot(db, slot.id, ana.id, NOW);
		const cancelledOnBob = { ...core(slot, 'Ana'), view: 'cancelled-on-me' };

		expect(listFeed(db, bob.id, NOW)).toEqual([cancelledOnBob]);
		expect(getSlotForViewer(db, slot.id, bob.id, NOW)).toEqual(cancelledOnBob);
		expect(listFeed(db, bob.id, slot.endsAt - 1)).toEqual([cancelledOnBob]);
		for (const other of [ana, mira]) {
			expect(listFeed(db, other.id, NOW)).toEqual([]);
			expect(getSlotForViewer(db, slot.id, other.id, NOW)).toBe(null);
		}

		expect(listFeed(db, bob.id, slot.endsAt)).toEqual([]);
		expect(getSlotForViewer(db, slot.id, bob.id, slot.endsAt)).toBe(null);
	});

	it('never shows a slot that was cancelled while open, or one that has ended, to anyone', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		const past = { startsAt: NOW - HOUR, endsAt: NOW };
		const hidden = [
			insertSlot(db, ana.id, { status: 'cancelled' }, NOW),
			insertSlot(db, ana.id, past, NOW),
			insertSlot(db, ana.id, { ...past, releasedBy: bob.id }, NOW),
			insertSlot(db, ana.id, { ...past, claimedBy: bob.id }, NOW),
			insertSlot(db, ana.id, { ...past, status: 'cancelled', claimedBy: bob.id }, NOW)
		];

		for (const viewer of [ana, bob, mira, niko]) {
			expect(listFeed(db, viewer.id, NOW)).toEqual([]);
			for (const slot of hidden) {
				expect(getSlotForViewer(db, slot.id, viewer.id, NOW)).toBe(null);
			}
		}
	});

	it('drops a slot for everyone, the owner included, at the moment it ends', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const open = insertSlot(db, ana.id, {}, NOW);
		const claimed = insertSlot(db, ana.id, { startsAt: open.startsAt, claimedBy: bob.id }, NOW);

		for (const viewer of [ana, bob, mira]) {
			expect(listFeed(db, viewer.id, open.endsAt - 1)).toHaveLength(2);
			expect(listFeed(db, viewer.id, open.endsAt)).toEqual([]);
			for (const slot of [open, claimed]) {
				expect(getSlotForViewer(db, slot.id, viewer.id, slot.endsAt - 1)).not.toBe(null);
				expect(getSlotForViewer(db, slot.id, viewer.id, slot.endsAt)).toBe(null);
			}
		}
	});

	it('leaves out of the owner’s feed a claimed slot whose claimer no longer exists', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		db.delete(users).where(eq(users.id, bob.id)).run();

		expect(listFeed(db, ana.id, NOW)).toEqual([]);
		expect(getSlotForViewer(db, slot.id, ana.id, NOW)).toBe(null);
		expect(listFeed(db, mira.id, NOW)).toEqual([{ ...core(slot, 'Ana'), view: 'taken' }]);
	});
});

describe('getSlotForViewer', () => {
	it('gives each friend of the owner the same view as the feed for an open slot', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, { note: 'walking the dog' }, NOW);

		expect(getSlotForViewer(db, slot.id, ana.id, NOW)).toEqual({
			...core(slot, 'Ana'),
			note: 'walking the dog',
			view: 'mine-open'
		});
		expect(getSlotForViewer(db, slot.id, bob.id, NOW)).toEqual({
			...core(slot, 'Ana'),
			view: 'open'
		});
	});

	it('gives a non-friend nothing, whatever the state, exactly as for a made-up id', () => {
		const db = createTestDb();
		const { ana, bob, niko } = people(db);
		const candidates = [
			insertSlot(db, ana.id, {}, NOW),
			insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, claimedBy: bob.id }, NOW),
			insertSlot(db, ana.id, { startsAt: NOW + 5 * HOUR, status: 'cancelled' }, NOW)
		];

		expect(getSlotForViewer(db, 'no-such-slot', niko.id, NOW)).toBe(null);
		for (const slot of candidates) {
			expect(getSlotForViewer(db, slot.id, niko.id, NOW)).toBe(null);
		}
	});

	it('passes contact details between the owner and the claimer of a claimed slot, and to nobody else', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW);

		expect(getSlotForViewer(db, slot.id, ana.id, NOW)).toEqual({
			...core(slot, 'Ana'),
			view: 'mine-claimed',
			claimerName: 'Bob',
			contact: { phone: BOB_PHONE, reachNote: null },
			...alone
		});
		expect(getSlotForViewer(db, slot.id, bob.id, NOW)).toEqual({
			...core(slot, 'Ana'),
			view: 'claimed-by-me',
			contact: { phone: ANA_PHONE, reachNote: null },
			...alone
		});
		// The notes are stored, and stay on the server.
		for (const viewer of [ana, bob]) {
			const seen = JSON.stringify(getSlotForViewer(db, slot.id, viewer.id, NOW));
			expect(seen).not.toContain(ANA_NOTE);
			expect(seen).not.toContain(BOB_NOTE);
		}

		const third = getSlotForViewer(db, slot.id, mira.id, NOW);
		expect(third).toEqual({ ...core(slot, 'Ana'), view: 'taken' });
		for (const secret of ['Bob', bob.id, BOB_PHONE, BOB_NOTE, ANA_PHONE, ANA_NOTE]) {
			expect(JSON.stringify(third)).not.toContain(secret);
		}
	});

	it('gives the owner no name or contact details for a claimer who is no longer a friend', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		expect(getSlotForViewer(db, slot.id, ana.id, NOW)).toMatchObject({ claimerName: 'Bob' });

		// The friendship row goes without `removeFriendship`, which would have reopened the slot.
		db.delete(friendships)
			.where(or(eq(friendships.userA, bob.id), eq(friendships.userB, bob.id)))
			.run();
		expect(areFriends(db, ana.id, bob.id)).toBe(false);

		const seen = [listFeed(db, ana.id, NOW), getSlotForViewer(db, slot.id, ana.id, NOW)];
		expect(seen).toEqual([[], null]);
		for (const secret of ['Bob', bob.id, BOB_PHONE, BOB_NOTE]) {
			expect(JSON.stringify(seen)).not.toContain(secret);
		}
		// Nor does the former friend keep the owner's details, and other friends still learn no name.
		expect(getSlotForViewer(db, slot.id, bob.id, NOW)).toBe(null);
		expect(getSlotForViewer(db, slot.id, mira.id, NOW)).toEqual({
			...core(slot, 'Ana'),
			view: 'taken'
		});
	});

	it('says so with nulls when the other party has left no contact details', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const slot = insertSlot(db, mira.id, { claimedBy: ana.id }, NOW);

		expect(getSlotForViewer(db, slot.id, ana.id, NOW)).toMatchObject({
			view: 'claimed-by-me',
			contact: { phone: null, reachNote: null }
		});
	});

	it('withholds contact details before a claim, after a release and after a cancel', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		const secrets = [ANA_PHONE, ANA_NOTE, BOB_PHONE, BOB_NOTE];
		const seenBy = (viewerId: string) => {
			const seen = getSlotForViewer(db, slot.id, viewerId, NOW);
			for (const secret of secrets) expect(JSON.stringify(seen)).not.toContain(secret);
			return seen;
		};

		expect(seenBy(bob.id)).toEqual({ ...core(slot, 'Ana'), view: 'open' });

		claimSlot(db, slot.id, bob.id, NOW);
		releaseSlot(db, slot.id, bob.id, NOW);
		expect(seenBy(ana.id)).toEqual({
			...core(slot, 'Ana'),
			view: 'mine-released',
			releaserName: 'Bob'
		});
		expect(seenBy(bob.id)).toEqual({ ...core(slot, 'Ana'), view: 'open' });

		claimSlot(db, slot.id, bob.id, NOW);
		cancelSlot(db, slot.id, ana.id, NOW);
		expect(seenBy(bob.id)).toEqual({ ...core(slot, 'Ana'), view: 'cancelled-on-me' });
		expect(seenBy(ana.id)).toBe(null);
	});
});

// A guard for the next person who adds a field: these lists are what each viewer's browser is
// sent for a call between two people. A field that turns up on a view it was not meant for fails
// here, by name, before the browser tests compare pages byte for byte.
describe('the fields of each view of a call between two people', () => {
	const CORE = ['endsAt', 'id', 'note', 'ownerName', 'startsAt', 'view'];
	const FIELDS = {
		'mine-open': { feed: CORE, page: CORE },
		open: { feed: CORE, page: CORE },
		'mine-claimed': {
			feed: [
				'claimerName',
				'endsAt',
				'id',
				'note',
				'opened',
				'others',
				'ownerName',
				'startsAt',
				'view'
			],
			page: [
				'claimerName',
				'contact',
				'endsAt',
				'id',
				'note',
				'opened',
				'others',
				'ownerName',
				'startsAt',
				'view'
			]
		},
		'claimed-by-me': {
			feed: ['endsAt', 'id', 'note', 'opened', 'others', 'ownerName', 'startsAt', 'view'],
			page: ['contact', 'endsAt', 'id', 'note', 'opened', 'others', 'ownerName', 'startsAt', 'view']
		},
		taken: { feed: CORE, page: CORE },
		'mine-released': {
			feed: ['endsAt', 'id', 'note', 'ownerName', 'releaserName', 'startsAt', 'view'],
			page: ['endsAt', 'id', 'note', 'ownerName', 'releaserName', 'startsAt', 'view']
		},
		'cancelled-on-me': { feed: CORE, page: CORE }
	};

	it('are exactly these, in the feed and on the slot page', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const open = insertSlot(db, ana.id, { note: 'walking the dog' }, NOW);
		const claimed = insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, claimedBy: bob.id }, NOW);
		const released = insertSlot(db, ana.id, { startsAt: NOW + 5 * HOUR, releasedBy: bob.id }, NOW);
		const cancelled = insertSlot(
			db,
			ana.id,
			{ startsAt: NOW + 7 * HOUR, status: 'cancelled', claimedBy: bob.id },
			NOW
		);
		const cases = [
			{ view: 'mine-open', slot: open, viewer: ana },
			{ view: 'open', slot: open, viewer: bob },
			{ view: 'mine-claimed', slot: claimed, viewer: ana },
			{ view: 'claimed-by-me', slot: claimed, viewer: bob },
			{ view: 'taken', slot: claimed, viewer: mira },
			{ view: 'mine-released', slot: released, viewer: ana },
			{ view: 'cancelled-on-me', slot: cancelled, viewer: bob }
		] as const;
		expect(cases.map((one) => one.view).sort()).toEqual(Object.keys(FIELDS).sort());

		for (const { view, slot, viewer } of cases) {
			const inFeed = listFeed(db, viewer.id, NOW).find((row) => row.id === slot.id);
			const onPage = getSlotForViewer(db, slot.id, viewer.id, NOW);

			expect(inFeed?.view, view).toBe(view);
			expect(onPage?.view, view).toBe(view);
			expect(Object.keys(inFeed ?? {}).sort(), `${view} in the feed`).toEqual(FIELDS[view].feed);
			expect(Object.keys(onPage ?? {}).sort(), `${view} on the page`).toEqual(FIELDS[view].page);
		}
	});

	it('hold nothing about a group on a call that was never opened: not opened, nobody else', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const claimed = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);

		for (const viewer of [ana, bob]) {
			const onPage = getSlotForViewer(db, claimed.id, viewer.id, NOW);
			expect(onPage).toMatchObject({ opened: false, others: [] });
			expect(Object.keys((onPage as { contact: object }).contact).sort()).toEqual([
				'phone',
				'reachNote'
			]);
			expect(listFeed(db, viewer.id, NOW)[0]).toMatchObject({ opened: false, others: [] });
		}
	});
});
