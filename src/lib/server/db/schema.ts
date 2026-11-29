import { sql } from 'drizzle-orm';
import {
	check,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';

// Every time column is UTC epoch milliseconds. Ids are random strings (see ../ids.ts).

export const users = sqliteTable(
	'users',
	{
		id: text('id').primaryKey(),
		displayName: text('display_name').notNull(),
		/** E.164, e.g. "+15550100". Shown only to the other party of a claimed slot. */
		phone: text('phone'),
		reachNote: text('reach_note'),
		/** IANA zone last reported by one of this person's browsers. */
		tz: text('tz'),
		/** The personal invite link's token. Stored as is: its owner must be able to share it again. */
		inviteToken: text('invite_token').notNull().unique(),
		createdAt: integer('created_at').notNull(),
		/**
		 * What the person signs in with, stored normalised (`accounts/usernames.ts`). Null for someone
		 * who joined before passwords existed and has not chosen one yet.
		 */
		username: text('username'),
		/** The owner: may list everyone and make password reset links. Read it from the database. */
		isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false)
	},
	// A separate index, not a UNIQUE column: adding the column then needs no rebuild of `users`.
	(t) => [uniqueIndex('users_username_unique').on(t.username)]
);

/**
 * A person's password hash (`accounts/hash.ts`). Its own table, so that a `User` (and with it
 * `locals.user`) never carries one. No row type is exported: nothing should pass a hash around.
 */
export const passwords = sqliteTable('passwords', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	hash: text('hash').notNull(),
	updatedAt: integer('updated_at').notNull()
});

/** One-time links that let a person choose a new password. Only the token's hash is stored. */
export const passwordResets = sqliteTable(
	'password_resets',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull().unique(),
		/** The admin who made it; null for one made by `scripts/reset-link.mjs`. */
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: integer('created_at').notNull(),
		expiresAt: integer('expires_at').notNull(),
		usedAt: integer('used_at')
	},
	(t) => [index('password_resets_user_id_idx').on(t.userId)]
);

export const sessions = sqliteTable(
	'sessions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull().unique(),
		deviceLabel: text('device_label'),
		createdAt: integer('created_at').notNull(),
		lastSeenAt: integer('last_seen_at').notNull(),
		revokedAt: integer('revoked_at')
	},
	(t) => [index('sessions_user_id_idx').on(t.userId)]
);

export const deviceLinks = sqliteTable(
	'device_links',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		/** The session that made the link, when one did. */
		sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
		tokenHash: text('token_hash').notNull().unique(),
		createdAt: integer('created_at').notNull(),
		expiresAt: integer('expires_at').notNull(),
		usedAt: integer('used_at')
	},
	(t) => [index('device_links_session_id_idx').on(t.sessionId)]
);

/** One row per pair of friends, always stored with `user_a < user_b`. */
export const friendships = sqliteTable(
	'friendships',
	{
		userA: text('user_a')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		userB: text('user_b')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at').notNull()
	},
	(t) => [
		primaryKey({ columns: [t.userA, t.userB] }),
		index('friendships_user_b_idx').on(t.userB),
		check('friendships_ordered', sql`${t.userA} < ${t.userB}`)
	]
);

/**
 * A request to become friends, from the person who typed the other's username to them. One row
 * per direction; the module never leaves both directions stored (`friends/requests.ts`). Read and
 * written only by that module, and by `removeFriendship`, which clears both directions.
 */
export const friendRequests = sqliteTable(
	'friend_requests',
	{
		fromId: text('from_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		toId: text('to_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at').notNull(),
		/**
		 * When the recipient declined. The row stays so that the sender, who is never told, still
		 * sees "Requested"; it is gone from the recipient's list.
		 */
		declinedAt: integer('declined_at'),
		/**
		 * When the sender took back a request that had been declined. The row stays, out of both
		 * lists, so that asking again restores it as it was: declined, and rung about no more.
		 */
		cancelledAt: integer('cancelled_at')
	},
	(t) => [
		primaryKey({ columns: [t.fromId, t.toId] }),
		index('friend_requests_to_id_idx').on(t.toId),
		check('friend_requests_not_self', sql`${t.fromId} <> ${t.toId}`)
	]
);

export const SLOT_STATUSES = ['open', 'claimed', 'cancelled'] as const;
export type SlotStatus = (typeof SLOT_STATUSES)[number];

/**
 * Who among the owner's friends a slot is for: all of them, only the people listed in
 * `slot_audience`, or all except them. Checked by the slot rules, not by SQL: a CHECK on an
 * existing table would mean rebuilding `slots`.
 */
export const SLOT_AUDIENCES = ['all', 'only', 'except'] as const;
export type SlotAudience = (typeof SLOT_AUDIENCES)[number];

export const slots = sqliteTable(
	'slots',
	{
		id: text('id').primaryKey(),
		ownerId: text('owner_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		startsAt: integer('starts_at').notNull(),
		endsAt: integer('ends_at').notNull(),
		note: text('note'),
		status: text('status', { enum: SLOT_STATUSES }).notNull().default('open'),
		claimedBy: text('claimed_by').references(() => users.id, { onDelete: 'set null' }),
		claimedAt: integer('claimed_at'),
		/** The last person who gave the slot back; cleared by the next claim. */
		releasedBy: text('released_by').references(() => users.id, { onDelete: 'set null' }),
		cancelledAt: integer('cancelled_at'),
		createdAt: integer('created_at').notNull(),
		/**
		 * Set while a claimed slot is open to the mutual friends of its owner and claimer. Cleared
		 * when it is closed again or goes back to `open`: nothing records that it was ever set.
		 */
		openedAt: integer('opened_at'),
		/** Who the slot is for (`SLOT_AUDIENCES`); the people `only`/`except` name are in `slot_audience`. */
		audience: text('audience', { enum: SLOT_AUDIENCES }).notNull().default('all')
	},
	(t) => [
		index('slots_owner_ends_idx').on(t.ownerId, t.endsAt),
		check('slots_status_valid', sql`${t.status} in ('open', 'claimed', 'cancelled')`)
	]
);

/**
 * The joiners of an opened catch-up: mutual friends of its owner and claimer who joined. The
 * owner and the claimer are on `slots`, never here. Read and written only by `slots/seats.ts`.
 */
export const slotParticipants = sqliteTable(
	'slot_participants',
	{
		slotId: text('slot_id')
			.notNull()
			.references(() => slots.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		joinedAt: integer('joined_at').notNull()
	},
	(t) => [
		primaryKey({ columns: [t.slotId, t.userId] }),
		index('slot_participants_user_id_idx').on(t.userId)
	]
);

/**
 * The people a slot's `audience` names: the only friends who see it (`only`), or the friends who
 * do not (`except`). Written once, when the slot is posted. Unfriending removes nothing here: a
 * person who is not the owner's friend never sees the slot, whatever this table says. Read only
 * through `slots/audience.ts`.
 */
export const slotAudience = sqliteTable(
	'slot_audience',
	{
		slotId: text('slot_id')
			.notNull()
			.references(() => slots.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' })
	},
	(t) => [
		primaryKey({ columns: [t.slotId, t.userId] }),
		index('slot_audience_user_id_idx').on(t.userId)
	]
);

/**
 * The chat of a catch-up: what the people on its call wrote to each other. A slot has rows here
 * only while it is `claimed`, and they go when its call does (see `chat/store.ts`). Read and
 * written only by the chat module.
 */
export const slotMessages = sqliteTable(
	'slot_messages',
	{
		id: text('id').primaryKey(),
		slotId: text('slot_id')
			.notNull()
			.references(() => slots.id, { onDelete: 'cascade' }),
		authorId: text('author_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		/** As written, trimmed. Plain text: a screen never renders it as HTML. */
		body: text('body').notNull(),
		createdAt: integer('created_at').notNull()
	},
	(t) => [index('slot_messages_slot_created_idx').on(t.slotId, t.createdAt)]
);

export const pushSubscriptions = sqliteTable(
	'push_subscriptions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		sessionId: text('session_id')
			.notNull()
			.references(() => sessions.id, { onDelete: 'cascade' }),
		endpoint: text('endpoint').notNull().unique(),
		p256dh: text('p256dh').notNull(),
		auth: text('auth').notNull(),
		notifyNewSlots: integer('notify_new_slots', { mode: 'boolean' }).notNull().default(true),
		notifyActivity: integer('notify_activity', { mode: 'boolean' }).notNull().default(true),
		createdAt: integer('created_at').notNull(),
		lastSuccessAt: integer('last_success_at'),
		failureCount: integer('failure_count').notNull().default(0)
	},
	(t) => [index('push_subscriptions_user_id_idx').on(t.userId)]
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type DeviceLink = typeof deviceLinks.$inferSelect;
export type Friendship = typeof friendships.$inferSelect;
export type FriendRequest = typeof friendRequests.$inferSelect;
export type Slot = typeof slots.$inferSelect;
export type SlotParticipant = typeof slotParticipants.$inferSelect;
export type SlotMessage = typeof slotMessages.$inferSelect;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;
