# 1 — Foundation: data model, sessions, friends basics and app shell

## Status

The foundation every other wave 1 issue builds on is in place on `develop`:

- **Data model:** `users`, `sessions`, `device_links`, `friendships`, `slots`,
  `push_subscriptions` in `src/lib/server/db/schema.ts`, with the migration in `drizzle/`.
  `getDb()` opens the database on first use and applies migrations from `<cwd>/drizzle`.
- **Domain modules** (each `db` first, `now` last, tested on an in-memory database):
  `users` (create, profile, phone normalising), `auth` (sessions, device links, cookie, route
  guard), `friends` (are / list / add / remove), plus `db/cleanup.ts`, `rate-limit.ts`, the
  `notify.ts` stubs and `src/lib/time.ts`.
- **Request handling:** `src/hooks.server.ts` sets `event.locals.user`, `sessionId` and `tz`,
  redirects signed-out visitors to `/welcome`, and starts an hourly cleanup.
- **Shell:** layout with header, bottom navigation and the "I'm free" button; `src/app.css`;
  `/welcome`, `/health`, the error page and a placeholder `/`.
- **Test support:** `createTestDb()` and `src/lib/server/db/fixtures.ts` for Vitest,
  `e2e/seed.ts` for Playwright, and a fresh temporary database for every browser-test run.

`/friends`, `/settings` and `/new` are linked from the shell and arrive with later issues; until
then they show the not-found page.

## Decision

**[2026-11-26] Expected failures are returned, not thrown**
What: Domain functions return `Result<T, Code>` from `src/lib/server/result.ts`
(`{ ok: true, value }` or `{ ok: false, error: { code, message } }`) for anything a person can
cause (a name that is too long, a phone number without a country code). `message` is written for
the person and can be shown as is. Broken invariants and database errors still throw.
Why: Screens must show the real cause next to the field it concerns, and a typed code lets them
do that without matching on message text.

**[2026-11-26] SQLite runs in WAL mode with foreign keys on; the server is the only migrator**
What: `openDb()` sets `journal_mode = WAL`, `foreign_keys = ON` and a 5-second busy timeout, then
runs Drizzle migrations. Browser tests wait for `/health` before seeding.
Why: WAL lets a second process (the browser-test seed, a backup) read and write beside the
server. Two processes migrating the same empty file at once can both try to create a table, so
only the server does it. Backups must copy the `-wal` and `-shm` files with the database.

**[2026-11-26] The typed sign-in code is the one exception to the 128-bit rule**
What: `createDeviceLink(..., { short: true })` returns 8 characters from a 31-letter alphabet
(about 40 bits). Every other id is 128 random bits and every other token 256.
Why: A person has to read it off one screen and type it on another. It is safe only with a short
lifetime and a rate limit where it is redeemed, which the screen that redeems it must apply.

**[2026-11-26] Sessions roll forward hourly, not on every request**
What: `last_seen_at` and the cookie's one-year expiry are refreshed at most once an hour per
session, by one conditional UPDATE.
Why: Rolling expiry without a database write and a `Set-Cookie` header on every response.

**[2026-11-26] Unfriending reopens live claims between the two people**
What: `removeFriendship` puts any claimed, not-yet-ended slot between the pair back to `open`
with the claimer cleared, in the same transaction, and does not record a releaser.
Why: The owner's remaining friends should be able to take the slot, and the owner should not be
shown the name of someone they are no longer connected to.

**[2026-11-26] The browser's time zone travels in a script-written `tz` cookie**
What: The layout writes the browser's IANA zone to a `tz` cookie on every visit; the server
renders in that zone, falling back to the zone stored on the person, then UTC, and keeps
`users.tz` up to date from it.
Why: The server needs the zone to render times and to word notifications. Safari keeps
script-written cookies for only a week, hence the rewrite on each visit and the stored fallback.
