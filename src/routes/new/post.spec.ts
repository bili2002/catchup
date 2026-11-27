import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { claimSlot, createSlot } from '#lib/server/slots/index.ts';
import { updateProfile } from '#lib/server/users/index.ts';
import { customWindow } from '#lib/presets.ts';
import {
	CONTACT_FIELD_FOR,
	FIELD_FOR,
	hasContact,
	postSlot,
	refusalText,
	type PostOutcome
} from './post.ts';

const SOFIA = 'Europe/Sofia';
const NEW_YORK = 'America/New_York';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Thursday 26 November 2026, 12:00 UTC: 14:00 in Sofia, 07:00 in New York. */
const NOW = Date.UTC(2026, 10, 26, 12, 0);
/** 18:00–19:00 that day in Sofia. */
const EVENING = { startsAt: NOW + 4 * HOUR, endsAt: NOW + 5 * HOUR };

/** A database, Ana who can be reached, and a `postSlot` for her that records who was told. */
function setUp(contact: { phone?: string; reachNote?: string } = { phone: '+15550100' }) {
	const db = createTestDb();
	const ana = insertUser(db, { displayName: 'Ana', ...contact }, NOW);
	const told: string[] = [];
	const post = (input: Parameters<typeof postSlot>[2], owner: User = ana): PostOutcome =>
		postSlot(db, owner, input, NOW, (slotId) => told.push(slotId));
	return { db, ana, told, post };
}

function slotsOf(db: Db, owner: User): Slot[] {
	return db.select().from(slots).where(eq(slots.ownerId, owner.id)).all();
}

function refusedCode(outcome: PostOutcome): string {
	return outcome.kind === 'refused' ? outcome.error.code : outcome.kind;
}

describe('postSlot', () => {
	it('makes the slot and tells friends once', () => {
		const { db, ana, told, post } = setUp();

		const outcome = post({ ...EVENING, note: ' walking the dog ' });

		const [slot] = slotsOf(db, ana);
		expect(outcome).toEqual({ kind: 'posted', slotId: slot.id });
		expect(slot).toMatchObject({ ...EVENING, note: 'walking the dog', status: 'open' });
		expect(told).toEqual([slot.id]);
	});

	it.each([{ phone: '+15550100' }, { reachNote: 'WhatsApp is best' }])(
		'lets someone with %o post',
		(contact) => {
			const { post } = setUp(contact);
			expect(post(EVENING).kind).toBe('posted');
		}
	);

	it('refuses someone friends could not reach, and posts and tells nothing', () => {
		const { db, ana, told, post } = setUp({});

		expect(post(EVENING)).toEqual({ kind: 'needs-contact' });

		expect(slotsOf(db, ana)).toEqual([]);
		expect(told).toEqual([]);
	});

	it('passes a refusal on and tells nobody', () => {
		const { db, ana, told, post } = setUp();
		// Yesterday, as the custom row would post it: over at any hour this test runs.
		const yesterday = customWindow({ day: '2026-11-25', start: '18:00', length: '60' }, SOFIA)!;

		const outcome = post(yesterday);

		expect(refusedCode(outcome)).toBe('already_ended');
		expect(slotsOf(db, ana)).toEqual([]);
		expect(told).toEqual([]);
	});

	it.each([
		{ first: undefined, again: undefined },
		{ first: null, again: '   ' },
		{ first: 'tea in hand', again: 'tea in hand' },
		{ first: 'tea in hand', again: '  tea in hand ' }
	])(
		'treats the same window and note ($first, then $again) as one slot, told once',
		({ first, again }) => {
			const { db, ana, told, post } = setUp();

			const one = post({ ...EVENING, note: first });
			const two = post({ ...EVENING, note: again });

			const [slot] = slotsOf(db, ana);
			expect(slotsOf(db, ana)).toHaveLength(1);
			expect(one).toEqual({ kind: 'posted', slotId: slot.id });
			expect(two).toEqual(one);
			expect(told).toEqual([slot.id]);
		}
	);

	it.each([
		{ first: undefined, again: 'walking the dog, happy to chat' },
		{ first: 'tea in hand', again: undefined },
		{ first: 'tea in hand', again: 'coffee in hand' }
	])(
		'refuses the same window with another note ($first, then $again) and keeps the first note',
		({ first, again }) => {
			const { db, ana, told, post } = setUp();
			post({ ...EVENING, note: first });

			const outcome = post({ ...EVENING, note: again });

			const [slot] = slotsOf(db, ana);
			expect(slotsOf(db, ana)).toHaveLength(1);
			expect(outcome).toMatchObject({
				kind: 'refused',
				error: { code: 'overlap', clash: { id: slot.id, ...EVENING } }
			});
			expect(slot.note).toBe(first ?? null);
			expect(told).toEqual([slot.id]);
		}
	);

	it('refuses a window that only overlaps, however close', () => {
		const { db, ana, told, post } = setUp();
		post(EVENING);

		expect(refusedCode(post({ ...EVENING, endsAt: EVENING.endsAt + MINUTE }))).toBe('overlap');
		expect(refusedCode(post({ ...EVENING, startsAt: EVENING.startsAt + MINUTE }))).toBe('overlap');

		expect(slotsOf(db, ana)).toHaveLength(1);
		expect(told).toHaveLength(1);
	});

	it('leads to the same slot once a friend has claimed it, and tells nobody again', () => {
		const { db, ana, told, post } = setUp();
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		addFriendship(db, ana.id, bob.id, NOW);
		const first = post(EVENING);
		const [slot] = slotsOf(db, ana);
		expect(claimSlot(db, slot.id, bob.id, NOW).ok).toBe(true);

		expect(post(EVENING)).toEqual(first);
		expect(told).toEqual([slot.id]);
	});

	it('keeps two people’s slots at the same time apart', () => {
		const { db, ana, told, post } = setUp();
		const bob = insertUser(db, { displayName: 'Bob', phone: '+15550101' }, NOW);

		const anas = post(EVENING);
		const bobs = post(EVENING, bob);

		expect(anas.kind).toBe('posted');
		expect(bobs.kind).toBe('posted');
		expect(bobs).not.toEqual(anas);
		expect(slotsOf(db, ana)).toHaveLength(1);
		expect(slotsOf(db, bob)).toHaveLength(1);
		expect(told).toHaveLength(2);
	});
});

describe('hasContact', () => {
	it('needs a phone number or a reach note', () => {
		expect(hasContact({ phone: '+15550100', reachNote: null })).toBe(true);
		expect(hasContact({ phone: null, reachNote: 'WhatsApp is best' })).toBe(true);
		expect(hasContact({ phone: null, reachNote: null })).toBe(false);
	});
});

describe('refusalText', () => {
	/** The refusal `createSlot` gives Ana for `input`, with one evening slot already there. */
	function refusal(input: Parameters<typeof createSlot>[2]) {
		const { db, ana, post } = setUp();
		post(EVENING);
		const result = createSlot(db, ana.id, input, NOW);
		if (result.ok) throw new Error('expected a refusal');
		return result.error;
	}

	it('names the slot in the way in the viewer’s zone', () => {
		const overlap = refusal({ startsAt: EVENING.startsAt + 30 * MINUTE, endsAt: EVENING.endsAt });
		expect(refusalText(overlap, SOFIA)).toBe('You already have a slot from 18:00 to 19:00');
		expect(refusalText(overlap, NEW_YORK)).toBe('You already have a slot from 11:00 to 12:00');
		// The same for a preset: the clash is the time that matters, not the one tapped.
		expect(refusalText(overlap, SOFIA, EVENING)).toBe(
			'You already have a slot from 18:00 to 19:00'
		);
	});

	it('gives any other refusal as the slot rules worded it', () => {
		const passed = refusal({ startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR });
		expect(refusalText(passed, SOFIA)).toBe('That time has already passed');
	});

	it('adds the tapped range to a preset’s refusal', () => {
		const tapped = { startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR };
		expect(refusalText(refusal(tapped), SOFIA, tapped)).toBe(
			'That time has already passed (12:00–13:00)'
		);
	});
});

describe('where a refusal is shown', () => {
	it('puts time refusals by the day and start, the rest by the length or the note', () => {
		const { post } = setUp();
		post(EVENING);
		const fieldFor = (input: Parameters<typeof postSlot>[2]) => {
			const outcome = post(input);
			if (outcome.kind !== 'refused') throw new Error(`expected a refusal, got ${outcome.kind}`);
			return [outcome.error.code, FIELD_FOR[outcome.error.code]];
		};
		const later = { startsAt: NOW + 24 * HOUR, endsAt: NOW + 25 * HOUR };

		expect(fieldFor({ startsAt: NOW - 2 * HOUR, endsAt: NOW - HOUR })).toEqual([
			'already_ended',
			'when'
		]);
		expect(fieldFor({ startsAt: NOW - HOUR, endsAt: NOW + 5 * MINUTE })).toEqual([
			'too_little_left',
			'when'
		]);
		expect(fieldFor({ startsAt: NOW + 8 * 24 * HOUR, endsAt: NOW + 8 * 24 * HOUR + HOUR })).toEqual(
			['too_far_ahead', 'when']
		);
		expect(fieldFor({ ...EVENING, endsAt: EVENING.endsAt + HOUR })).toEqual(['overlap', 'when']);
		expect(fieldFor({ ...later, endsAt: later.startsAt + 5 * MINUTE })).toEqual([
			'too_short',
			'length'
		]);
		expect(fieldFor({ ...later, endsAt: later.startsAt + 7 * HOUR })).toEqual([
			'too_long',
			'length'
		]);
		expect(fieldFor({ ...later, note: 'x'.repeat(81) })).toEqual(['note_too_long', 'note']);
	});

	it('puts a contact refusal by the field that caused it', () => {
		const { db, ana } = setUp({});
		const fieldFor = (input: Parameters<typeof updateProfile>[2]) => {
			const saved = updateProfile(db, ana.id, input);
			if (saved.ok) throw new Error('expected a refusal');
			return CONTACT_FIELD_FOR[saved.error.code];
		};

		expect(fieldFor({ phone: '555 0100' })).toBe('phone');
		expect(fieldFor({ phone: 'call me' })).toBe('phone');
		expect(fieldFor({ reachNote: 'x'.repeat(81) })).toBe('reachNote');
	});
});
