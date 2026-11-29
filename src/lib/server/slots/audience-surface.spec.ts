// The proof that no path around a slot's audience was missed. Three parts:
//
// 1. Every function exported by the modules that read slots, chats or push recipients is listed
//    here with what it is. A new export fails this file until it is listed, and a function that
//    takes a viewer is then run in the matrix.
// 2. The matrix: every viewer function, on every state of a slot for only some friends and of one
//    for all but some, for two friends the audience leaves out. Each must answer them exactly as
//    it answers a person who is not the owner's friend, and exactly as it answers that person for
//    a slot that does not exist; nothing may change; no notification may reach them.
// 3. The source: who may look at friendships, the audience list or the slots table at all.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import * as chat from '#lib/server/chat/index.ts';
import { insertMessage, insertSlot, insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb, type Db } from '#lib/server/db/open.ts';
import type { SlotAudience, User } from '#lib/server/db/schema.ts';
import { addFriendship } from '#lib/server/friends/index.ts';
import { fakeSender, insertSubscription } from '#lib/server/push/fixtures.ts';
import * as slotEvents from '#lib/server/push/slot-events.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';
import * as audience from '#lib/server/slots/audience.ts';
import * as slotsIndex from '#lib/server/slots/index.ts';
import * as seats from '#lib/server/slots/seats.ts';
import * as share from '#lib/server/slots/share.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const HOUR = 60 * 60 * 1000;

beforeEach(() => resetRateLimits());

/**
 * What each exported function is:
 * - `viewer`: answers for one person about one slot (or their feed): run in the matrix;
 * - `push`: chooses whom to tell: run in the matrix, with the left-out people subscribed;
 * - `owner`: acts for or answers the slot's owner only (also run in the matrix where it takes a
 *   viewer, to show it answers anybody else as it answers a stranger);
 * - `poster`: used while posting, about the poster's own friends;
 * - `predicate`: the rule itself;
 * - `no-slot`: reads no slot (ids, tokens, hashes);
 * - `internal`: takes a slot id and no viewer; only the modules above call it (part 3 holds that).
 */
type Kind = 'viewer' | 'push' | 'owner' | 'poster' | 'predicate' | 'no-slot' | 'internal';

const SURFACE: Record<string, { module: Record<string, unknown>; kinds: Record<string, Kind> }> = {
	'slots/index.ts': {
		module: slotsIndex,
		kinds: {
			createSlot: 'poster',
			cancelSlot: 'owner',
			notVisible: 'no-slot',
			claimSlot: 'viewer',
			releaseSlot: 'viewer',
			openToMutuals: 'viewer',
			closeToMutuals: 'viewer',
			joinSlot: 'viewer',
			leaveSlot: 'viewer',
			listFeed: 'viewer',
			getSlotForViewer: 'viewer'
		}
	},
	'slots/audience.ts': {
		module: audience,
		kinds: {
			seenBy: 'predicate',
			canSeeSlot: 'predicate',
			settleAudience: 'poster',
			writeAudience: 'poster',
			sameAudience: 'owner',
			audienceOf: 'owner'
		}
	},
	'slots/share.ts': {
		module: share,
		kinds: {
			sharedJoinPath: 'no-slot',
			sharedSlotId: 'no-slot',
			resolveShare: 'no-slot',
			connectByShare: 'no-slot',
			// The owner's own open slot for all friends, to a holder of the owner's link: tested
			// in audience.spec.ts.
			sharePreview: 'owner'
		}
	},
	'slots/seats.ts': {
		module: seats,
		kinds: {
			hasFreeSeat: 'no-slot',
			joinersOf: 'internal',
			peopleOnCall: 'internal',
			seatJoiner: 'internal',
			unseatJoiner: 'internal',
			vacateClaim: 'internal',
			forgetUnjoinedOpenings: 'internal'
		}
	},
	'chat/index.ts': {
		module: chat,
		kinds: { postMessage: 'viewer', listMessages: 'viewer' }
	},
	'push/slot-events.ts': {
		module: slotEvents,
		kinds: {
			topicFor: 'no-slot',
			chatTopicFor: 'no-slot',
			targetsFor: 'internal',
			sendTo: 'internal',
			announcePosted: 'push',
			announceClaimed: 'push',
			announceReleased: 'push',
			announceCancelled: 'push',
			announceOpened: 'push',
			announceJoined: 'push',
			announceLeft: 'push',
			announceChatMessage: 'push'
		}
	}
};

describe('every exported function is accounted for', () => {
	for (const [file, { module, kinds }] of Object.entries(SURFACE)) {
		it(file, () => {
			const exported = Object.entries(module)
				.filter(([, value]) => typeof value === 'function')
				.map(([name]) => name)
				.sort();
			expect(exported).toEqual(Object.keys(kinds).sort());
		});
	}
});

/**
 * Ana posts. Bob (her friend) claims; Sam and Lia are friends of both who join. Mira and Teo are
 * friends of both Ana and Bob, and every restricted slot leaves them out. Niko is Bob's friend
 * and not Ana's: the stranger they are compared with.
 */
function world(db: Db) {
	const user = (displayName: string) => insertUser(db, { displayName }, NOW);
	const [ana, bob, sam, lia, mira, teo, niko] = [
		'Ana',
		'Bob',
		'Sam',
		'Lia',
		'Mira',
		'Teo',
		'Niko'
	].map(user);
	for (const friend of [bob, sam, lia, mira, teo]) addFriendship(db, ana.id, friend.id, NOW);
	for (const friend of [sam, lia, mira, teo, niko]) addFriendship(db, bob.id, friend.id, NOW);
	return { ana, bob, sam, lia, mira, teo, niko };
}

type World = ReturnType<typeof world>;

/** One slot in each state, all for `chosen`. */
function states(db: Db, w: World, chosen: { mode: SlotAudience; userIds: string[] }) {
	let hour = 1;
	const slot = (input: Parameters<typeof insertSlot>[2] = {}) =>
		insertSlot(
			db,
			w.ana.id,
			{ note: 'a walk', startsAt: NOW + hour++ * HOUR, audience: chosen, ...input },
			NOW
		);
	const withChat = slot({ claimedBy: w.bob.id, joiners: [w.sam.id] });
	insertMessage(db, withChat.id, w.ana.id, { at: NOW + 1 }, NOW);
	insertMessage(db, withChat.id, w.sam.id, { at: NOW + 2 }, NOW);
	return {
		open: slot().id,
		released: slot({ releasedBy: w.bob.id }).id,
		claimed: slot({ claimedBy: w.bob.id }).id,
		opened: slot({ claimedBy: w.bob.id, openedAt: NOW }).id,
		joined: slot({ claimedBy: w.bob.id, joiners: [w.sam.id] }).id,
		full: slot({ claimedBy: w.bob.id, joiners: [w.sam.id, w.lia.id] }).id,
		cancelled: slot({ claimedBy: w.bob.id, joiners: [w.sam.id], status: 'cancelled' }).id,
		withChat: withChat.id
	};
}

function everything(db: Db) {
	return Object.fromEntries(
		['slots', 'slot_participants', 'slot_messages', 'slot_audience'].map((table) => [
			table,
			db.all(sql.raw(`select * from ${table} order by 1, 2`))
		])
	);
}

/** Every viewer function, as one person's question about one slot. */
const ASKED: Record<string, (db: Db, slotId: string, viewerId: string) => unknown> = {
	getSlotForViewer: (db, slotId, viewerId) =>
		slotsIndex.getSlotForViewer(db, slotId, viewerId, NOW),
	listFeed: (db, _slotId, viewerId) => slotsIndex.listFeed(db, viewerId, NOW),
	claimSlot: (db, slotId, viewerId) => slotsIndex.claimSlot(db, slotId, viewerId, NOW),
	releaseSlot: (db, slotId, viewerId) => slotsIndex.releaseSlot(db, slotId, viewerId, NOW),
	openToMutuals: (db, slotId, viewerId) => slotsIndex.openToMutuals(db, slotId, viewerId, NOW),
	closeToMutuals: (db, slotId, viewerId) => slotsIndex.closeToMutuals(db, slotId, viewerId, NOW),
	joinSlot: (db, slotId, viewerId) => slotsIndex.joinSlot(db, slotId, viewerId, NOW),
	leaveSlot: (db, slotId, viewerId) => slotsIndex.leaveSlot(db, slotId, viewerId, NOW),
	cancelSlot: (db, slotId, viewerId) => slotsIndex.cancelSlot(db, slotId, viewerId, NOW),
	listMessages: (db, slotId, viewerId) => chat.listMessages(db, slotId, viewerId, NOW),
	postMessage: (db, slotId, viewerId) => chat.postMessage(db, slotId, viewerId, 'hello', NOW),
	sameAudience: (db, slotId, viewerId) =>
		audience.sameAudience(db, slotId, viewerId, { mode: 'all', userIds: [] }),
	audienceOf: (db, slotId, viewerId) => audience.audienceOf(db, slotId, viewerId),
	canSeeSlot: (db, slotId, viewerId) => audience.canSeeSlot(db, slotId, viewerId)
};

describe('a friend the audience leaves out is a stranger to every path', () => {
	it('lists a question for every viewer and owner function', () => {
		const asked = Object.entries(SURFACE).flatMap(([, { kinds }]) =>
			Object.entries(kinds)
				.filter(
					([name, kind]) => kind === 'viewer' || (kind === 'owner' && name !== 'sharePreview')
				)
				.map(([name]) => name)
		);
		expect([...asked, 'canSeeSlot'].sort()).toEqual(Object.keys(ASKED).sort());
	});

	for (const mode of ['only', 'except'] as const) {
		it(`for "${mode}"`, () => {
			const db = createTestDb();
			const w = world(db);
			// `only` names the people on the calls; `except` names the two left out.
			const chosen =
				mode === 'only'
					? { mode, userIds: [w.bob.id, w.sam.id, w.lia.id] }
					: { mode, userIds: [w.mira.id, w.teo.id] };
			const ids = states(db, w, chosen);
			const before = everything(db);

			for (const [question, ask] of Object.entries(ASKED)) {
				for (const [state, slotId] of Object.entries(ids)) {
					const stranger = ask(db, slotId, w.niko.id);
					const madeUp = ask(db, 'made-up-slot-id', w.niko.id);
					expect(stranger, `${question} ${state} stranger vs made-up id`).toEqual(madeUp);
					for (const leftOut of [w.mira, w.teo]) {
						expect(
							ask(db, slotId, leftOut.id),
							`${question} ${state} ${leftOut.displayName}`
						).toEqual(stranger);
					}
				}
			}
			expect(everything(db)).toEqual(before);

			// And the people the audience is for do see them (the matrix is not empty-handed).
			expect(slotsIndex.getSlotForViewer(db, ids.open, w.bob.id, NOW)?.view).toBe('open');
			expect(slotsIndex.getSlotForViewer(db, ids.joined, w.sam.id, NOW)?.view).toBe('joined');
		});
	}

	for (const mode of ['only', 'except'] as const) {
		it(`notifies nobody left out, for "${mode}"`, async () => {
			const db = createTestDb();
			const w = world(db);
			const chosen =
				mode === 'only'
					? { mode, userIds: [w.bob.id, w.sam.id, w.lia.id] }
					: { mode, userIds: [w.mira.id, w.teo.id] };
			const ids = states(db, w, chosen);
			const leftOut = new Set(
				[w.mira, w.teo, w.niko].map(
					(person: User) => insertSubscription(db, person, {}, NOW).endpoint
				)
			);
			const told = new Set(
				[w.ana, w.bob, w.sam, w.lia].map(
					(person: User) => insertSubscription(db, person, {}, NOW).endpoint
				)
			);
			const { sender, sent } = fakeSender();
			const message = db.all<{ id: string; author_id: string }>(
				sql`select id, author_id from slot_messages where slot_id = ${ids.withChat}`
			);
			const pretend = [w.mira.id, w.teo.id, w.niko.id];
			for (const slotId of Object.values(ids)) {
				await slotEvents.announcePosted(db, sender, slotId, NOW);
				await slotEvents.announceClaimed(db, sender, slotId, NOW);
				await slotEvents.announceReleased(db, sender, slotId, w.bob.id, NOW);
				await slotEvents.announceCancelled(
					db,
					sender,
					slotId,
					w.bob.id,
					[w.sam.id, ...pretend],
					NOW
				);
				await slotEvents.announceOpened(db, sender, slotId, w.bob.id, NOW);
				await slotEvents.announceOpened(db, sender, slotId, w.ana.id, NOW);
				for (const joinerId of [w.sam.id, ...pretend]) {
					await slotEvents.announceJoined(db, sender, slotId, joinerId, NOW);
				}
				await slotEvents.announceLeft(
					db,
					sender,
					slotId,
					{ leftId: w.lia.id, promotedId: null, at: NOW + 10 },
					NOW
				);
				for (const { id, author_id } of message) {
					await slotEvents.announceChatMessage(db, sender, slotId, author_id, id, NOW);
				}
			}
			expect(sent.filter((one) => leftOut.has(one.endpoint))).toEqual([]);
			// Something was sent, to the people the slots are for.
			expect(sent.some((one) => told.has(one.endpoint))).toBe(true);
		});
	}

	// A state no rule makes: someone the audience leaves out sitting on its call, as the claimer or
	// as a joiner (seeded straight into the tables). The rules that hold a second lock for that
	// (the chat, giving back, leaving, opening and closing, joining) must still treat them as a
	// stranger, and change nothing.
	for (const mode of ['only', 'except'] as const) {
		it(`treats somebody left out but seated on the call as a stranger, for "${mode}"`, () => {
			const db = createTestDb();
			const w = world(db);
			const chosen =
				mode === 'only'
					? { mode, userIds: [w.bob.id, w.sam.id, w.lia.id, w.teo.id] }
					: { mode, userIds: [w.mira.id] };
			const slot = (input: Parameters<typeof insertSlot>[2]) =>
				insertSlot(db, w.ana.id, { audience: chosen, startsAt: NOW + HOUR, ...input }, NOW).id;
			const seated = {
				claimer: slot({ claimedBy: w.mira.id }),
				claimerWithJoiner: slot({ claimedBy: w.mira.id, joiners: [w.sam.id] }),
				joiner: slot({ claimedBy: w.bob.id, joiners: [w.mira.id, w.sam.id] }),
				// Cancelled: they must hear "gone", not that it was cancelled.
				cancelled: slot({ claimedBy: w.mira.id, status: 'cancelled' })
			};
			for (const slotId of Object.values(seated)) {
				for (const author of [w.ana, w.mira]) {
					insertMessage(db, slotId, author.id, { at: NOW + 5 }, NOW);
				}
			}
			const before = everything(db);
			const questions: Record<string, (slotId: string, viewerId: string) => unknown> = {
				getSlotForViewer: (slotId, viewerId) =>
					slotsIndex.getSlotForViewer(db, slotId, viewerId, NOW),
				listMessages: (slotId, viewerId) => chat.listMessages(db, slotId, viewerId, NOW),
				postMessage: (slotId, viewerId) => chat.postMessage(db, slotId, viewerId, 'hi', NOW),
				releaseSlot: (slotId, viewerId) => slotsIndex.releaseSlot(db, slotId, viewerId, NOW),
				leaveSlot: (slotId, viewerId) => slotsIndex.leaveSlot(db, slotId, viewerId, NOW),
				openToMutuals: (slotId, viewerId) => slotsIndex.openToMutuals(db, slotId, viewerId, NOW),
				closeToMutuals: (slotId, viewerId) => slotsIndex.closeToMutuals(db, slotId, viewerId, NOW),
				joinSlot: (slotId, viewerId) => slotsIndex.joinSlot(db, slotId, viewerId, NOW)
			};
			for (const [question, ask] of Object.entries(questions)) {
				for (const [state, slotId] of Object.entries(seated)) {
					const where = `${question} ${state}`;
					const stranger = ask(slotId, w.niko.id);
					expect(stranger, where).toEqual(ask('made-up-slot-id', w.niko.id));
					expect(ask(slotId, w.mira.id), where).toEqual(stranger);
				}
			}
			expect(everything(db)).toEqual(before);
			// Nor may its owner open or close a call with someone it is not for: the call is gone.
			for (const rule of [slotsIndex.openToMutuals, slotsIndex.closeToMutuals]) {
				expect(rule(db, seated.claimer, w.ana.id, NOW)).toEqual(
					rule(db, 'made-up-slot-id', w.ana.id, NOW)
				);
			}
			expect(everything(db)).toEqual(before);
			// And with a claimer the slot is not for there is no chat, for its owner either (the
			// chat's own lock on the claimer).
			expect(chat.listMessages(db, seated.claimer, w.ana.id, NOW)).toBeNull();
		});
	}
});

/** Every application source file under `src/`, as a path relative to `src/` and its text. */
function sources(): { file: string; text: string }[] {
	const root = path.join(process.cwd(), 'src');
	const found: { file: string; text: string }[] = [];
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			const full = path.join(dir, name);
			if (statSync(full).isDirectory()) walk(full);
			else if (/\.(ts|svelte)$/.test(name) && !/\.(spec|e2e)\.ts$/.test(name)) {
				found.push({ file: path.relative(root, full), text: readFileSync(full, 'utf8') });
			}
		}
	};
	walk(root);
	return found;
}

/** The names a file imports from the schema module. */
function schemaImports(text: string): string[] {
	const names: string[] = [];
	for (const match of text.matchAll(
		/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'#lib\/server\/db\/schema\.ts'/g
	)) {
		for (const part of match[1].split(',')) {
			const name = part.replace(/^\s*type\s+/, '').trim();
			if (name) names.push(name);
		}
	}
	return names;
}

function count(text: string, pattern: RegExp): number {
	return [...text.matchAll(pattern)].length;
}

describe('the source', () => {
	const files = sources();

	it('looks at friendships, to decide about a slot, only in the one rule', () => {
		const looking = files
			.filter(
				({ file, text }) =>
					file !== 'lib/server/db/schema.ts' && schemaImports(text).includes('friendships')
			)
			.map(({ file }) => file)
			.sort();
		// `friends/` keeps the friendships; `slots/audience.ts` is `seenBy`.
		expect(looking).toEqual(['lib/server/friends/index.ts', 'lib/server/slots/audience.ts']);
	});

	it('reads the audience list only in slots/audience.ts', () => {
		const reading = files
			.filter(
				({ file, text }) =>
					file !== 'lib/server/db/schema.ts' && /\bslotAudience\b|slot_audience/.test(text)
			)
			.map(({ file }) => file);
		expect(reading).toEqual(['lib/server/slots/audience.ts']);
	});

	it('asks areFriends near slots only about people, never about whether a slot is seen', () => {
		const calls = Object.fromEntries(
			files
				.filter(({ file }) => /^lib\/server\/(slots|chat|push)\//.test(file))
				.map(({ file, text }): [string, number] => [file, count(text, /\bareFriends\(/g)])
				.filter(([, n]) => n !== 0)
		);
		expect(calls).toEqual({
			// `isFriendOfViewer`: which names and numbers of the people on a call a viewer gets.
			'lib/server/slots/views.ts': 1,
			// `joinSlot`: the joiner must be a friend of the claimer too (friends of BOTH).
			'lib/server/slots/group.ts': 1,
			// `resolveShare`: whether a token's owner is the viewer's friend (no slot is read).
			'lib/server/slots/share.ts': 1,
			// Friend requests: no slot.
			'lib/server/push/friend-events.ts': 2
		});
	});

	it('touches the slots table only where each use has been looked at', () => {
		const uses = Object.fromEntries(
			files
				.filter(({ text }) => schemaImports(text).includes('slots'))
				.map(({ file, text }) => [
					file,
					{
						from: count(text, /\.from\(slots\)/g),
						update: count(text, /\.update\(slots\)/g),
						insert: count(text, /\.insert\(slots\)/g),
						delete: count(text, /\.delete\(slots\)/g)
					}
				])
		);
		expect(uses).toEqual({
			// `seenBy` itself, `canSeeSlot`, and the owner's own audience.
			'lib/server/slots/audience.ts': { from: 2, update: 0, insert: 0, delete: 0 },
			// `liveSlots`, under `seenBy`.
			'lib/server/slots/views.ts': { from: 1, update: 0, insert: 0, delete: 0 },
			// The owner's overlap check; `cancelSlot`'s and `claimSlot`'s refusal reasons (after
			// `seenBy`); `releaseSlot`'s, for the claimer only. Writes: post, cancel, claim, give back.
			'lib/server/slots/actions.ts': { from: 5, update: 3, insert: 1, delete: 0 },
			// `slotRow`, read by rules that ask `canSeeSlot` before saying anything.
			'lib/server/slots/group.ts': { from: 1, update: 2, insert: 0, delete: 0 },
			// `sharePreview`: the owner's own slot for all friends.
			'lib/server/slots/share.ts': { from: 1, update: 0, insert: 0, delete: 0 },
			// Who is on a call, by slot id (no viewer); vacating a claim.
			'lib/server/slots/seats.ts': { from: 2, update: 3, insert: 0, delete: 0 },
			// Whose call the chat is (no viewer); the ended chats to erase.
			'lib/server/chat/index.ts': { from: 1, update: 0, insert: 0, delete: 0 },
			'lib/server/chat/store.ts': { from: 1, update: 0, insert: 0, delete: 0 },
			// Whom to ask about (the owner, the claimer): each is then asked `getSlotForViewer`.
			'lib/server/push/slot-events.ts': { from: 1, update: 0, insert: 0, delete: 0 },
			// The claimed slots between two people who stop being friends.
			'lib/server/friends/index.ts': { from: 1, update: 0, insert: 0, delete: 0 },
			// The hourly cleanup; the test fixtures; a browser-test helper.
			'lib/server/db/cleanup.ts': { from: 0, update: 0, insert: 0, delete: 1 },
			'lib/server/db/fixtures.ts': { from: 0, update: 0, insert: 1, delete: 0 },
			'routes/slots/[id]/slot-test-helpers.ts': { from: 1, update: 0, insert: 0, delete: 0 }
		});
	});

	it('lets no screen read slots but through the slot rules', () => {
		const routes = files
			.filter(({ file }) => file.startsWith('routes/') && !file.endsWith('slot-test-helpers.ts'))
			.filter(
				({ text }) =>
					schemaImports(text).some((name) =>
						['slots', 'slotAudience', 'slotParticipants'].includes(name)
					) || /slots\/seats\.ts/.test(text)
			)
			.map(({ file }) => file);
		expect(routes).toEqual([]);
	});
});
