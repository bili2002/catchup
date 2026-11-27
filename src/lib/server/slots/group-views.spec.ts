// What each person sees of a catch-up that was opened to mutual friends. The views of a call
// between two people are in views.spec.ts.

import { eq, or } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, users, type Slot, type User } from '#lib/server/db/schema.ts';
import { addFriendship, removeFriendship } from '#lib/server/friends/index.ts';
import {
	cancelSlot,
	claimSlot,
	closeToMutuals,
	getSlotForViewer,
	GROUP_MAX_PEOPLE,
	joinSlot,
	leaveSlot,
	listFeed,
	openToMutuals,
	releaseSlot
} from '#lib/server/slots/index.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);

// Names with a space in them: no random id can contain one, so "does not contain" means it.
const ANA = 'Ana Owner';
const BOB = 'Bob Claimer';
const MIRA = 'Mira Joiner';
const TEO = 'Teo Joiner';
const KIM = 'Kim Mutual';

/** What is stored for each of them. The notes are from before the phone number was the only detail. */
const STORED = {
	ana: { phone: '+15550100', reachNote: 'WhatsApp is best' },
	bob: { phone: '+15550101', reachNote: 'call the landline' },
	mira: { phone: '+15550102', reachNote: 'text me first' },
	teo: { phone: '+15550103', reachNote: 'evenings only' }
};
/** What a friend on the same call gets of it: the number. A stored note is never sent on. */
const onCall = (stored: { phone: string }) => ({ phone: stored.phone, reachNote: null });
const CONTACT = {
	ana: onCall(STORED.ana),
	bob: onCall(STORED.bob),
	mira: onCall(STORED.mira),
	teo: onCall(STORED.teo)
};
const SECRETS = Object.values(STORED).flatMap((contact) => [contact.phone, contact.reachNote]);

/**
 * Ana (the owner) and Bob (the claimer) are friends. Mira, Teo and Kim are friends with both of
 * them: their mutual friends. Mira and Teo do NOT know each other; Kim knows Mira and not Teo.
 * Of the two "only" people each knows just the one. Niko knows nobody.
 */
function people(db: Db) {
	const person = (displayName: string, contact?: { phone: string; reachNote: string }) =>
		insertUser(db, { displayName, ...contact }, NOW);
	const ana = person(ANA, STORED.ana);
	const bob = person(BOB, STORED.bob);
	const mira = person(MIRA, STORED.mira);
	const teo = person(TEO, STORED.teo);
	const kim = person(KIM);
	const onlyAnas = person('Friend of Ana only');
	const onlyBobs = person('Friend of Bob only');
	const niko = person('Niko Nobody');
	addFriendship(db, ana.id, bob.id, NOW);
	for (const mutual of [mira, teo, kim]) {
		addFriendship(db, mutual.id, ana.id, NOW);
		addFriendship(db, mutual.id, bob.id, NOW);
	}
	addFriendship(db, kim.id, mira.id, NOW);
	addFriendship(db, onlyAnas.id, ana.id, NOW);
	addFriendship(db, onlyBobs.id, bob.id, NOW);
	return { ana, bob, mira, teo, kim, onlyAnas, onlyBobs, niko };
}

/** The part of a slot every viewer gets. */
function core(slot: Slot) {
	return { id: slot.id, ownerName: ANA, startsAt: slot.startsAt, endsAt: slot.endsAt, note: null };
}

/** The slot in `viewer`'s feed (`null` when it is not there) and on its page. */
function seenBy(db: Db, slot: Slot, viewer: User, now: number = NOW) {
	const feed = listFeed(db, viewer.id, now);
	expect(feed.length).toBeLessThanOrEqual(1);
	return { feed: feed[0] ?? null, page: getSlotForViewer(db, slot.id, viewer.id, now) };
}

function expectNoneOf(value: unknown, absent: string[]) {
	const text = JSON.stringify(value);
	for (const one of absent) expect(text, one).not.toContain(one);
}

describe('an opened catch-up with two joiners', () => {
	/** Ana's slot, claimed by Bob, opened, joined by Mira and then Teo. */
	function joinedByTwo(db: Db) {
		const everyone = people(db);
		const { ana, bob, mira, teo } = everyone;
		const slot = insertSlot(db, ana.id, {}, NOW);
		claimSlot(db, slot.id, bob.id, NOW + 1);
		openToMutuals(db, slot.id, bob.id, NOW + 2);
		joinSlot(db, slot.id, mira.id, NOW + 3);
		joinSlot(db, slot.id, teo.id, NOW + 4);
		return { ...everyone, slot };
	}

	it('shows the owner who claimed and who joined, each with how to reach them', () => {
		const db = createTestDb();
		const { ana, slot } = joinedByTwo(db);

		expect(seenBy(db, slot, ana)).toEqual({
			feed: {
				...core(slot),
				view: 'mine-claimed',
				claimerName: BOB,
				opened: true,
				others: [{ name: MIRA }, { name: TEO }]
			},
			page: {
				...core(slot),
				view: 'mine-claimed',
				claimerName: BOB,
				contact: CONTACT.bob,
				opened: true,
				others: [
					{ name: MIRA, contact: CONTACT.mira },
					{ name: TEO, contact: CONTACT.teo }
				]
			}
		});
	});

	it('shows the claimer the owner’s details and the joiners', () => {
		const db = createTestDb();
		const { bob, slot } = joinedByTwo(db);

		expect(seenBy(db, slot, bob)).toEqual({
			feed: {
				...core(slot),
				view: 'claimed-by-me',
				opened: true,
				others: [{ name: MIRA }, { name: TEO }]
			},
			page: {
				...core(slot),
				view: 'claimed-by-me',
				contact: CONTACT.ana,
				opened: true,
				others: [
					{ name: MIRA, contact: CONTACT.mira },
					{ name: TEO, contact: CONTACT.teo }
				]
			}
		});
	});

	it('shows a joiner every name on the call, and contact details only of their own friends', () => {
		const db = createTestDb();
		const { mira, teo, slot } = joinedByTwo(db);

		const mirasView = seenBy(db, slot, mira);
		expect(mirasView).toEqual({
			feed: { ...core(slot), view: 'joined', claimerName: BOB, others: [{ name: TEO }] },
			page: {
				...core(slot),
				view: 'joined',
				claimerName: BOB,
				contact: CONTACT.ana,
				claimerContact: CONTACT.bob,
				// Teo is on the call with her, and a stranger: a name, and no way to reach him.
				others: [{ name: TEO, contact: null }]
			}
		});
		expectNoneOf(mirasView, [CONTACT.teo.phone, STORED.teo.reachNote, teo.id]);

		const teosView = seenBy(db, slot, teo);
		expect(teosView.page).toMatchObject({
			view: 'joined',
			others: [{ name: MIRA, contact: null }]
		});
		expectNoneOf(teosView, [CONTACT.mira.phone, STORED.mira.reachNote, mira.id]);
	});

	it('shows a mutual friend who has not joined the claimer, the joiners they know, and a number for the rest', () => {
		const db = createTestDb();
		const { kim, teo, slot } = joinedByTwo(db);

		const joinable = {
			...core(slot),
			view: 'joinable',
			claimerName: BOB,
			others: [{ name: MIRA }],
			moreCount: 1
		};
		const kimsView = seenBy(db, slot, kim);
		// The page gives them nothing the feed does not: they are not on the call.
		expect(kimsView).toEqual({ feed: joinable, page: joinable });
		expectNoneOf(kimsView, [TEO, teo.id, ...SECRETS]);
	});

	it('tells a mutual friend who knows none of the joiners only how many there are', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, slot } = joinedByTwo(db);
		const newcomer = insertUser(db, { displayName: 'Lea Mutual' }, NOW);
		addFriendship(db, newcomer.id, ana.id, NOW);
		addFriendship(db, newcomer.id, bob.id, NOW);

		const seen = seenBy(db, slot, newcomer);

		expect(seen.page).toEqual({
			...core(slot),
			view: 'joinable',
			claimerName: BOB,
			others: [],
			moreCount: 2
		});
		expect(seen.feed).toEqual(seen.page);
		expectNoneOf(seen, [MIRA, TEO, mira.id, teo.id, ...SECRETS]);
	});

	it('shows a friend of the owner only "taken" and no name, and a friend of the claimer only nothing', () => {
		const db = createTestDb();
		const { bob, mira, teo, onlyAnas, onlyBobs, niko, slot } = joinedByTwo(db);

		const taken = { ...core(slot), view: 'taken' };
		const seen = seenBy(db, slot, onlyAnas);
		expect(seen).toEqual({ feed: taken, page: taken });
		expectNoneOf(seen, [BOB, MIRA, TEO, bob.id, mira.id, teo.id, ...SECRETS]);

		for (const stranger of [onlyBobs, niko]) {
			expect(seenBy(db, slot, stranger)).toEqual({ feed: null, page: null });
		}
	});

	it('never carries a phone number or reach note in the feed, whoever is looking', () => {
		const db = createTestDb();
		const { slot, ...everyone } = joinedByTwo(db);

		for (const viewer of Object.values(everyone)) {
			expectNoneOf(listFeed(db, viewer.id, NOW), SECRETS);
		}
		// The page does carry them, for the people on the call: the feed is not just empty.
		expect(JSON.stringify(getSlotForViewer(db, slot.id, everyone.ana.id, NOW))).toContain(
			CONTACT.bob.phone
		);
	});

	it('after the owner cancels, is "cancelled" to the claimer and the joiners until its end, and gone for everyone else', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, kim, onlyAnas, onlyBobs, niko, slot } = joinedByTwo(db);
		expect(cancelSlot(db, slot.id, ana.id, NOW + 9)).toEqual({
			ok: true,
			value: { previousClaimerId: bob.id, joinerIds: [mira.id, teo.id] }
		});

		const cancelled = { ...core(slot), view: 'cancelled-on-me' };
		for (const wasOnIt of [bob, mira, teo]) {
			for (const at of [NOW + 9, slot.endsAt - 1]) {
				expect(seenBy(db, slot, wasOnIt, at)).toEqual({ feed: cancelled, page: cancelled });
			}
			expect(seenBy(db, slot, wasOnIt, slot.endsAt)).toEqual({ feed: null, page: null });
		}
		for (const other of [ana, kim, onlyAnas, onlyBobs, niko]) {
			expect(seenBy(db, slot, other, NOW + 9)).toEqual({ feed: null, page: null });
		}
	});

	it('is gone for everyone, the people on the call included, from the moment it ends', () => {
		const db = createTestDb();
		const { slot, ...everyone } = joinedByTwo(db);
		const { ana, bob, mira, teo, kim, onlyAnas } = everyone;

		for (const viewer of [ana, bob, mira, teo, kim, onlyAnas]) {
			expect(seenBy(db, slot, viewer, slot.endsAt - 1).page).not.toBe(null);
		}
		for (const viewer of Object.values(everyone)) {
			expect(seenBy(db, slot, viewer, slot.endsAt)).toEqual({ feed: null, page: null });
		}
	});

	it('shows someone who left, or was taken off it, what anyone else in their place would see', () => {
		const db = createTestDb();
		const { ana, mira, teo, slot } = joinedByTwo(db);

		leaveSlot(db, slot.id, mira.id, NOW + 5);
		// Mira is still a friend of both: she may join again. She does not know Teo.
		expect(seenBy(db, slot, mira).page).toEqual({
			...core(slot),
			view: 'joinable',
			claimerName: BOB,
			others: [],
			moreCount: 1
		});

		// Teo and Ana stop being friends: his seat goes, and so does the slot, for him.
		removeFriendship(db, teo.id, ana.id, NOW + 6);
		expect(seenBy(db, slot, teo)).toEqual({ feed: null, page: null });
		expect(seenBy(db, slot, ana).page).toMatchObject({ opened: true, others: [] });
	});

	it('keeps a joiner who is no longer the claimer’s friend on the call, without the claimer’s details', () => {
		const db = createTestDb();
		const { bob, mira, slot } = joinedByTwo(db);
		removeFriendship(db, mira.id, bob.id, NOW + 5);

		const seen = seenBy(db, slot, mira);

		expect(seen.page).toMatchObject({
			view: 'joined',
			claimerName: BOB,
			contact: CONTACT.ana,
			claimerContact: null
		});
		expectNoneOf(seen, [CONTACT.bob.phone, STORED.bob.reachNote]);
		// And the claimer still sees her name, and no longer her details.
		expect(seenBy(db, slot, bob).page).toMatchObject({
			others: [
				{ name: MIRA, contact: null },
				{ name: TEO, contact: CONTACT.teo }
			]
		});
	});

	it('shows a joiner nothing once the owner is no longer their friend, however that came about', () => {
		const db = createTestDb();
		const { mira, slot } = joinedByTwo(db);
		// The friendship rows go without `removeFriendship`, which would have taken her seat.
		db.delete(friendships)
			.where(or(eq(friendships.userA, mira.id), eq(friendships.userB, mira.id)))
			.run();

		expect(seenBy(db, slot, mira)).toEqual({ feed: null, page: null });
	});

	it('is plain "taken" to a joiner when the claimer’s account is gone', () => {
		const db = createTestDb();
		const { ana, bob, mira, slot } = joinedByTwo(db);
		db.delete(users).where(eq(users.id, bob.id)).run();

		const taken = { ...core(slot), view: 'taken' };
		expect(seenBy(db, slot, mira)).toEqual({ feed: taken, page: taken });
		expect(seenBy(db, slot, ana)).toEqual({ feed: null, page: null });
	});
});

describe('a claimer who took over from the one who gave it back', () => {
	it('gets the owner’s details, and a joiner who is a stranger gets a name and nothing else of them', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, kim } = people(db);
		// Teo joined first, then Mira. They do not know each other.
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [teo.id, mira.id] }, NOW);
		expect(releaseSlot(db, slot.id, bob.id, NOW + 5)).toMatchObject({
			value: { promotedId: teo.id }
		});

		const teosView = seenBy(db, slot, teo);
		expect(teosView).toEqual({
			feed: { ...core(slot), view: 'claimed-by-me', opened: true, others: [{ name: MIRA }] },
			page: {
				...core(slot),
				view: 'claimed-by-me',
				contact: CONTACT.ana,
				opened: true,
				others: [{ name: MIRA, contact: null }]
			}
		});
		expectNoneOf(teosView, [CONTACT.mira.phone, STORED.mira.reachNote]);

		const mirasView = seenBy(db, slot, mira);
		expect(mirasView.page).toEqual({
			...core(slot),
			view: 'joined',
			claimerName: TEO,
			contact: CONTACT.ana,
			claimerContact: null,
			others: []
		});
		expectNoneOf(mirasView, [CONTACT.teo.phone, STORED.teo.reachNote, BOB]);

		expect(seenBy(db, slot, ana).page).toEqual({
			...core(slot),
			view: 'mine-claimed',
			claimerName: TEO,
			contact: CONTACT.teo,
			opened: true,
			others: [{ name: MIRA, contact: CONTACT.mira }]
		});

		// The mutual friends are now those of Ana and Teo. Bob is one, and knows Mira; Kim does
		// not know Teo, so to her it is a friend's slot somebody has.
		expect(seenBy(db, slot, bob).page).toEqual({
			...core(slot),
			view: 'joinable',
			claimerName: TEO,
			others: [{ name: MIRA }],
			moreCount: 0
		});
		expect(seenBy(db, slot, kim).page).toEqual({ ...core(slot), view: 'taken' });
	});
});

describe('an opened catch-up nobody has joined', () => {
	it('is joinable to mutual friends, and tells the two on it nothing but that it is opened', () => {
		const db = createTestDb();
		const { ana, bob, mira, onlyAnas } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		openToMutuals(db, slot.id, ana.id, NOW + 1);

		expect(seenBy(db, slot, ana).feed).toEqual({
			...core(slot),
			view: 'mine-claimed',
			claimerName: BOB,
			opened: true,
			others: []
		});
		expect(seenBy(db, slot, bob).feed).toEqual({
			...core(slot),
			view: 'claimed-by-me',
			opened: true,
			others: []
		});
		expect(seenBy(db, slot, mira).page).toEqual({
			...core(slot),
			view: 'joinable',
			claimerName: BOB,
			others: [],
			moreCount: 0
		});
		expect(seenBy(db, slot, onlyAnas).page).toEqual({ ...core(slot), view: 'taken' });
	});

	it('is, once closed again, exactly what it was before it was opened, to everyone', () => {
		const db = createTestDb();
		const everyone = people(db);
		const { ana, bob } = everyone;
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const views = () => Object.values(everyone).map((viewer) => seenBy(db, slot, viewer));
		const before = views();

		openToMutuals(db, slot.id, bob.id, NOW + 1);
		expect(views()).not.toEqual(before);
		closeToMutuals(db, slot.id, ana.id, NOW + 2);

		expect(views()).toEqual(before);
		expect(JSON.stringify(views())).toBe(JSON.stringify(before));
	});
});

describe('a friend of the owner who is not a mutual friend', () => {
	it('gets the very same "taken", to the byte, whether the call is for two, opened, joined or full', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, kim, onlyAnas } = people(db);
		const lea = insertUser(db, { displayName: 'Lea Mutual' }, NOW);
		addFriendship(db, lea.id, ana.id, NOW);
		addFriendship(db, lea.id, bob.id, NOW);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id }, NOW);
		const seen = new Set<string>();
		const look = () => seen.add(JSON.stringify(seenBy(db, slot, onlyAnas)));

		look();
		openToMutuals(db, slot.id, ana.id, NOW + 1);
		look();
		joinSlot(db, slot.id, mira.id, NOW + 2);
		look();
		for (const joiner of [teo, kim, lea]) joinSlot(db, slot.id, joiner.id, NOW + 3);
		look();

		const taken = { ...core(slot), view: 'taken' };
		expect([...seen]).toEqual([JSON.stringify({ feed: taken, page: taken })]);
	});
});

describe('a full catch-up', () => {
	it('is plain "taken" to a mutual friend who is not on it, as to any other friend of the owner', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, kim, onlyAnas } = people(db);
		const lea = insertUser(db, { displayName: 'Lea Mutual' }, NOW);
		const late = insertUser(db, { displayName: 'Late Mutual' }, NOW);
		for (const mutual of [lea, late]) {
			addFriendship(db, mutual.id, ana.id, NOW);
			addFriendship(db, mutual.id, bob.id, NOW);
			// Late knows everyone on it, and is still told nobody's name.
			for (const joiner of [mira, teo, kim]) addFriendship(db, mutual.id, joiner.id, NOW);
		}
		addFriendship(db, late.id, lea.id, NOW);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, openedAt: NOW }, NOW);
		for (const joiner of [mira, teo, kim]) joinSlot(db, slot.id, joiner.id, NOW + 1);
		expect(seenBy(db, slot, late).page).toMatchObject({ view: 'joinable', moreCount: 0 });

		expect(joinSlot(db, slot.id, lea.id, NOW + 2).ok).toBe(true);

		const lateSees = seenBy(db, slot, late);
		const taken = { ...core(slot), view: 'taken' };
		expect(lateSees).toEqual({ feed: taken, page: taken });
		expect(JSON.stringify(lateSees)).toBe(JSON.stringify(seenBy(db, slot, onlyAnas)));
		expectNoneOf(lateSees, [BOB, MIRA, TEO, KIM, 'Lea Mutual']);
		// The people on it see all of it, as before.
		expect(seenBy(db, slot, ana).feed).toMatchObject({ opened: true });
		expect((seenBy(db, slot, ana).feed as { others: unknown[] }).others).toHaveLength(
			GROUP_MAX_PEOPLE - 2
		);

		// A seat given up makes it joinable again.
		leaveSlot(db, slot.id, kim.id, NOW + 3);
		expect(seenBy(db, slot, late).page).toMatchObject({ view: 'joinable' });
	});
});

describe('the fields of each view of an opened catch-up', () => {
	it('are exactly these, in the feed and on the slot page', () => {
		const db = createTestDb();
		const { ana, bob, mira, teo, kim } = people(db);
		const slot = insertSlot(db, ana.id, { claimedBy: bob.id, joiners: [mira.id, teo.id] }, NOW);
		const keys = (value: object | null) => Object.keys(value ?? {}).sort();

		const joined = seenBy(db, slot, mira);
		expect(keys(joined.feed)).toEqual([
			'claimerName',
			'endsAt',
			'id',
			'note',
			'others',
			'ownerName',
			'startsAt',
			'view'
		]);
		expect(keys(joined.page)).toEqual([
			'claimerContact',
			'claimerName',
			'contact',
			'endsAt',
			'id',
			'note',
			'others',
			'ownerName',
			'startsAt',
			'view'
		]);

		const joinable = seenBy(db, slot, kim);
		for (const where of [joinable.feed, joinable.page]) {
			expect(keys(where)).toEqual([
				'claimerName',
				'endsAt',
				'id',
				'moreCount',
				'note',
				'others',
				'ownerName',
				'startsAt',
				'view'
			]);
		}

		// The people in `others`: a name in the feed and for someone not on the call; a name and
		// a contact on the page of someone who is.
		const others = (value: object | null) => (value as { others: object[] }).others;
		for (const viewer of [ana, bob, mira]) {
			const seen = seenBy(db, slot, viewer);
			for (const person of others(seen.feed)) expect(keys(person)).toEqual(['name']);
			for (const person of others(seen.page)) expect(keys(person)).toEqual(['contact', 'name']);
		}
		for (const person of others(joinable.page)) expect(keys(person)).toEqual(['name']);
	});
});
