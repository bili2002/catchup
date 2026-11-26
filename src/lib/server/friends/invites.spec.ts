import { beforeEach, describe, expect, it } from 'vitest';
import { insertUser } from '#lib/server/db/fixtures.ts';
import { createTestDb } from '#lib/server/db/open.ts';
import { friendships, users } from '#lib/server/db/schema.ts';
import { areFriends } from '#lib/server/friends/index.ts';
import {
	BAD_INVITE_LIMIT,
	BAD_INVITE_WINDOW_MS,
	findUserByInviteToken,
	joinByInvite,
	lookUpInvite,
	rotateInviteToken
} from '#lib/server/friends/invites.ts';
import { resetRateLimits } from '#lib/server/rate-limit.ts';

const NOW = Date.UTC(2026, 10, 26, 12, 0);
const SETUP = 'setup-token-for-tests';
const from = (clientAddress: string, setupToken: string | undefined = undefined) => ({
	clientAddress,
	setupToken
});

beforeEach(() => resetRateLimits());

describe('findUserByInviteToken', () => {
	it("finds the person by their invite link's token and nobody by another", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		insertUser(db, { displayName: 'Bob' }, NOW);

		expect(findUserByInviteToken(db, ana.inviteToken)?.id).toBe(ana.id);
		expect(findUserByInviteToken(db, 'no-such-token')).toBeNull();
		expect(findUserByInviteToken(db, '')).toBeNull();
	});
});

describe('rotateInviteToken', () => {
	it('gives a new token and stops the old one working', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const bob = insertUser(db, { displayName: 'Bob' }, NOW);

		const fresh = rotateInviteToken(db, ana.id);

		expect(fresh).not.toBe(ana.inviteToken);
		expect(fresh).toHaveLength(43);
		expect(findUserByInviteToken(db, ana.inviteToken)).toBeNull();
		expect(findUserByInviteToken(db, fresh)?.id).toBe(ana.id);
		// Nobody else's link changes.
		expect(findUserByInviteToken(db, bob.inviteToken)?.id).toBe(bob.id);
	});

	it('throws for a person who does not exist', () => {
		const db = createTestDb();
		expect(() => rotateInviteToken(db, 'nobody')).toThrow(/unknown user/);
	});
});

describe('lookUpInvite', () => {
	it("recognises a person's invite link", () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const found = lookUpInvite(db, ana.inviteToken, from('a', SETUP), NOW);

		expect(found).toMatchObject({ kind: 'friend', inviter: { id: ana.id } });
	});

	it('accepts the setup token only while nobody has joined', () => {
		const db = createTestDb();

		expect(lookUpInvite(db, SETUP, from('a', SETUP), NOW)).toEqual({ kind: 'setup' });

		insertUser(db, { displayName: 'Ana' }, NOW);
		expect(lookUpInvite(db, SETUP, from('a', SETUP), NOW)).toEqual({ kind: 'unknown' });
	});

	it('treats the setup link as unknown when no setup token is configured or it is wrong', () => {
		const db = createTestDb();

		expect(lookUpInvite(db, SETUP, from('a'), NOW)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, '', from('a', ''), NOW)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, 'wrong', from('a', SETUP), NOW)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, SETUP + 'x', from('a', SETUP), NOW)).toEqual({ kind: 'unknown' });
	});

	it('refuses an address after ten bad tokens in ten minutes, and only that address', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		for (let i = 0; i < BAD_INVITE_LIMIT; i++) {
			expect(lookUpInvite(db, `bad-${i}`, from('a'), NOW + i)).toEqual({ kind: 'unknown' });
		}
		expect(lookUpInvite(db, 'bad-again', from('a'), NOW + 20)).toEqual({ kind: 'refused' });
		expect(lookUpInvite(db, 'bad-again', from('a'), NOW + 21)).toEqual({ kind: 'refused' });

		// Another address is unaffected, and a link that exists keeps working for the refused one.
		expect(lookUpInvite(db, 'bad', from('b'), NOW + 22)).toEqual({ kind: 'unknown' });
		expect(lookUpInvite(db, ana.inviteToken, from('a'), NOW + 23).kind).toBe('friend');

		// Ten minutes after the first bad token the count starts again.
		expect(lookUpInvite(db, 'bad', from('a'), NOW + BAD_INVITE_WINDOW_MS - 1)).toEqual({
			kind: 'refused'
		});
		expect(lookUpInvite(db, 'bad', from('a'), NOW + BAD_INVITE_WINDOW_MS)).toEqual({
			kind: 'unknown'
		});
	});

	it('does not count links that exist against the address', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		for (let i = 0; i < BAD_INVITE_LIMIT * 2; i++) {
			lookUpInvite(db, ana.inviteToken, from('a'), NOW);
		}

		expect(lookUpInvite(db, 'bad', from('a'), NOW)).toEqual({ kind: 'unknown' });
	});
});

describe('joinByInvite', () => {
	it('creates the person, with their zone, as a friend of the inviter', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);
		const mira = insertUser(db, { displayName: 'Mira' }, NOW);

		const joined = joinByInvite(db, ana.id, { displayName: '  Bob ', tz: 'Europe/Sofia' }, NOW);

		expect(joined.ok).toBe(true);
		if (!joined.ok) return;
		expect(joined.value).toMatchObject({ displayName: 'Bob', tz: 'Europe/Sofia' });
		expect(joined.value.inviteToken).not.toBe(ana.inviteToken);
		expect(areFriends(db, joined.value.id, ana.id)).toBe(true);
		expect(areFriends(db, joined.value.id, mira.id)).toBe(false);
	});

	it('refuses an empty or over-long name and writes nothing', () => {
		const db = createTestDb();
		const ana = insertUser(db, { displayName: 'Ana' }, NOW);

		const empty = joinByInvite(db, ana.id, { displayName: '   ' }, NOW);
		const long = joinByInvite(db, ana.id, { displayName: 'x'.repeat(41) }, NOW);

		expect(empty).toMatchObject({ ok: false, error: { code: 'name_empty' } });
		expect(long).toMatchObject({ ok: false, error: { code: 'name_too_long' } });
		expect(db.select().from(users).all()).toHaveLength(1);
		expect(db.select().from(friendships).all()).toHaveLength(0);
	});

	it('leaves no person behind when the friendship cannot be made', () => {
		const db = createTestDb();

		expect(() => joinByInvite(db, 'no-such-inviter', { displayName: 'Bob' }, NOW)).toThrow();
		expect(db.select().from(users).all()).toHaveLength(0);
	});

	it('creates the first account with no inviter, and only the first', () => {
		const db = createTestDb();

		const first = joinByInvite(db, null, { displayName: 'Ana' }, NOW);
		const second = joinByInvite(db, null, { displayName: 'Bob' }, NOW);

		expect(first).toMatchObject({ ok: true, value: { displayName: 'Ana' } });
		expect(second).toMatchObject({ ok: false, error: { code: 'invite_invalid' } });
		expect(db.select().from(users).all()).toHaveLength(1);
		expect(db.select().from(friendships).all()).toHaveLength(0);
	});
});
