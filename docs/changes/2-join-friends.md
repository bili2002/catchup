# 2 — Join by invite link, friends list and profile

## Status

People can now get in and connect:

- **`/join/<token>`** — a friend's invite link. Signed out: a name field, then an account, a
  session and a friendship with the inviter. Signed in: one "Connect" button. `?next=/path` is
  followed afterwards when it is a path on this site. `/join/<SETUP_TOKEN>` creates the first
  account while nobody has joined.
- **`/friends`** — my friends with "Remove", my invite link with Share, and "Get a new link".
- **`/settings`** — name, phone and "how to reach me" note; "Add another device" (a 15-minute
  sign-in link); "Sign out of this device".
- **`/device/<token>`** — a sign-in link. Opening it shows "Sign in as «Name»"; only the button
  signs in.
- **Shared components:** `ShareButton.svelte` (share sheet, else clipboard, else a field to copy
  by hand) and `ConfirmDetails.svelte` (an action behind a second, deliberate tap).
- **Domain:** `src/lib/server/friends/invites.ts` (`findUserByInviteToken`, `rotateInviteToken`,
  `lookUpInvite`, `joinByInvite`), `src/lib/server/client-address.ts` (`clientAddress`) and
  `peekDeviceLinkUser` beside `peekDeviceLink` in `src/lib/server/auth/device-links.ts`.
- **`src/lib/safe-next.ts`** — `safeNext(next)`: the rule for a `next` path.
- **Tests:** `e2e/hydration.ts` adds `hydrated(page)` for browser tests that click something only
  the page's scripts make work.

The first-account path has unit tests only: the browser tests share one database and cannot set
`SETUP_TOKEN` for the server. Try it by hand on an empty database.

## Decision

**[2026-11-26] The bad-invite limit refuses bad links only; a real link always works**
What: `lookUpInvite` looks the token up first and counts only tokens that lead nowhere, 10 per
client address per 10 minutes; the next ones get a 429. A link that exists is never refused.
Why: Invite tokens are 256 random bits, so slowing guesses down buys nothing, while refusing
every request from an address would let eleven stale links lock everybody behind that address
(an office, or every visitor if the proxy's address header is misconfigured) out of joining. The
cost: the limit does not slow guessing of a weak `SETUP_TOKEN`, so make that one long and random.

**[2026-11-26] A rate limit never fails because the visitor's address is unknown**
What: Rate limits are keyed on `clientAddress(event)`, which returns `'unknown'` (one shared
bucket) when `event.getClientAddress()` throws, and logs the cause once per process.
Why: With `ADDRESS_HEADER` set, SvelteKit throws when the proxy did not send that header, which
would turn every rate-limited screen into an error page.

**[2026-11-26] Typed sign-in codes are not accepted at `/device/<token>`**
What: A token of exactly 8 characters is treated there as a dead link, without a database query.
Why: The typed code is about 40 bits and is safe only behind the rate limit on the screen that
redeems it. `peekDeviceLink` confirms a guess as well as redeeming does, so the link address
would otherwise be a way around that limit.

**[2026-11-26] Redeeming a sign-in link as the person already signed in keeps their session**
What: The link is used up, but the browser's session is replaced only when it belongs to someone
else (or there is none).
Why: Revoking a session deletes its push subscriptions; doing that to swap one session of a
person for another of the same person would silently switch their notifications off.

**[2026-11-26] Confirm steps are `<details>` elements, not script state**
What: "Remove", "Get a new link" and "Sign out of this device" open their warning with a
`<details>` (`ConfirmDetails.svelte`); the button inside it posts the form.
Why: They work before the page's scripts have loaded and without them, on a slow phone as well
as in the browser tests.

**[2026-11-26] An action that changes the signed-in person's row updates `locals.user` too**
What: `rotate` on `/friends` and `profile` on `/settings` write the new values into
`event.locals.user` as well as the database.
Why: After a plain form post (no scripts, or a tap before they started) SvelteKit runs the hook,
the action and then the loads on one event, so the loads, the layout's included, would draw the
page from the row as it was before the action: the old invite link shown as the new one, old
profile values that a second Save would write back. Browser tests with scripts switched off
cover it.

**[2026-11-26] A `next` path is printable ASCII only**
What: `safeNext` returns `/` for anything with a character outside `!` to `~`, as well as for
anything that is not a single-slash path.
Why: `redirect()` refuses a location that cannot go in a header as it is, and it would do so
after the account had been made. Paths in this app are ASCII; a caller with anything else
percent-encodes it first.

**[2026-11-26] Profile fields are saved one by one from one form**
What: `/settings` has one Save button; its action calls `updateProfile` once per field and
returns the refused fields with their reasons.
Why: A phone number without a country code must not stop the name being saved, and three Save
buttons are clumsy on a phone.
