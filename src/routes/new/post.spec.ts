import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import { slots, type Slot, type User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { claimSlot, createSlot } from '#lib/server/slots/index.ts';
import { customWindow } from '#lib/presets.ts';
import {
	audienceAsked,
	audienceChoice,
	FIELD_FOR,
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

/**
 * A database, Ana, and a `postSlot` for her that records who was told. Ana has given no phone
 * number: nobody needs one to post.
 */
function setUp() {
	const db = createTestDb();
	const ana = insertUser(db, { displayName: 'Ana' }, NOW);
	const told: string[] = [];
	const post = (input: Parameters<typeof postSlot>[2], owner: User = ana): PostOutcome =>
		postSlot(db, owner.id, input, NOW, (slotId) => told.push(slotId));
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

	it('lets someone with a phone number post just the same', () => {
		const { db, told, post } = setUp();
		const bob = insertUser(db, { displayName: 'Bob', phone: '+15550101' }, NOW);

		expect(post(EVENING, bob).kind).toBe('posted');
		expect(told).toHaveLength(1);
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
});

describe('who sees a post', () => {
	it('reads the audience fields: anything but "only" or "except" is all friends', () => {
		const form = (entries: [string, string][]) => {
			const data = new FormData();
			for (const [name, value] of entries) data.append(name, value);
			return data;
		};
		expect(audienceAsked(form([]))).toEqual({ mode: 'all', picked: [] });
		expect(audienceAsked(form([['audience', 'everyone']]))).toEqual({ mode: 'all', picked: [] });
		expect(
			audienceAsked(
				form([
					['audience', 'only'],
					['picked', 'a'],
					['picked', 'b']
				])
			)
		).toEqual({ mode: 'only', picked: ['a', 'b'] });
		expect(audienceAsked(form([['audience', 'except']]))).toEqual({ mode: 'except', picked: [] });
		// An id longer than any id is not one.
		expect(audienceAsked(form([['picked', 'x'.repeat(65)]])).picked).toEqual([]);
		expect(audienceChoice({ mode: 'only', picked: ['a'] })).toEqual({
			mode: 'only',
			userIds: ['a']
		});
	});

	it('files a refusal of the audience under the audience', () => {
		expect(FIELD_FOR.audience_empty).toBe('audience');
		expect(FIELD_FOR.audience_everyone).toBe('audience');
	});

	it('posts for the friends chosen, and refuses nobody, telling no one', () => {
		const { db, ana, told, post } = setUp();
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		addFriendship(db, ana.id, bob.id, NOW);

		expect(refusedCode(post({ ...EVENING, audience: { mode: 'only', userIds: [] } }))).toBe(
			'audience_empty'
		);
		expect(refusedCode(post({ ...EVENING, audience: { mode: 'except', userIds: [bob.id] } }))).toBe(
			'audience_everyone'
		);
		expect(told).toEqual([]);
		const outcome = post({ ...EVENING, audience: { mode: 'only', userIds: [bob.id] } });
		expect(outcome.kind).toBe('posted');
		expect(slotsOf(db, ana).map((slot) => slot.audience)).toEqual(['only']);
	});

	it('takes a second tap with the same audience as the same post, and another audience as an overlap', () => {
		const { db, ana, told, post } = setUp();
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);
		addFriendship(db, ana.id, bob.id, NOW);
		addFriendship(db, ana.id, mira.id, NOW);
		const onlyBob = { ...EVENING, audience: { mode: 'only' as const, userIds: [bob.id] } };

		const first = post(onlyBob);
		expect(post(onlyBob)).toEqual(first);
		expect(told).toHaveLength(1);
		expect(refusedCode(post({ ...EVENING, audience: { mode: 'only', userIds: [mira.id] } }))).toBe(
			'overlap'
		);
		expect(refusedCode(post(EVENING))).toBe('overlap');
		expect(slotsOf(db, ana)).toHaveLength(1);
	});
});
