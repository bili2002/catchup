# 32 — Accounts, rules: usernames, hashed passwords, reset links and the owner role

## Status

People can have a username and a password, and one person is the owner. The data model and the
tested server rules are on `develop`; **no screen calls them yet** (the screens are issue #33), so
nothing a person can do in the app has changed: joining still asks for a name only.

- **Model** (migration `0002_accounts`: two `ADD COLUMN`s, one `CREATE UNIQUE INDEX`, two
  `CREATE TABLE`s; `users` is not rebuilt):
  - `users.username` (nullable, stored normalised, unique through the separate index
    `users_username_unique`) and `users.is_admin` (not null, default false).
  - `passwords(user_id, hash, updated_at)`: its own table, so a `User`, and with it
    `locals.user`, never carries a hash.
  - `password_resets(id, user_id, token_hash, created_by, created_at, expires_at, used_at)`.
  - One hand-written statement at the end of the migration, run once, makes the earliest person
    the owner. Nothing promotes anybody later; on a fresh install the first account becomes the
    owner when it joins through the setup link.
- **Rules** (`src/lib/server/accounts/`, exported from `#lib/server/accounts/index.ts`):
  `setCredentials`, `changePassword`, `verifySignIn`, `createPasswordReset`, `peekPasswordReset`,
  `passwordResetUsedBy`, `redeemPasswordReset`, `listPeopleForAdmin`, `normaliseUsername`.
  `joinByInvite` takes optional `credentials` (then it returns a Promise). In the auth module:
  `revokeAllSessions` and `deleteUnusedDeviceLinks`. `listFriends` carries each friend's
  `username`.
- **Usernames:** NFKC, lower case, NFKC, trimmed; 3–20 characters; letters and digits of any
  script, then also combining marks, dot, underscore and dash; nothing Unicode calls
  default-ignorable (variation selectors, joiners, Hangul fillers: characters drawn as nothing,
  some of which count as letters or marks) and no enclosing mark (the circle, square or keycap
  drawn around a character); Latin never mixed with another script; `admin`, `support` and
  `catchup` answer "taken". Never changed once chosen. The shape as one expression, applied to
  the normalised text:

  ```
  /^(?![\s\S]*[\p{Default_Ignorable_Code_Point}\p{Me}])[\p{L}\p{Nd}][\p{L}\p{M}\p{Nd}._-]*$/u
  ```

- **Passwords:** NFKC, never trimmed; 8–200 characters; not the person's own username or name; no
  rules about which characters.
- **Typed length:** text of more than 256 UTF-16 units is never looked at as a username, nor more
  than 2,048 as a password: it is refused (or, when signing in, wrong) before anything is
  normalised.
- **Locked out:** `scripts/reset-link.mjs`, run inside the container (README, "Locked out"),
  prints a reset link for anybody, the owner included.
- **Routes:** `/reset/*` is public to the route guard (the page itself arrives with #33).
- **Cleanup:** the hourly `cleanUp` deletes reset links a day after they expired or were used.

**To correct in `CLAUDE.md`:**

- Key facts, "No accounts": superseded. People join through an invite link and choose a name, a
  username and a password (required from issue #33 on); the session is still a server-set
  HttpOnly cookie and only token hashes are stored. Passwords are stored as scrypt hashes in
  `passwords`, never on `users`.
- Key facts, "Every query that returns slots or people must filter by friendship": a second
  deliberate exception beside `sharePreview` is `listPeopleForAdmin` (id, name, username and
  joined date of everyone, for the owner only, decided by `users.is_admin` read from the
  database).
- "Rules learnt in wave 1": `/reset/*` joins `/join/*`, `/device/*` and `/slots/*` as public to
  the route guard, and joins `/join/` and `/device/` under "tokens are capabilities": never print
  or log an address under `/reset/`. The one permitted place is `scripts/reset-link.mjs`.
- New rule: no password, hash or reset token in any log line, error, thrown error, test snapshot
  or returned object. In `src/lib/server/accounts/` queries go through the query builder only,
  never raw `sql` holding a value (see the last decision below).

**For the screens issue (#33):**

- Every result's `message` can be shown as it is. `refused` has four messages under one code
  (busy, ten minutes, a day, the address): show the message, do not write your own.
- A successful sign-in or redeemed reset returns the `User`; sign the browser in through
  `signInAs`. After `redeemPasswordReset` all that person's sessions are gone, this browser's
  included.
- After `setCredentials` write the returned row into `locals.user`.
- Showing a friend's username lets a friend spend the per-username sign-in limit of somebody they
  know (five wrong tries lock that username for ten minutes, thirty for a day). The way out is a
  reset link, which is behind neither limit; a person who is signed in is not affected at all.

## Decision

**[2026-11-27] Accounts: a username and a password, beside invite links and sessions**
What: Each person has a unique username and a password; one person, the owner, can make reset
links. Sessions, invite links, "add another device", sign-in codes and the install hand-off all
stay.
Why: Supersedes **"[2026-11-26] No accounts: invite link + name + server-set cookie"**. A person
was only as durable as one browser's cookie: clearing site data on their only device locked them
out for good, and joining again made a second, empty person. Owner's decision.

**[2026-11-27] scrypt from Node's own crypto: N = 2^17, r = 8, p = 1**
What: `crypto.scrypt` (asynchronous only), 32-byte key, 16-byte random salt,
`maxmem = 256 * N * r`, stored as `scrypt$N$r$p$salt$hash` with salt and hash in base64url.
Verification parses the stored parameters and refuses anything outside N a power of two from 2^14
to 2^18, r = 8, p up to 3; it compares with `timingSafeEqual`. A successful sign-in replaces a
hash made at another cost with one at today's.
Why: No new dependency, and Node 22 has no `crypto.argon2`. Measured on the home server
(2026-11-27, Node 22.22.3, Ryzen 5 3500U, 8 logical CPUs):

| Condition                                 | One hash                             |
| ----------------------------------------- | ------------------------------------ |
| Machine near idle (1-minute load 0.2–0.3) | 395–434 ms, median 412 ms; +129 MiB  |
| All 8 CPUs busy                           | 800–1138 ms, median 859 ms           |
| Default `maxmem`                          | refused above N = 2^14               |
| `maxmem = 128 * N * r` exactly            | refused (scrypt needs a little more) |

**[2026-11-27] At most two hashes at once, eight waiting, the rest refused**
What: `withHashSlot` in `accounts/hash-gate.ts`. Everything a request hashes happens inside one
slot (verify, then hash again); a full queue answers `refused` ("Catchup is busy right now. Try
again in a moment.") with nothing hashed, counted or written.
Why: scrypt runs on Node's pool of four threads, which file reads share. Measured with a file
read looping beside the hashes: two at once, worst read 2 ms; four at once, 524 ms; twelve at
once, 1697 ms, and 513 MiB. Two at once peaks at about 257 MiB and leaves two threads free.

**[2026-11-27] Hash first, then one synchronous transaction that decides again**
What: Every function that hashes does its cheap checks, awaits the hash, then runs one
`immediate` transaction that decides again and writes. Whether a username is taken is decided in
the end by the unique index (`SQLITE_CONSTRAINT_UNIQUE` on `users.username`), which rolls the
whole transaction back: a join creates nobody, a reset link stays unused.
Why: better-sqlite3 refuses a transaction function that returns a promise, and 0.4 s is far too
long to hold the write lock. The look taken before the hash only saves a hash; it cannot be the
decision.

**[2026-11-27] Wrong sign-in tries are limited per username and per address**
What: Per username, whoever tries and from wherever: 5 wrong in 10 minutes (key
`sign-in:<username>`) and 30 in 24 hours (`sign-in-day:<username>`), counted the same for a
username nobody has. Per client address: 20 in 10 minutes (`sign-in-address:<address>`), not
applied when the address is `'unknown'` (`UNKNOWN_ADDRESS`, exported by `client-address.ts`).
Read before anything is hashed, and again after waiting for a slot; counted only for wrong tries;
cleared by nothing. Text that could not be a username is wrong without a hash and counts against
the address only. A wrong current password in `changePassword` has its own limit, 5 in 10 minutes
per person (`change-password:<userId>`). Redeeming a reset link is behind none of them.
Why: A guesser changes address freely, so the username's limit cannot be keyed on it; and it must
not tell whether a username exists. `'unknown'` is what every visitor shares when the proxy sends
no address: limiting it would let twenty wrong tries by anyone lock everybody out. Arbitrary text
is not made a key because it may be any length and the limiter keeps its keys in memory.

Observed on 2026-11-27, after the public address went live: a request through Tailscale Funnel to
a route that calls `clientAddress` produced no "address header absent" warning in the container
log, so Funnel was forwarding the visitor's address at that time. (This replaces "Not verified"
in `docs/changes/10-deploy.md`.)

Residual risk, if that ever stops: with the address `'unknown'` nothing but the hashing gate
bounds wrong tries spread over many different usernames, so somebody rotating usernames could
keep sign-in answering "busy" for everyone while they do. The log line "Could not read the
visitor's address" is the sign to look for.

**[2026-11-27] Typed text is measured before it is normalised**
What: A username of more than 256 UTF-16 units as typed, or a password of more than 2,048, is
refused with the ordinary "too long" answer by `checkUsername` and `checkPassword` before
`normalize` is called on it. `verifySignIn` answers `wrong` for either, with no hash, counted
against the address only (as for text that cannot be a username); `changePassword` answers
`wrong_current` for such a current password, without a hash, and counts it.
Why: Normalising and counting is work on the server's one thread, outside the hashing gate. One
request body at the size limit (512 KiB) filled with U+FDFA, which becomes 18 characters under
NFKC, held it for about a second in review. Measured over all of Unicode, 20 normalised
characters never need more than 120 units of input and 200 never more than 1,200, so the caps
refuse nothing that could have been accepted.

**[2026-11-27] The limiter sweeps expired keys at most once a minute**
What: `rate-limit.ts` still sweeps only above 5,000 keys, but no more than once a minute; an
expired window counts as absent whether or not it has been swept, so no answer changes.
Why: `sign-in-day:<username>` is the first key that lives 24 hours and is chosen by the visitor.
With the map held above the mark by such keys, every `allow()` read all of it (3.3 ms per call at
60,000 keys in review, three calls per wrong sign-in).

**[2026-11-27] Accepted as they are**
What: Five behaviours that were looked at in review and left.

- A known username can be kept locked by five wrong tries every ten minutes (thirty a day), and
  an empty or over-long password is a wrong try that costs the guesser nothing. A redeemed reset
  link gets the person in on that browser; their other devices stay refused until the window
  ends, because nothing clears a count.
- A signed-in member can keep the hashing gate busy with their own correct password (sign-in, or
  `changePassword`, two hashes each): right tries are never counted. Everyone else then gets
  "busy" while it lasts.
- Turkish dotted and dotless i give different usernames: `İstanbul` is stored as `i` + U+0307 +
  `stanbul`, which is not `istanbul`, and `ISIK` is not `ısık`. Lower-casing here follows no
  locale. The sign-in field's `autocapitalize="none"` (issue #33) makes it unlikely to matter.
- Eight spaces are a valid password: a password is never trimmed and has no composition rules.
- After a future change of cost, an account whose hash is still at the old cost answers a wrong
  password faster than a username nobody has (which is hashed at the current cost), until its
  owner has signed in once and the hash is replaced. Whoever raises N should know that sign-in
  tells such accounts from nobody for that while.
  Why: The first two are the price of limits that cannot be reset by a guesser and of not limiting
  people who know their password; the lockout's way out is a reset link. The others follow from
  rules the owner chose (no locale, no composition rules) or cannot arise while every hash has one
  cost.

**[2026-11-27] The owner is whoever joined first; reset links are the only recovery**
What: `users.is_admin`, set once by the migration for the earliest person and at join for the
first account of a fresh install. `createPasswordReset` and `listPeopleForAdmin` read it from the
database themselves. A reset link is a 256-bit token, stored hashed, valid 24 hours, single use
through one conditional `UPDATE ... RETURNING`; a new one replaces that person's unused ones;
redeeming signs the person out everywhere and deletes their unused sign-in links and codes.
Changing a password does the same for every session but the one asking.
Why: No email, by design, so somebody has to hand the link over. For the owner there is
`scripts/reset-link.mjs`: a shell on the box already owns the database, so it is no new secret.
It runs where only `build/` exists, so it repeats how a token and its row are made;
`reset-link-script.spec.ts` redeems its link through the app to keep the two from drifting. It
prints names with control and format characters replaced by `?` (a display name may hold
anything), and of a database failure only SQLite's code.

**[2026-11-27] Nothing secret in an error: query builder only in the accounts module**
What: `src/lib/server/accounts/` never logs and never builds a query with raw `sql` holding a
value.
Why: Checked on drizzle-orm 0.45.4 with better-sqlite3 13: a failure of a query made with the
builder arrives as a plain `SqliteError` whose message names a column
(`UNIQUE constraint failed: users.username`) and carries no value, so it is safe to rethrow and
to log under a reference. A failure of `db.run(sql...)` is wrapped in an error whose message
contains the query's text.
