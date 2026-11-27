import { describe, expect, it } from 'vitest';
import { cleanUp } from '#lib/server/db/cleanup.ts';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { friendships, slots, users } from '#lib/server/db/schema.ts';
import { addFriendship, areFriends } from '#lib/server/friends/index.ts';
import { rotateInviteToken } from '#lib/server/friends/invites.ts';
import { formatTime } from '#lib/time.ts';
import {
	connectByShare,
	resolveShare,
	sharedJoinPath,
	sharedSlotId,
	sharePreview
} from '#lib/server/slots/share.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;
const PAGE = { kind: 'page' };

/** Ana is friends with Bob. Mira and Niko know nobody. */
function people(db: Db) {
	const ana = insertUser(db, { displayName: 'Ana', phone: '+15550100' }, NOW);
	const bob = insertUser(db, { displayName: 'Bob' }, NOW);
	const mira = insertUser(db, { displayName: 'Mira' }, NOW);
	const niko = insertUser(db, { displayName: 'Niko' }, NOW);
	addFriendship(db, ana.id, bob.id, NOW);
	return { ana, bob, mira, niko };
}

/**
 * One slot of Ana's in every state a shared link can find it in, and an id that was never a slot.
 * `live` is the one a friend would see; the last four are gone for everybody.
 */
function anasSlots(db: Db, ana: { id: string }, claimerId: string) {
	return {
		live: insertSlot(db, ana.id, { note: 'walking the dog' }, NOW),
		claimed: insertSlot(db, ana.id, { startsAt: NOW + 3 * HOUR, claimedBy: claimerId }, NOW),
		cancelled: insertSlot(db, ana.id, { startsAt: NOW + 5 * HOUR, status: 'cancelled' }, NOW),
		ended: insertSlot(db, ana.id, { startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR }, NOW),
		missing: { id: 'no-such-slot' }
	};
}

/** Every table a look could have written to, to show that it wrote nothing. */
function everything(db: Db) {
	return {
		users: db.select().from(users).all(),
		friendships: db.select().from(friendships).all(),
		slots: db.select().from(slots).all()
	};
}

describe('resolveShare', () => {
	it('sends a signed-out visitor with a current invite token to that link’s join screen', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		expect(resolveShare(db, slot.id, ana.inviteToken, null, NOW)).toEqual({
			kind: 'join',
			path: `/join/${ana.inviteToken}?next=%2Fslots%2F${slot.id}`
		});
	});

	it('offers a signed-in person who is not the sharer’s friend to connect, naming the sharer only', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const slot = insertSlot(db, ana.id, { note: 'walking the dog' }, NOW);

		expect(resolveShare(db, slot.id, ana.inviteToken, mira.id, NOW)).toEqual({
			kind: 'connect',
			sharerName: 'Ana'
		});
	});

	it('gives a friend of the owner, and the owner, the ordinary page', () => {
		const db = createTestDb();
		const { ana, bob } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		expect(resolveShare(db, slot.id, ana.inviteToken, bob.id, NOW)).toEqual(PAGE);
		expect(resolveShare(db, slot.id, ana.inviteToken, ana.id, NOW)).toEqual(PAGE);
	});

	it.each([
		['missing', null],
		['empty', ''],
		['mistyped', 'not-a-token'],
		['a person’s id, not their token', 'id']
	])('changes nothing for anybody when `via` is %s', (_, via) => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		const sent = via === 'id' ? ana.id : via;

		for (const viewerId of [null, mira.id, bob.id, ana.id]) {
			expect(resolveShare(db, slot.id, sent, viewerId, NOW)).toEqual(PAGE);
		}
	});

	it('stops honouring a link shared earlier once its owner gets a new invite link', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		const shared = ana.inviteToken;

		const replaced = rotateInviteToken(db, ana.id);

		expect(resolveShare(db, slot.id, shared, null, NOW)).toEqual(PAGE);
		expect(resolveShare(db, slot.id, shared, mira.id, NOW)).toEqual(PAGE);
		expect(resolveShare(db, slot.id, replaced, null, NOW)).toMatchObject({ kind: 'join' });
		expect(resolveShare(db, slot.id, replaced, mira.id, NOW)).toMatchObject({ kind: 'connect' });
	});

	it('answers the same for a slot that is live, claimed, cancelled, ended or was never there', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const states = anasSlots(db, ana, bob.id);

		for (const [state, slot] of Object.entries(states)) {
			expect(resolveShare(db, slot.id, ana.inviteToken, null, NOW), state).toEqual({
				kind: 'join',
				path: sharedJoinPath(ana.inviteToken, slot.id)
			});
			expect(resolveShare(db, slot.id, ana.inviteToken, mira.id, NOW), state).toEqual({
				kind: 'connect',
				sharerName: 'Ana'
			});
			// Bob is Ana's friend already: there is nothing to offer him, whatever became of the slot.
			expect(resolveShare(db, slot.id, ana.inviteToken, bob.id, NOW), state).toEqual(PAGE);
		}
	});

	it('answers the same after the hourly clean-up took the ended slot’s row away', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const ended = insertSlot(db, ana.id, { startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR }, NOW);
		const before = [null, mira.id].map((viewerId) =>
			resolveShare(db, ended.id, ana.inviteToken, viewerId, NOW)
		);

		expect(cleanUp(db, NOW).slots).toBe(1);

		expect(
			[null, mira.id].map((viewerId) => resolveShare(db, ended.id, ana.inviteToken, viewerId, NOW))
		).toEqual(before);
	});

	it('treats another person’s token as that person’s invitation, and tells nothing of the slot', () => {
		const db = createTestDb();
		const { ana, bob, mira, niko } = people(db);
		const states = anasSlots(db, ana, bob.id);

		// Niko's token on Ana's slots: the offer is Niko's, and the same whatever the slot is.
		for (const [state, slot] of Object.entries(states)) {
			expect(resolveShare(db, slot.id, niko.inviteToken, null, NOW), state).toEqual({
				kind: 'join',
				path: sharedJoinPath(niko.inviteToken, slot.id)
			});
			expect(resolveShare(db, slot.id, niko.inviteToken, mira.id, NOW), state).toEqual({
				kind: 'connect',
				sharerName: 'Niko'
			});
		}
		// Bob may see Ana's live slots anyway, so a stranger's token on them does not get in the way.
		// Nor does it for Ana herself: on her own slot a `via` is ignored.
		for (const slot of [states.live, states.claimed]) {
			expect(resolveShare(db, slot.id, niko.inviteToken, bob.id, NOW)).toEqual(PAGE);
			expect(resolveShare(db, slot.id, niko.inviteToken, ana.id, NOW)).toEqual(PAGE);
		}
	});

	it('offers nothing for the viewer’s own token, or for a friend’s token on someone else’s slot', () => {
		const db = createTestDb();
		const { ana, bob, mira } = people(db);
		const mirasSlot = insertSlot(db, mira.id, {}, NOW);

		// Bob holds his own link, and his friend Ana's: neither opens Mira's slot to him.
		expect(resolveShare(db, mirasSlot.id, bob.inviteToken, bob.id, NOW)).toEqual(PAGE);
		expect(resolveShare(db, mirasSlot.id, ana.inviteToken, bob.id, NOW)).toEqual(PAGE);
	});

	it('never carries anything of the slot or the sharer beyond a name', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const slot = insertSlot(db, ana.id, { note: 'walking the dog' }, NOW);

		const offer = JSON.stringify(resolveShare(db, slot.id, ana.inviteToken, mira.id, NOW));

		for (const secret of ['walking the dog', '15550100', ana.inviteToken, ana.id, slot.id]) {
			expect(offer).not.toContain(secret);
		}
	});

	it('writes nothing: a look, by a person or by a chat app’s previewer, connects nobody', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);
		const before = everything(db);

		resolveShare(db, slot.id, ana.inviteToken, null, NOW);
		resolveShare(db, slot.id, ana.inviteToken, mira.id, NOW);
		sharePreview(db, slot.id, ana.id, NOW);

		expect(everything(db)).toEqual(before);
		expect(areFriends(db, ana.id, mira.id)).toBe(false);
	});
});

describe('sharedJoinPath and sharedSlotId', () => {
	it('lead a join screen back to the slot the link was for', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		const path = sharedJoinPath(ana.inviteToken, slot.id);
		const next = new URL(path, 'http://localhost').searchParams.get('next');

		expect(next).toBe(`/slots/${slot.id}`);
		expect(sharedSlotId(next!)).toBe(slot.id);
	});

	it('keep a slot id typed by hand from becoming part of the address', () => {
		const path = sharedJoinPath('tok', '../friends?x=1&next=//example.com');
		const url = new URL(path, 'http://localhost');

		expect(url.pathname).toBe('/join/tok');
		expect([...url.searchParams.keys()]).toEqual(['next']);
		expect(url.searchParams.get('next')).toBe(
			`/slots/${encodeURIComponent('../friends?x=1&next=//example.com')}`
		);
	});

	it.each(['/', '/friends', '/slots/', '/slots/abc/def', '/slots/abc?via=tok', 'slots/abc', ''])(
		'find no slot in %j',
		(next) => {
			expect(sharedSlotId(next)).toBe(null);
		}
	);
});

describe('connectByShare', () => {
	it('makes the viewer and the sharer friends, once', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);

		expect(connectByShare(db, ana.inviteToken, mira.id, NOW)).toBe(true);
		expect(areFriends(db, ana.id, mira.id)).toBe(true);
		expect(connectByShare(db, ana.inviteToken, mira.id, NOW)).toBe(false);
		expect(db.select().from(friendships).all()).toHaveLength(2);
	});

	it('connects nobody through a replaced, mistyped or empty token, or the viewer’s own', () => {
		const db = createTestDb();
		const { ana, mira } = people(db);
		const shared = ana.inviteToken;
		rotateInviteToken(db, ana.id);
		const before = everything(db);

		for (const via of [shared, 'not-a-token', '', mira.inviteToken]) {
			expect(connectByShare(db, via, mira.id, NOW), via).toBe(false);
		}
		expect(everything(db)).toEqual(before);
	});
});

describe('sharePreview', () => {
	it('names the owner and quotes the note of their open slot', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, { note: 'walking the dog' }, NOW);

		expect(sharePreview(db, slot.id, ana.id, NOW)).toEqual({
			title: 'Ana is free for a call',
			description: 'Tap to grab it · “walking the dog”'
		});
	});

	it('says only "Tap to grab it" when there is no note', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, {}, NOW);

		expect(sharePreview(db, slot.id, ana.id, NOW)).toEqual({
			title: 'Ana is free for a call',
			description: 'Tap to grab it'
		});
	});

	it('still shows a slot that is under way', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, { startsAt: NOW - HOUR, endsAt: NOW + HOUR }, NOW);

		expect(sharePreview(db, slot.id, ana.id, NOW)).not.toBe(null);
		// Over at the moment it ends, as on the slot page.
		expect(sharePreview(db, slot.id, ana.id, NOW + HOUR)).toBe(null);
	});

	it('never says when: the reader’s time zone is not known in a chat', () => {
		const db = createTestDb();
		const { ana } = people(db);
		const slot = insertSlot(db, ana.id, { note: 'walking the dog' }, NOW);

		const card = JSON.stringify(sharePreview(db, slot.id, ana.id, NOW));

		expect(card).not.toContain(formatTime(slot.startsAt, 'UTC'));
		expect(card).not.toMatch(/\d\d:\d\d|today|tomorrow/);
	});

	it('is absent, alike, for a claimed, cancelled, ended or missing slot and for another person’s', () => {
		const db = createTestDb();
		const { ana, bob, niko } = people(db);
		const { claimed, cancelled, ended, missing } = anasSlots(db, ana, bob.id);
		const nikos = insertSlot(db, niko.id, { note: 'on the train' }, NOW);

		for (const slot of [claimed, cancelled, ended, missing, nikos]) {
			expect(sharePreview(db, slot.id, ana.id, NOW)).toBe(null);
		}
		expect(sharePreview(db, null, ana.id, NOW)).toBe(null);
		// Niko's slot has a preview under Niko's own link only.
		expect(sharePreview(db, nikos.id, niko.id, NOW)).not.toBe(null);
	});
});
