import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';
import { inArray, or } from 'drizzle-orm';
import { friendRequests, type Slot, type User } from '#lib/server/db/schema.ts';
import { uniqueUsername } from '../../../e2e/accounts.ts';
import { befriend, seedDb, seedSlot, seedUser, signIn } from '../../../e2e/seed.ts';
import { tomorrowAt } from '../slots/[id]/slot-test-helpers.ts';

// A friend request shares nothing before it is accepted. Whatever the request between two people
// (none, waiting either way, declined), every page that shows slots or people is the same, to
// the byte, for them and for everyone around them. Only the Friends pages of the two differ, and
// there each sees only what the request is for: the recipient the sender's name and username,
// the sender what they typed.

test.use({ timezoneId: 'UTC' });

/** Long names and notes: an absence check cannot be fooled by a random id or a hashed file name. */
const NAMES = {
	ana: 'Ana Asks-Quietly',
	teo: 'Teo Is-Asked',
	bob: 'Bob Friend-Of-Ana',
	mira: 'Mira Friend-Of-Teo'
} as const;

type Who = keyof typeof NAMES;
type Request = { from: Who; to: Who; declined?: boolean } | null;

function seedPeople(names: Record<string, string>, phones: boolean) {
	const people: Record<string, User> = {};
	for (const [key, displayName] of Object.entries(names)) {
		people[key] = seedUser({
			displayName,
			username: uniqueUsername(key),
			...(phones ? { phone: '+15550100', reachNote: `reach ${key} after work` } : {})
		});
	}
	return people;
}

/** An open slot of `owner`'s and, when `claimer` is given, one they claimed. */
function slotsOf(owner: User, claimer: User | null, hour: number, extra = {}): Slot[] {
	const note = `note of ${owner.displayName}`;
	const open = seedSlot(owner, { note, startsAt: tomorrowAt(hour) });
	if (!claimer) return [open];
	return [
		open,
		seedSlot(owner, { note, startsAt: tomorrowAt(hour + 1), claimedBy: claimer.id, ...extra })
	];
}

/** Makes `request` the only one between `people`. */
function setRequest(people: Record<string, User>, request: Request): void {
	const ids = Object.values(people).map((person) => person.id);
	seedDb()
		.delete(friendRequests)
		.where(or(inArray(friendRequests.fromId, ids), inArray(friendRequests.toId, ids)))
		.run();
	if (!request) return;
	seedDb()
		.insert(friendRequests)
		.values({
			fromId: people[request.from].id,
			toId: people[request.to].id,
			createdAt: Date.now(),
			declinedAt: request.declined ? Date.now() : null
		})
		.run();
}

/** What `request` answers at each path, status first. */
async function snapshot(request: APIRequestContext, paths: string[]): Promise<string[]> {
	const answers: string[] = [];
	for (const path of paths) {
		const response = await request.get(path);
		answers.push(`${path} ${response.status()}\n${await response.text()}`);
	}
	return answers;
}

type Viewer = { who: string; request: APIRequestContext; paths: string[] };

/**
 * Every viewer's pages in every state, compared with the pages with no request. The pages say
 * how long until a slot and where "now" is, so the clock may move them between two looks: the
 * state without a request is looked at again at the end, and the round is made again (up to three
 * times) if that look differs from the first.
 */
async function expectSameInEveryState(
	people: Record<string, User>,
	viewers: Viewer[],
	states: Request[]
): Promise<void> {
	for (let round = 1; ; round++) {
		setRequest(people, null);
		const without = await Promise.all(viewers.map((v) => snapshot(v.request, v.paths)));
		const withRequest: string[][][] = [];
		for (const state of states) {
			setRequest(people, state);
			withRequest.push(await Promise.all(viewers.map((v) => snapshot(v.request, v.paths))));
		}
		setRequest(people, null);
		const again = await Promise.all(viewers.map((v) => snapshot(v.request, v.paths)));
		if (JSON.stringify(again) !== JSON.stringify(without) && round < 3) continue;

		expect(again, 'the clock moved the pages in three rounds running').toEqual(without);
		for (const [s, state] of states.entries()) {
			for (const [v, viewer] of viewers.entries()) {
				const label = `${viewer.who} with ${JSON.stringify(state)}`;
				for (const [p, page] of withRequest[s][v].entries()) {
					expect(page, `${label}: ${viewer.paths[p]}`).toBe(without[v][p]);
				}
			}
		}
		return;
	}
}

function slotPaths(slots: Slot[]): string[] {
	return slots.flatMap((slot) => [`/slots/${slot.id}`, `/slots/${slot.id}/__data.json`]);
}

const SHOWING = ['/', '/__data.json', '/week', '/week/__data.json'];
const FRIENDS = ['/friends', '/friends/__data.json'];

async function contextFor(browser: Browser, user: User) {
	const context = await browser.newContext({ timezoneId: 'UTC' });
	await signIn(context, user);
	return context;
}

test('a request, waiting either way or declined, changes no page that shows slots or people', async ({
	browser
}) => {
	const people = seedPeople(NAMES, true);
	const { ana, teo, bob, mira } = people;
	befriend(ana, bob);
	befriend(teo, mira);
	const slots = [
		...slotsOf(ana, bob, 10),
		...slotsOf(bob, null, 12),
		...slotsOf(teo, mira, 14),
		...slotsOf(mira, null, 16)
	];

	const contexts = await Promise.all(
		(['ana', 'teo', 'bob', 'mira'] as const).map((who) => contextFor(browser, people[who]))
	);
	const viewers: Viewer[] = contexts.map((context, i) => {
		const who = (['ana', 'teo', 'bob', 'mira'] as const)[i];
		// Ana's and Teo's own Friends pages are where a request shows: looked at below.
		const own = who === 'ana' || who === 'teo' ? [] : FRIENDS;
		return { who, request: context.request, paths: [...SHOWING, ...slotPaths(slots), ...own] };
	});

	await expectSameInEveryState(people, viewers, [
		{ from: 'ana', to: 'teo' },
		{ from: 'teo', to: 'ana' },
		{ from: 'ana', to: 'teo', declined: true }
	]);

	// On their own Friends pages: the recipient sees the sender's name and username, nothing else
	// of theirs; the sender sees the username they typed, nothing of the person.
	setRequest(people, { from: 'ana', to: 'teo' });
	const [anas, teos] = await Promise.all(
		[contexts[0], contexts[1]].map(async (context) =>
			(await snapshot(context.request, FRIENDS)).join('\n')
		)
	);
	expect(anas).toContain(teo.username!);
	expect(anas).toContain('Requested');
	expect(teos).toContain(NAMES.ana);
	expect(teos).toContain(ana.username!);
	for (const absent of [
		NAMES.teo,
		teo.id,
		'reach teo after work',
		`note of ${NAMES.teo}`,
		NAMES.mira
	]) {
		expect(anas, absent).not.toContain(absent);
	}
	for (const absent of [
		'+15550100',
		'reach ana after work',
		`note of ${NAMES.ana}`,
		NAMES.bob,
		ana.inviteToken
	]) {
		expect(teos, absent).not.toContain(absent);
	}
	setRequest(people, null);
	await Promise.all(contexts.map((context) => context.close()));
});

test('a waiting request changes nothing that a friend of both sees, on a call opened to mutual friends either', async ({
	browser
}) => {
	const people = seedPeople(
		{ ana: 'Ana Asks-Again', teo: 'Teo Is-Asked-Again', mira: 'Mira Friend-Of-Both' },
		false
	);
	const { ana, teo, mira } = people;
	befriend(ana, mira);
	befriend(teo, mira);
	const slots = [
		// Ana's call with Mira, opened to the friends the two have in common: Teo is not one.
		...slotsOf(ana, mira, 10, { openedAt: Date.now() }),
		...slotsOf(teo, mira, 13, { openedAt: Date.now() }),
		...slotsOf(mira, null, 16)
	];
	const contexts = await Promise.all(
		(['ana', 'teo', 'mira'] as const).map((who) => contextFor(browser, people[who]))
	);
	const viewers: Viewer[] = contexts.map((context, i) => {
		const who = (['ana', 'teo', 'mira'] as const)[i];
		const own = who === 'mira' ? FRIENDS : [];
		return { who, request: context.request, paths: [...SHOWING, ...slotPaths(slots), ...own] };
	});

	await expectSameInEveryState(people, viewers, [
		{ from: 'ana', to: 'teo' },
		{ from: 'teo', to: 'ana' }
	]);
	await Promise.all(contexts.map((context) => context.close()));
});
