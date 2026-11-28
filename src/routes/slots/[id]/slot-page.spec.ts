import { describe, expect, it } from 'vitest';
import { insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { claimSlot, closeToMutuals, joinSlot } from '#lib/server/slots/index.ts';
import {
	afterSending,
	dayPhrase,
	describeWhen,
	detailFor,
	FULL_MESSAGE,
	HAS_JOINERS_MESSAGE,
	headingFor,
	joiningLine,
	KEPT_TEXT_MAX,
	keptText,
	LOST_RACE_MESSAGE,
	noticeFor,
	onAnotherClock,
	sameClockAt,
	sameName,
	sharedHeading,
	shareText,
	statusFor,
	wantsNudge,
	whatsAppNumber,
	type When
} from './slot-page.ts';

const HOUR_MS = 60 * 60 * 1000;
/** Thursday 26 November 2026, 12:00 UTC: 14:00 in Sofia, 07:00 in New York. */
const NOON = Date.UTC(2026, 10, 26, 12, 0);

describe('describeWhen', () => {
	it('gives the times and the range in the viewer’s zone', () => {
		const startsAt = NOON + 6 * HOUR_MS;
		const endsAt = startsAt + HOUR_MS;

		expect(describeWhen(startsAt, endsAt, 'UTC', NOON)).toEqual({
			from: '18:00',
			to: '19:00',
			range: '18:00–19:00',
			day: 'today'
		});
		expect(describeWhen(startsAt, endsAt, 'Europe/Sofia', NOON)).toMatchObject({
			from: '20:00',
			to: '21:00',
			range: '20:00–21:00',
			day: 'today'
		});
	});

	it('names the day in the viewer’s zone, not the server’s', () => {
		// 23:00 UTC on Thursday is already Friday 01:00 in Sofia.
		const startsAt = NOON + 11 * HOUR_MS;

		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'UTC', NOON).day).toBe('today');
		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'Europe/Sofia', NOON).day).toBe('tomorrow');
		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'America/New_York', NOON).day).toBe('today');
	});

	it('calls a slot that is under way "today", also when it began before midnight', () => {
		const startsAt = Date.UTC(2026, 10, 26, 23, 30);
		const afterMidnight = Date.UTC(2026, 10, 27, 0, 10);

		expect(describeWhen(startsAt, startsAt + HOUR_MS, 'UTC', afterMidnight)).toEqual({
			from: '23:30',
			to: '00:30',
			range: '23:30–00:30',
			day: 'today'
		});
	});
});

describe('dayPhrase', () => {
	it('reads on after a time: today, tomorrow, on a weekday, on a date', () => {
		const day = 24 * HOUR_MS;

		expect(dayPhrase(NOON, 'UTC', NOON)).toBe('today');
		expect(dayPhrase(NOON + day, 'UTC', NOON)).toBe('tomorrow');
		expect(dayPhrase(NOON + 2 * day, 'UTC', NOON)).toBe('on Saturday');
		expect(dayPhrase(NOON + 6 * day, 'UTC', NOON)).toBe('on Wednesday');
		// A week ahead a bare weekday would be read as today.
		expect(dayPhrase(NOON + 7 * day, 'UTC', NOON)).toBe('on Thu 3 Dec');
	});
});

describe('wantsNudge', () => {
	it('is for the owner of a slot and the people on its call, who will be told of a change', () => {
		for (const view of [
			'mine-open',
			'mine-released',
			'mine-claimed',
			'claimed-by-me',
			'joined'
		] as const) {
			expect(wantsNudge(view, true), view).toBe(true);
		}
	});

	it('is for nobody else: a friend looking, a friend too late, one cancelled on, nobody at all', () => {
		for (const view of ['open', 'taken', 'cancelled-on-me', null] as const) {
			expect(wantsNudge(view, true), String(view)).toBe(false);
		}
	});

	it('is not for a friend who only may join a call: they are told that once, and no more', () => {
		expect(wantsNudge('joinable', true)).toBe(false);
	});

	it('is for nobody on a server that cannot send notifications', () => {
		for (const view of [
			'mine-open',
			'mine-released',
			'mine-claimed',
			'claimed-by-me',
			'joined'
		] as const) {
			expect(wantsNudge(view, false), view).toBe(false);
		}
	});
});

describe('whatsAppNumber', () => {
	it('is the stored number without its plus', () => {
		expect(whatsAppNumber('+15550100')).toBe('15550100');
	});
});

describe('sameClockAt', () => {
	it('is true for two zones whose clocks agree, whatever the zones are called', () => {
		expect(sameClockAt(NOON, 'Europe/Sofia', 'Europe/Athens')).toBe(true);
		expect(sameClockAt(NOON, 'Europe/Sofia', 'Europe/Sofia')).toBe(true);
		expect(sameClockAt(NOON, 'UTC', 'Africa/Abidjan')).toBe(true);
	});

	it('is false for two zones whose clocks show another time', () => {
		expect(sameClockAt(NOON, 'Europe/Sofia', 'UTC')).toBe(false);
		expect(sameClockAt(NOON, 'Europe/Sofia', 'America/New_York')).toBe(false);
		// Half an hour apart is apart.
		expect(sameClockAt(NOON, 'Asia/Kolkata', 'Asia/Karachi')).toBe(false);
	});

	it('goes by the moment asked about, not by today: London is on UTC in winter only', () => {
		const july = Date.UTC(2027, 6, 1, 12, 0);

		expect(sameClockAt(NOON, 'Europe/London', 'UTC')).toBe(true);
		expect(sameClockAt(july, 'Europe/London', 'UTC')).toBe(false);
	});

	it('is false when the clocks show the same time on different days', () => {
		// 24 hours apart: 02:00 on Friday on Kiritimati is 02:00 on Thursday in Honolulu.
		expect(sameClockAt(NOON, 'Pacific/Kiritimati', 'Pacific/Honolulu')).toBe(false);
	});
});

describe('onAnotherClock', () => {
	const END = NOON + 60 * 60 * 1000;

	it('is true when a friend’s clock shows another time than the owner’s', () => {
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', ['America/New_York'])).toBe(true);
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', ['Europe/Sofia', 'UTC'])).toBe(true);
	});

	it('is false when every friend reads the same time, whatever their zones are called', () => {
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', [])).toBe(false);
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', ['Europe/Sofia', 'Europe/Athens'])).toBe(
			false
		);
	});

	it('leaves out friends whose zone is not known', () => {
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', [null, null])).toBe(false);
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', [null, 'UTC'])).toBe(true);
	});

	it('leaves out a stored zone this runtime cannot read, and does not throw', () => {
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', ['Mars/Olympus', '', '+01:00'])).toBe(false);
		expect(onAnotherClock(NOON, END, 'Europe/Sofia', ['Mars/Olympus', 'UTC'])).toBe(true);
	});

	it('counts the end of the slot too: one that runs across a clock change', () => {
		// 28 March 2027, 00:30–01:30 UTC. London's clocks go forward at 01:00 UTC: the slot starts
		// at 00:30 on both clocks and ends at 02:30 in London, 01:30 on UTC.
		const startsAt = Date.UTC(2027, 2, 28, 0, 30);
		const endsAt = Date.UTC(2027, 2, 28, 1, 30);

		expect(sameClockAt(startsAt, 'Europe/London', 'UTC')).toBe(true);
		expect(onAnotherClock(startsAt, endsAt, 'Europe/London', ['UTC'])).toBe(true);
		expect(onAnotherClock(startsAt, endsAt, 'UTC', ['Europe/London'])).toBe(true);
		// The hour before, both ends are on the same clock.
		expect(onAnotherClock(startsAt - 3_600_000, startsAt, 'Europe/London', ['UTC'])).toBe(false);
	});
});

describe('shareText', () => {
	const when: When = { from: '18:00', to: '19:00', range: '18:00–19:00', day: 'today' };

	it('is one sentence a person could have typed into the chat themselves', () => {
		expect(shareText(when, false)).toBe("I'm free 18:00–19:00 today if anyone fancies a call");
		expect(shareText({ ...when, day: 'on Friday' }, false)).toBe(
			"I'm free 18:00–19:00 on Friday if anyone fancies a call"
		);
	});

	it('says whose clock the time is on when a friend’s shows another', () => {
		expect(shareText(when, true)).toBe(
			"I'm free 18:00–19:00 my time today if anyone fancies a call"
		);
		expect(shareText({ ...when, day: 'tomorrow' }, true)).toBe(
			"I'm free 18:00–19:00 my time tomorrow if anyone fancies a call"
		);
	});
});

describe('sharedHeading', () => {
	it('names who shared the link', () => {
		expect(sharedHeading('Ana')).toBe('Ana shared this with you');
	});
});

describe('noticeFor', () => {
	const query = (text: string) => new URLSearchParams(text);

	it('acknowledges an action only while the slot is in the state that action leaves', () => {
		expect(noticeFor(query('lost=1'), 'taken')).toBe('lost');
		expect(noticeFor(query('released=1'), 'open')).toBe('released');
		expect(noticeFor(query('cancelled=1'), null)).toBe('cancelled');
		expect(noticeFor(query('claimed=1'), 'mine-claimed')).toBe('claimed');
	});

	it('acknowledges the group actions the same way', () => {
		// The last seat went a moment before: a full call is plain "taken" to a mutual friend.
		expect(noticeFor(query('full=1'), 'taken')).toBe('full');
		// Off the call: it is theirs to join again, or held by someone who is not their friend.
		expect(noticeFor(query('left=1'), 'joinable')).toBe('left');
		expect(noticeFor(query('left=1'), 'taken')).toBe('left');
		// Closing lost to a joiner, for either of the two who may close.
		expect(noticeFor(query('kept=1'), 'mine-claimed')).toBe('kept');
		expect(noticeFor(query('kept=1'), 'claimed-by-me')).toBe('kept');
		// Opening found someone else holding the slot: only the owner can meet that.
		expect(noticeFor(query('changed=1'), 'mine-claimed')).toBe('changed');
	});

	it('ignores a group flag the slot’s state does not bear out', () => {
		// A seat came free again, or the slot is not theirs to see.
		expect(noticeFor(query('full=1'), 'joinable')).toBeNull();
		expect(noticeFor(query('full=1'), 'open')).toBeNull();
		expect(noticeFor(query('full=1'), null)).toBeNull();
		// Joined again after leaving, or holding it again; or it opened up or went altogether.
		expect(noticeFor(query('left=1'), 'joined')).toBeNull();
		expect(noticeFor(query('left=1'), 'claimed-by-me')).toBeNull();
		expect(noticeFor(query('left=1'), 'open')).toBeNull();
		expect(noticeFor(query('left=1'), null)).toBeNull();
		// Not one of the two who may open and close.
		for (const view of ['joined', 'joinable', 'taken', 'mine-open', null] as const) {
			expect(noticeFor(query('kept=1'), view), String(view)).toBeNull();
			expect(noticeFor(query('changed=1'), view), String(view)).toBeNull();
		}
		expect(noticeFor(query('changed=1'), 'claimed-by-me')).toBeNull();
	});

	it('says nothing without a flag', () => {
		expect(noticeFor(query(''), 'taken')).toBeNull();
		expect(noticeFor(query(''), 'open')).toBeNull();
		expect(noticeFor(query(''), null)).toBeNull();
		expect(noticeFor(query('posted=1'), 'mine-open')).toBeNull();
	});

	it('ignores a flag the slot’s state does not bear out', () => {
		// The holder gave it back after the race: the page offers the slot again, with no regrets.
		expect(noticeFor(query('lost=1'), 'open')).toBeNull();
		expect(noticeFor(query('lost=1'), null)).toBeNull();
		// Claimed again after giving it back.
		expect(noticeFor(query('released=1'), 'claimed-by-me')).toBeNull();
		expect(noticeFor(query('released=1'), 'taken')).toBeNull();
		// A flag typed onto a slot that is still there says nothing about it.
		expect(noticeFor(query('cancelled=1'), 'open')).toBeNull();
		expect(noticeFor(query('cancelled=1'), 'mine-open')).toBeNull();
		// The friend gave it back again, or the owner is not the one reading.
		expect(noticeFor(query('claimed=1'), 'mine-open')).toBeNull();
		expect(noticeFor(query('claimed=1'), 'mine-released')).toBeNull();
		expect(noticeFor(query('claimed=1'), 'claimed-by-me')).toBeNull();
		expect(noticeFor(query('claimed=1'), 'taken')).toBeNull();
		expect(noticeFor(query('claimed=1'), null)).toBeNull();
	});
});

describe('headingFor', () => {
	const when: When = { from: '18:00', to: '19:00', range: '18:00–19:00', day: 'today' };
	const core = { id: 'slot', ownerName: 'Ana', startsAt: 0, endsAt: 1, note: null };
	const contact = { phone: null, reachNote: null };
	/** A call between two people: not opened to mutual friends, nobody joined. */
	const alone = { opened: false, others: [] };

	it('says what the slot is to each viewer', () => {
		expect(headingFor({ ...core, view: 'open' }, when, null)).toBe('Ana is free 18:00–19:00 today');
		expect(headingFor({ ...core, view: 'claimed-by-me', contact, ...alone }, when, null)).toBe(
			"It's yours — call Ana between 18:00 and 19:00 today"
		);
		expect(headingFor({ ...core, view: 'mine-open' }, when, null)).toBe(
			"You're free 18:00–19:00 today"
		);
		expect(headingFor({ ...core, view: 'mine-released', releaserName: 'Bob' }, when, null)).toBe(
			"You're free 18:00–19:00 today"
		);
		expect(
			headingFor(
				{ ...core, view: 'mine-claimed', claimerName: 'Bob', contact, ...alone },
				when,
				null
			)
		).toBe('Bob will call you between 18:00 and 19:00 today');
		expect(headingFor({ ...core, view: 'taken' }, when, null)).toBe('Taken');
		expect(headingFor({ ...core, view: 'cancelled-on-me' }, when, null)).toBe(
			'Ana had to cancel this one'
		);
	});

	it('says who starts the call once anyone has joined: the owner, and nobody waits for anybody', () => {
		const others = [{ name: 'Mira', contact: null }];

		expect(
			headingFor(
				{ ...core, view: 'mine-claimed', claimerName: 'Bob', contact, opened: true, others },
				when,
				null
			)
		).toBe('You start the call between 18:00 and 19:00 today');
		// The friend who claimed reads what a friend who joined reads, so someone moved into the
		// claimer's place sees no change, and no screen says that they were.
		const ownerCalls = "You're in — Ana will call you between 18:00 and 19:00 today";
		expect(
			headingFor({ ...core, view: 'claimed-by-me', contact, opened: true, others }, when, null)
		).toBe(ownerCalls);
		expect(
			headingFor(
				{
					...core,
					view: 'joined',
					claimerName: 'Bob',
					contact,
					claimerContact: null,
					others: []
				},
				when,
				null
			)
		).toBe(ownerCalls);
	});

	it('is the same call between two people while it is only open to join, with nobody in yet', () => {
		const opened = { opened: true, others: [] };

		expect(
			headingFor(
				{ ...core, view: 'mine-claimed', claimerName: 'Bob', contact, ...opened },
				when,
				null
			)
		).toBe('Bob will call you between 18:00 and 19:00 today');
		expect(headingFor({ ...core, view: 'claimed-by-me', contact, ...opened }, when, null)).toBe(
			"It's yours — call Ana between 18:00 and 19:00 today"
		);
	});

	it('names both people of a call a mutual friend may join', () => {
		expect(
			headingFor(
				{ ...core, view: 'joinable', claimerName: 'Bob', others: [], moreCount: 0 },
				when,
				null
			)
		).toBe('Ana and Bob are catching up 18:00–19:00 today');
	});

	it('tells the friend who lost the last seat so, and nothing of who has it', () => {
		expect(headingFor({ ...core, view: 'taken' }, when, 'full')).toBe(FULL_MESSAGE);
	});

	it('carries the day when the slot is not today', () => {
		const friday = { ...when, day: 'on Friday' };

		expect(headingFor({ ...core, view: 'open' }, friday, null)).toBe(
			'Ana is free 18:00–19:00 on Friday'
		);
		expect(headingFor({ ...core, view: 'claimed-by-me', contact, ...alone }, friday, null)).toBe(
			"It's yours — call Ana between 18:00 and 19:00 on Friday"
		);
	});

	it('tells the friend who was too late so, kindly', () => {
		expect(headingFor({ ...core, view: 'taken' }, when, 'lost')).toBe(LOST_RACE_MESSAGE);
	});

	it('has one heading for every slot the viewer cannot see, and one for their own cancelling', () => {
		expect(headingFor(null, null, null)).toBe("That one's gone");
		expect(headingFor(null, null, 'cancelled')).toBe('Cancelled');
	});
});

describe('statusFor and detailFor', () => {
	const when: When = { from: '18:00', to: '19:00', range: '18:00–19:00', day: 'today' };
	const core = { id: 'slot', ownerName: 'Ana', startsAt: 0, endsAt: 1, note: null };
	const contact = { phone: null, reachNote: null };
	// `as const` on the view alone: the whole literal as const would make `others` read-only.
	const mineClaimed = {
		...core,
		view: 'mine-claimed' as const,
		claimerName: 'Bob',
		contact,
		opened: false,
		others: []
	};

	it('acknowledges a call given back, naming who sees it open again', () => {
		expect(statusFor({ ...core, view: 'open' }, 'released')).toBe(
			"You gave it back. Ana sees it's open again."
		);
	});

	it('tells the owner who claimed the slot they were about to cancel as an open one', () => {
		expect(statusFor(mineClaimed, 'claimed')).toBe(
			'Bob just claimed this — cancel again if you still need to'
		);
	});

	it('acknowledges being off a call that goes on, whichever page that leaves', () => {
		expect(
			statusFor({ ...core, view: 'joinable', claimerName: 'Bob', others: [], moreCount: 0 }, 'left')
		).toBe("You're out.");
		expect(statusFor({ ...core, view: 'taken' }, 'left')).toBe("You're out.");
	});

	it('says why a call stayed open, only while someone is on the list', () => {
		const joinedBy = { opened: true, others: [{ name: 'Mira', contact: null }] };

		expect(statusFor({ ...mineClaimed, ...joinedBy }, 'kept')).toBe(HAS_JOINERS_MESSAGE);
		expect(statusFor({ ...core, view: 'claimed-by-me', contact, ...joinedBy }, 'kept')).toBe(
			HAS_JOINERS_MESSAGE
		);
		// A flag typed by hand, or the joiner left again.
		expect(statusFor({ ...mineClaimed, opened: true }, 'kept')).toBe('');
		expect(statusFor(mineClaimed, 'kept')).toBe('');
	});

	it('tells the owner who holds the slot now, when it was not opened for the one they were shown', () => {
		expect(statusFor({ ...mineClaimed, claimerName: 'Mira' }, 'changed')).toBe(
			"Mira has it now, so it wasn't opened."
		);
		// Opened since (a flag left in the address): the line would no longer be true.
		expect(statusFor({ ...mineClaimed, opened: true }, 'changed')).toBe('');
	});

	it('has no status line otherwise', () => {
		expect(statusFor({ ...core, view: 'taken' }, 'full')).toBe('');
		expect(statusFor({ ...core, view: 'open' }, null)).toBe('');
		expect(statusFor(mineClaimed, null)).toBe('');
		expect(statusFor({ ...core, view: 'taken' }, 'lost')).toBe('');
		expect(statusFor(null, 'cancelled')).toBe('');
		expect(statusFor(null, null)).toBe('');
	});

	it('says under "Taken" whose slot it was and when, and never who has it', () => {
		expect(detailFor({ ...core, view: 'taken' }, when, null)).toBe('Ana · 18:00–19:00 today');
		expect(detailFor({ ...core, view: 'taken' }, when, 'lost')).toBe('Ana · 18:00–19:00 today');
	});

	it('says when the cancelled call would have been', () => {
		expect(detailFor({ ...core, view: 'cancelled-on-me' }, when, null)).toBe('18:00–19:00 today');
	});

	it('says what cancelling did, only to the one who just cancelled', () => {
		expect(detailFor(null, null, 'cancelled')).toBe("Your friends won't see it any more.");
		expect(detailFor(null, null, null)).toBe('');
	});

	it('has no line under the heading of a slot there is something to do on', () => {
		expect(detailFor({ ...core, view: 'open' }, when, 'released')).toBe('');
		expect(detailFor(mineClaimed, when, 'claimed')).toBe('');
		expect(detailFor({ ...core, view: 'mine-open' }, when, null)).toBe('');
	});
});

describe('sameName', () => {
	it('is true for the name as the page showed it', () => {
		expect(sameName('Bob', 'Bob')).toBe(true);
		expect(sameName('Bob  the  Second', 'Bob  the  Second')).toBe(true);
	});

	it('takes a line break as posted by a browser for the one in the name, and leaves out the edges', () => {
		expect(sameName('Bob\r\nwith a second line', 'Bob\nwith a second line')).toBe(true);
		expect(sameName('Bob\rwith a second line', 'Bob\r\nwith a second line')).toBe(true);
		expect(sameName(' Bob\r\n', 'Bob')).toBe(true);
		expect(sameName('Bob', '\tBob ')).toBe(true);
	});

	it('is false for another name, for none, and for anything that is not text', () => {
		expect(sameName('Mira', 'Bob')).toBe(false);
		expect(sameName('bob', 'Bob')).toBe(false);
		expect(sameName('Bob with a second line', 'Bob\nwith a second line')).toBe(false);
		expect(sameName('', 'Bob')).toBe(false);
		expect(sameName(null, 'Bob')).toBe(false);
		expect(sameName(undefined, 'Bob')).toBe(false);
		expect(sameName(new Blob(['Bob']), 'Bob')).toBe(false);
	});
});

describe('keptText', () => {
	it('is the text as typed, up to 2000 characters', () => {
		expect(KEPT_TEXT_MAX).toBe(2000);
		expect(keptText('')).toBe('');
		expect(keptText('  calling in 5\n')).toBe('  calling in 5\n');
		expect(keptText('a'.repeat(2000))).toBe('a'.repeat(2000));
	});

	it('is the first 2000 characters of anything longer', () => {
		expect(keptText(`${'a'.repeat(2000)}b`)).toBe('a'.repeat(2000));
		expect(keptText('ab'.repeat(300_000))).toBe('ab'.repeat(1000));
	});

	it('counts characters, not halves of them', () => {
		const smiles = '😀'.repeat(2000);
		expect(keptText(smiles)).toBe(smiles);
		expect(keptText(`${smiles}😀`)).toBe(smiles);
		// The cut falls between two characters, wherever the long ones are.
		const mixed = keptText(`a${'😀'.repeat(2500)}`);
		expect([...mixed]).toHaveLength(2000);
		expect(mixed.isWellFormed()).toBe(true);
	});
});

describe('afterSending', () => {
	it('empties the field of what was sent', () => {
		expect(afterSending('calling in 5', 'calling in 5')).toBe('');
		expect(afterSending('', '')).toBe('');
	});

	it('keeps what was typed on while the post was under way', () => {
		expect(afterSending('calling in 5 or maybe 10', 'calling in 5')).toBe('or maybe 10');
	});

	it('leaves a field alone that was rewritten meanwhile', () => {
		expect(afterSending('never mind', 'calling in 5')).toBe('never mind');
		expect(afterSending('calling', 'calling in 5')).toBe('calling');
	});
});

describe('joiningLine', () => {
	const named = (...names: string[]) => names.map((name) => ({ name }));

	it('names the joiners the viewer knows', () => {
		expect(joiningLine(named('Mira'), 0)).toBe('With Mira');
		expect(joiningLine(named('Mira', 'Teo'), 0)).toBe('With Mira and Teo');
		expect(joiningLine(named('Mira', 'Teo', 'Niko'), 0)).toBe('With Mira, Teo and Niko');
	});

	it('gives only a number for the ones they do not', () => {
		expect(joiningLine(named('Mira'), 1)).toBe('With Mira and 1 more');
		expect(joiningLine(named('Mira', 'Teo'), 2)).toBe('With Mira, Teo and 2 more');
		expect(joiningLine([], 1)).toBe('With 1 other');
		expect(joiningLine([], 3)).toBe('With 3 others');
	});

	it('says nothing at all while nobody has joined', () => {
		expect(joiningLine([], 0)).toBe('');
	});
});

describe('FULL_MESSAGE and HAS_JOINERS_MESSAGE', () => {
	it('are what the group rules tell the friend who lost the last seat, and the one who closed too late', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' });
		const bob = insertUser(db, { displayName: 'Bob' });
		// Four joiners fill a call of six. Niko is a friend of both and comes a moment too late.
		const joiners = ['Mira', 'Teo', 'Mira the second', 'Teo the second'].map((displayName) =>
			insertUser(db, { displayName })
		);
		const niko = insertUser(db, { displayName: 'Niko' });
		for (const friend of [bob, niko, ...joiners]) addFriendship(db, ana.id, friend.id, NOON);
		for (const friend of [niko, ...joiners]) addFriendship(db, bob.id, friend.id, NOON);
		const slot = insertSlot(
			db,
			ana.id,
			{ claimedBy: bob.id, joiners: joiners.map((joiner) => joiner.id) },
			NOON
		);

		const late = joinSlot(db, slot.id, niko.id, NOON);
		expect(!late.ok && late.error).toEqual({ code: 'full', message: FULL_MESSAGE });

		const closed = closeToMutuals(db, slot.id, ana.id, NOON);
		expect(!closed.ok && closed.error).toEqual({
			code: 'has_joiners',
			message: HAS_JOINERS_MESSAGE
		});
	});
});

describe('LOST_RACE_MESSAGE', () => {
	it('is what the slot rules tell the friend who was a moment too late', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' });
		const bob = insertUser(db, { displayName: 'Bob' });
		const niko = insertUser(db, { displayName: 'Niko' });
		addFriendship(db, ana.id, bob.id, NOON);
		addFriendship(db, ana.id, niko.id, NOON);
		const slot = insertSlot(db, ana.id, {}, NOON);

		expect(claimSlot(db, slot.id, bob.id, NOON)).toEqual({ ok: true, value: undefined });
		const late = claimSlot(db, slot.id, niko.id, NOON);

		expect(late.ok).toBe(false);
		expect(!late.ok && late.error).toEqual({ code: 'already_claimed', message: LOST_RACE_MESSAGE });
	});
});
