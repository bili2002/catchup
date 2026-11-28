# Decisions

Format per entry:
**[YYYY-MM-DD] Decision title**
What: what we decided
Why: the reasoning / constraint that drove it

An entry that a later one replaces is kept and marked "Superseded".

---

## Scope (before wave 1)

**[2026-11-26] A web page (PWA), not a native app**
What: Mobile-first SvelteKit site that can be added to the Home Screen.
Why: Most friends are on iPhone; the owner wants no App Store step. Every direct competitor found
is native and mostly iOS-only.

**[2026-11-26] Claimable slots are the core mechanic**
What: Post a time window; the first friend to claim it gets the call. One claimer per slot.
Why: The owner's own idea, and the market scan found no product with it: the others are "free
now" toggles or shared calendars. "Me too" backup claimers are deferred.
Superseded in part: "one claimer per slot" by "A slot can have more than one person besides its
owner" (2026-11-27). Claiming itself is unchanged.

**[2026-11-26] Per-friend connections, not one shared group**
What: Each person has a personal invite link; opening it makes the two people mutual friends. A
slot is visible only to its owner's friends.
Why: Owner's choice at the scope gate (research had recommended one shared circle as simpler).

**[2026-11-26] Feed first; push is opt-in; share link as the universal channel**
What: The feed is the home screen. Push notifications are opt-in. Every slot has a "share" button
that drops a link into an existing chat (WhatsApp etc.).
Why: iPhone web push only works after Add to Home Screen (about five manual taps), so some friends
will never get push. The share link reaches every phone with no install.

**[2026-11-26] Unclaimed slots vanish quietly**
What: No response counts, no history of unclaimed slots; expired slots disappear for everyone.
Why: The social cost of visibly unanswered availability is the best-supported reason earlier apps
(Free, Down to Lunch) faded.

**[2026-11-26] Day-grouped feed instead of a calendar grid in wave 1**
What: Feed sections Today / Tomorrow / This week. Week-grid calendar deferred.
Why: Owner's choice; with around ten friends a time-sorted feed already works as the calendar.
Superseded: the headings by "The feed's headings are 'Now', 'Later today', 'Tomorrow', then one
per day" (2026-11-26); the deferred grid by "A week grid beside the feed" (2026-11-27).

**[2026-11-26] Stack: SvelteKit + adapter-node, SQLite (better-sqlite3 + Drizzle), web-push**
What: One Node process serves UI, API and push fan-out.
Why: SQLite's single writer makes the claim a one-line conditional UPDATE; `web-push` is the
reference library and needs Node crypto; file-based routes give parallel workers clean separation;
zero cost.

**[2026-11-26] Hosting: Docker on serverche, public through Tailscale Funnel on port 10000**
What: https://serverche.tail8236e9.ts.net:10000 → container on 127.0.0.1:8083.
Why: Owner's choice; free, no new account, same deploy habits as tracker-app and hush. Funnel
allows only ports 443 / 8443 / 10000; 443 serves tracker-server and 8443 is reserved for hush.
Caveat: installed Home Screen apps and push subscriptions are bound to this address. Moving later
means every friend reinstalls.

**[2026-11-26] No accounts: invite link + name + server-set cookie**
What: HttpOnly, Secure, SameSite=Lax cookie with a rolling one-year expiry; only token hashes
stored. A logged-in device can mint a one-time "add device" link.
Why: Lowest friction for non-technical friends. iOS keeps Home Screen app storage separate from
Safari, so the add-device link is also how a friend moves their identity into the installed app.
Superseded by "Accounts: a username and a password, beside invite links and sessions"
(2026-11-27). The cookie and the add-device link stay.

**[2026-11-26] Browser tests run in Docker; the local green gate is the merge gate**
What: `npm run test:e2e:docker` runs Playwright inside the official Playwright image. The gate is
check + lint + unit + build + that script, run locally by the worker.
Why: The box lacks Chromium's system libraries (installing them needs sudo), and GitHub Actions
refuses to start jobs for this private repo because of an account billing problem. The CI workflow
stays in the repo and works again once billing is fixed or the repo is made public.

## Wave 1 (issues #1–#10)

### Foundation (#1)

**[2026-11-26] Expected failures are returned, not thrown**
What: Domain functions return `Result<T, Code>` from `src/lib/server/result.ts`
(`{ ok: true, value }` or `{ ok: false, error: { code, message } }`) for anything a person can
cause (a name that is too long, a phone number without a country code). `message` is written for
the person and can be shown as is. Broken invariants and database errors still throw.
Why: Screens must show the real cause next to the field it concerns, and a typed code lets them do
that without matching on message text.

**[2026-11-26] SQLite runs in WAL mode with foreign keys on; the server is the only migrator**
What: `openDb()` sets `journal_mode = WAL`, `foreign_keys = ON` and a 5-second busy timeout.
`migrateDb()` runs the Drizzle migrations with foreign keys switched off, switches them back on
and throws if `PRAGMA foreign_key_check` then finds a row pointing at nothing. Only the server
(`getDb()`) migrates; browser tests wait for `/health` before seeding.
Why: WAL lets a second process (the browser-test seed, a backup) read and write beside the server.
Two processes migrating the same empty file at once can both try to create a table. Backups must
copy the `-wal` and `-shm` files with the database. Foreign keys are off during migrations because
Drizzle runs them in one transaction, where SQLite ignores the `PRAGMA foreign_keys=OFF` that
drizzle-kit writes into a table rebuild; left on, the rebuild's `DROP TABLE` cascades and deletes
every child row.

**[2026-11-26] The typed sign-in code is the one exception to the 128-bit rule**
What: `createDeviceLink(..., { short: true })` returns 8 characters from a 31-letter alphabet
(about 40 bits). Every other id is 128 random bits and every other token 256.
Why: A person has to read it off one screen and type it on another. It is safe only with a short
lifetime and a rate limit where it is redeemed.

**[2026-11-26] Sessions roll forward hourly, and end after 400 idle days**
What: `last_seen_at` and the cookie's one-year expiry are refreshed at most once an hour per
session, by one conditional UPDATE. The hourly cleanup deletes sessions not used for more than 400
days, along with their push subscriptions.
Why: Rolling expiry without a database write and a `Set-Cookie` header on every response. The
cookie cannot outlive a year unused, so a session idle for longer is only a stolen-token risk.

**[2026-11-26] Deleting a person does not reopen the slots they had claimed**
What: The foreign key only clears `claimed_by`; the slot stays `claimed` with no claimer. Nothing
deletes people yet.
Why: A foreign key cannot change another column. Whoever adds account deletion must vacate that
person's claims (`vacateClaim` in `slots/seats.ts`, which also promotes a joiner and erases the
chat) in the same transaction as the delete, the way `removeFriendship` does for a pair.

**[2026-11-26] Unexpected errors are logged under a reference the person can quote**
What: `handleError` in `src/hooks.server.ts` logs the cause of any unexpected error with a short
random reference and shows "Something broke on our side (ref ABC123)". Expected errors, thrown
with `error(status, message)`, show their own message.
Why: The real cause of a bug may hold private data, so it stays in the log; the reference ties
what a friend reports to the log line.

**[2026-11-26] Unfriending reopens live claims between the two people**
What: `removeFriendship` puts any claimed, not-yet-ended slot between the pair back to `open` with
the claimer cleared, in the same transaction, and does not record a releaser. (Since group calls:
a joiner takes the claimer's place when there is one; see "Giving a slot back promotes the
earliest joiner".)
Why: The owner's remaining friends should be able to take the slot, and the owner should not be
shown the name of someone they are no longer connected to.

**[2026-11-26] The browser's time zone travels in a script-written `tz` cookie**
What: The layout writes the browser's IANA zone to a `tz` cookie on every visit; the server renders
in that zone, falling back to the zone stored on the person, then UTC, and keeps `users.tz` up to
date from it.
Why: The server needs the zone to render times and to word notifications. Safari keeps
script-written cookies for only a week, hence the rewrite on each visit and the stored fallback.

### Join and friends (#2)

**[2026-11-26] The bad-invite limit refuses bad links only; a real link always works**
What: `lookUpInvite` looks the token up first and counts only tokens that lead nowhere, 10 per
client address per 10 minutes; the next ones get a 429. A link that exists is never refused.
Why: Invite tokens are 256 random bits, so slowing guesses buys nothing, while refusing every
request from an address would let eleven stale links lock everybody behind that address out of
joining. The cost: the limit does not slow guessing of a weak `SETUP_TOKEN`, so make that one long
and random.

**[2026-11-26] A rate limit never fails because the visitor's address is unknown**
What: Rate limits are keyed on `clientAddress(event)`, which returns `'unknown'` (one shared
bucket) when `event.getClientAddress()` throws, and logs the cause once per process.
Why: With `ADDRESS_HEADER` set, SvelteKit throws when the proxy did not send that header, which
would turn every rate-limited screen into an error page.

**[2026-11-26] Typed sign-in codes are not accepted at `/device/<token>`**
What: A token of exactly 8 characters is treated there as a dead link, without a database query.
Why: The typed code is about 40 bits and is safe only behind the rate limit on the screen that
redeems it. `peekDeviceLink` confirms a guess as well as redeeming does, so the link address would
otherwise be a way around that limit.

**[2026-11-26] Redeeming a sign-in link as the person already signed in keeps their session**
What: The link is used up, but the browser's session is replaced only when it belongs to someone
else (or there is none).
Why: Revoking a session deletes its push subscriptions; doing that to swap one session of a person
for another of the same person would silently switch their notifications off.

**[2026-11-26] Confirm steps are `<details>` elements, not script state**
What: "Remove", "Get a new link", "Sign out of this device" and every other confirm open their
warning with a `<details>` (`ConfirmDetails.svelte`); the button inside it posts the form.
Why: They work before the page's scripts have loaded and without them, on a slow phone as well as
in the browser tests.

**[2026-11-26] An action that changes the signed-in person's row updates `locals.user` too**
What: Actions such as `rotate` on `/friends` and `profile` on `/settings` write the new values
into `event.locals.user` as well as the database.
Why: After a plain form post SvelteKit runs the hook, the action and then the loads on one event,
so the loads would draw the page from the row as it was before the action: the old invite link
shown as the new one, old profile values that a second Save would write back.

**[2026-11-26] A `next` path is printable ASCII only**
What: `safeNext` returns `/` for anything with a character outside `!` to `~`, as well as for
anything that is not a single-slash path.
Why: `redirect()` refuses a location that cannot go in a header as it is, and it would do so after
the account had been made. Paths in this app are ASCII; a caller with anything else
percent-encodes it first.

**[2026-11-26] Profile fields are saved one by one from one form**
What: `/settings` has one Save button; its action calls `updateProfile` once per field and returns
the refused fields with their reasons.
Why: A phone number without a country code must not stop the name being saved, and several Save
buttons are clumsy on a phone.

### Slot rules (#3)

**[2026-11-26] Every slot leaves the server through one visibility function**
What: `listFeed` and `getSlotForViewer` both pass each row through one unexported `classify`,
which builds the answer field by field. A slot is seen by its owner and its owner's friends only;
a slot that has ended is seen by nobody; a cancelled slot only by those who were on it, until its
end; the claimer's name only by the owner (since group calls, also by the people on the call and
the mutual friends it is opened to); phone numbers only between people on the call who are
friends. There is no export that returns a slot whoever is asking.
Why: Several screens, the share flow and push all read slots. One place to get the privacy rules
right, and types (`taken` has no name field) that stop a screen from showing what it was never
given. The share flow and push read the `slots` table themselves under their own rules.

**[2026-11-26] A name or contact detail is shown only while the two are still friends**
What: The owner sees `mine-released` (with who gave the slot back) and `mine-claimed` (with the
claimer's name and contact details) only while that person is their friend. Otherwise a released
slot shows as plain `mine-open`, and a claimed one is not shown to its owner at all.
Why: Unfriending reopens live claims but leaves `released_by` on the row, and a friendship may one
day end some other way. Contact details are the most sensitive thing these functions return, so
each view checks for itself.

**[2026-11-26] Claiming is one statement, friendship included**
What: `claimSlot` runs a single `UPDATE … WHERE id = ? AND status = 'open' AND ends_at > now AND
owner_id <> claimer AND EXISTS (the two are friends)`, and the claimer wins only if exactly one row
changed. A read afterwards only chooses the refusal.
Why: Nothing can come between the friendship test and the claim, even with a second process
writing to the database.

**[2026-11-26] Refusals that screens must not show as errors (slots)**
What: `claimSlot` → `already_yours` (a double tap): treat as success. `releaseSlot` → `not_found`
straight after the caller's own release: treat as "already done". `claimSlot` → `ended` and
`not_visible`: the same "That one's gone" for both; `not_visible` covers "no such slot", "not a
friend's" and "cancelled", so a guessed id tells a stranger nothing.
Why: The first two are retries of something that succeeded. The last keeps what a person can
learn about a slot the same before and after the hourly cleanup deletes it.

**[2026-11-26] An overlap refusal says which slot is in the way**
What: `createSlot`'s `overlap` error carries `clash: { id, startsAt, endsAt }`, the earliest of the
owner's open or claimed slots that the new window overlaps. Its message has no clock time.
Why: The domain layer does not know the viewer's time zone. The post screen formats the range and
can link to that slot.

**[2026-11-26] A slot may start in the past, but must have 10 minutes left**
What: `createSlot` accepts a start before `now` as long as the end is at least 10 minutes away;
with less it answers `too_little_left`.
Why: "Free now" has already started by the time the request arrives. A slot with a moment left
would notify every friend for nothing.

**[2026-11-26] Claiming does not look at the claimer's own plans**
What: A person can claim two slots that overlap, or one that overlaps a slot they posted. Only the
owner's own slots are kept from overlapping.
Why: Not asked for. If it becomes a problem it is a product decision about what the claimer should
be told, not a silent refusal.

### Post a slot (#4)

**[2026-11-27] "Now" is worked out on the server at the tap; "Tonight" posts the hour its button showed**
What: A "now" preset posts only its name, and the action takes the window from the server's clock,
from the start of the current minute. The "Tonight" button posts the start of the hour written on
it. With scripts running, the screen works its labels out again each minute, on the server's clock.
Why: "Now" has to mean the moment of the tap, also on a page that was left open or never got its
scripts. A named clock hour is a promise: a page that says 18:00–19:00, tapped at 18:01, must not
quietly post 19:00–20:00.

**[2026-11-27] The note goes with the custom row, not with a preset**
What: The presets and the custom row are two forms. A preset tap posts no note.
Why: In one form, the Go key in the note field would fire the form's first button ("Now · 30
min"). A preset is the no-typing path; a note is typing.

**[2026-11-27] Before scripts run the start list holds the whole day**
What: The page arrives with all 96 start times and the next one selected. Once scripts run,
choosing today leaves out the times that have passed. A passed time posted before that is refused
by the slot rules, beside the start field.
Why: Which start times are in the past depends on the chosen day, and a page without scripts
cannot follow that field.

**[2026-11-27] Asking twice for exactly the same slot is one slot**
What: When `createSlot` refuses a post as overlapping a slot with the very same start, end and
note, the action sends the person to that slot's page as if the post had just made it, and friends
are not notified again. The same time with a different note is an ordinary overlap refusal.
Why: That is a second tap before the first answer arrived. The person asked for a slot and has
it. A different note is a different wish: sending them to the old slot would drop what they typed.

**[2026-11-27] "Has the poster been asked how to be reached" is read from the profile**
What: The contact step showed whenever the poster had neither a phone number nor a reach note.
Why: The point of the step was that a claimer can reach the owner, so the profile was the fact that
mattered, and it needed no new column.
Superseded by "Nobody is asked how to be reached; the phone number is optional" (2026-11-27).

### Feed (#5)

**[2026-11-26] The feed's headings are "Now", "Later today", "Tomorrow", then one per day**
What: A slot under way is under "Now" whatever day it began on. The days after tomorrow are named
by weekday; the seventh day, which has today's weekday, gets a short date ("Thu 3 Dec").
Why: "Who can I call right now" is the first question the screen answers, and it is a different one
from "who is free tonight". One heading per day keeps the feed readable as a calendar.

**[2026-11-26] The server cuts the feed into sections; the page only draws them**
What: The page's load calls `feedSections` with the server's clock and the viewer's zone, and the
page keeps no clock of its own. Between two refreshes (30 seconds) the page can be that much
behind; tapping "Claim" on a slot that just ended leads to "That one's gone".
Why: One clock decides both which slots are visible and where they are filed, and a phone with a
wrong clock sees the same feed as everyone else.

**[2026-11-26] "Claim" on a card is a plain form post, with no handling of its own**
What: The card's form posts to `/slots/<id>?/claim` without scripts involved. The slot page
answers every outcome, the lost race included.
Why: It works before the page's scripts have loaded, and every answer to a claim already lives on
the slot page.

### Slot page (#6)

**[2026-11-26] Every slot action answers with a redirect to the slot page, whatever the rules said**
What: The slot page's actions never return a failure or an error page (the chat's refused message
is the exception, kept in the field). They redirect to `/slots/<id>`, and the page shows the slot
as it now is for that viewer. Flags such as `?lost=1`, `?released=1`, `?cancelled=1`,
`?claimed=1` (and since group calls `?full=1`, `?left=1`, `?kept=1`, `?changed=1`) say what just
happened, and count only while the slot is in the state that action leaves behind.
Why: The page as it now is happens to be the right answer to every refusal. A screen that posts
here from elsewhere needs no failure handling, reloading the result cannot post again, and a flag
typed by hand tells nobody anything about a slot.

**[2026-11-27] An owner's stale page cannot cancel a call that was claimed in the meantime**
What: The cancel form posts which state its warning was written for (`expected`: `open` or
`claimed`). If it says `open` and a friend has claimed the slot since, `?/cancel` cancels nothing
and redirects to `?claimed=1`: "«Name» just claimed this — cancel again if you still need to". The
look and the cancel are one database transaction.
Why: Once somebody has the call, cancelling calls their call off, and the owner had no way to know
from a page up to 15 seconds old (any age without scripts).

**[2026-11-27] A form post that never reached its action leaves the page in place**
What: `enhanceInPlace` handles the one case `enhance` handles badly. When a post got no action
result (offline, no answer, refused before the action ran), the page stays, a status line by the
button says why, and the button can be tapped again. An error raised by the action itself still
goes to the error page.
Why: `enhance` alone shows the error page, whose "Try again" reloads, which offline ends on the
browser's "no connection" page: on the slot page that took the call buttons away from someone on a
train. Use `enhanceInPlace` for any new scripted form.

**[2026-11-26] The race loser's sentence is repeated in the page, and a test holds the two together**
What: `LOST_RACE_MESSAGE` in `slot-page.ts` is the same text as `claimSlot`'s `already_claimed`
message. A unit test makes a real lost race and compares them.
Why: A redirect cannot carry the rule's message, and putting text from the address onto the page
would let anyone craft a link that shows their own words.

**[2026-11-26] A page asks `/health` before it refreshes itself**
What: `autoRefresh` fetches `/health` first, waiting 5 seconds at most, and calls `refreshAll()`
only if that answers.
Why: When the request behind `refreshAll()` fails, SvelteKit loads the whole page again, which on
a phone that has just lost signal is the browser's "no connection" page. The check narrows the
window, it does not close it. Anything that refreshes on a timer uses `autoRefresh`.

**[2026-11-26] Every sentence about a slot names the day**
What: "Ana is free 18:00–19:00 today", "… tomorrow", "… on Friday". A slot already under way is
"today", also when it began before midnight.
Why: A slot can be posted up to seven days ahead, so a time alone is not enough to act on.

**[2026-11-26] The owner sees an acknowledgement after cancelling, not the neutral page's wording**
What: After `?/cancel` the owner reads "Cancelled — your friends won't see it any more". Opening
the same address later shows "That one's gone", like any slot they cannot see.
Why: The slot rules hide a cancelled slot from its owner too, and "see who else is free" is an odd
thing to be told about a slot one has just cancelled.

### Share (#7)

**[2026-11-27] The link preview is drawn on the join screen, not on the slot page**
What: A signed-out request for `/slots/<id>?via=<token>` is answered with a 303 to
`/join/<token>?next=/slots/<id>`, and the join screen carries the Open Graph tags when `next` names
a slot of the inviter's that is open and has not ended.
Why: Apps that draw previews fetch the link signed out, get the redirect (which has no head) and
follow it, so the tags are put where they end up. The alternative was a second join form on the
slot page.

**[2026-11-27] Whether a shared link offers to join or connect depends on the token alone**
What: The offer is made when `via` is somebody's current invite token and the viewer is not that
person or their friend, whatever the slot in the address is. `resolveShare` reads no slot.
Everything about the slot itself needs the slot to be that person's own (the preview; the slot page
after connecting, through the ordinary slot rules).
Why: The hourly clean-up deletes ended unclaimed slots, so an old link often has no row. An offer
that depended on the row would also tell a link holder, a day later, whether anybody took the call.
And the offer gives nothing the same token does not already give at `/join/<token>`.

**[2026-11-27] Opening a shared link changes nothing; only a button does**
What: A GET of a shared link creates no friendship and no account, and counts against no rate
limit. Connecting is a form post.
Why: Chat apps fetch every link posted into them, some more than once, and browsers preload.

**[2026-11-27] The connect screen and the preview say as little as they can**
What: "«Name» shared this with you" carries the sharer's name and nothing of the slot. The preview
has the owner's name and the note and nothing else, only while the slot is open and not ended. The
slot page's data carries `share` only on the owner's own open slot. No time in the preview, no
`og:url`, and the one link that leaves the site passes no referrer.
Why: The join screen with the preview is readable signed out by anybody with the address, and the
address holds an invite token.

**[2026-11-27] "my time" goes by the clock, not by the zone's name**
What: The shared sentence says "my time" when some friend's stored zone is at a different UTC
offset from the owner's at the start or the end of the slot. Unknown zones are left out.
Why: Two zone names can be one clock; saying "my time" to friends who all read the same time is
noise. The end counts because a slot can run across a clock change in one of the two places.

**[2026-11-27] A slot link's join screen asks "Already joined?" before it asks for a name**
What: On `/join/<token>?next=/slots/<id>` the "Already joined?" line comes directly under the
heading. It goes by the address alone. (Since accounts it reads "Already joined? Sign in", linking
to `/welcome` with the join address as `next`.)
Why: A slot link goes into a chat of people who mostly have joined; any of them opening it where
they are not signed in is shown a name field, and typing a name there makes a second person.

### Installable app (#8)

**[2026-11-27] The installed app gets its person through a one-time code in the manifest's address**
What: A manifest code is an ordinary device link (256-bit token, single use, 7 days) that
remembers the session that made it, kept in an HttpOnly cookie (`catchup_install`) because the
database has only its hash. It is given again on every page view while it has 3 days or more left,
then replaced; the old one stays good until its own end. A session never has more than 3 unused
codes.
Why: Browsers fetch a manifest without cookies, and on an iPhone the Home Screen copy starts with
empty storage, so the address is the only thing that can carry who it is.

**[2026-11-27] Only browsers whose installed app starts signed out get the code**
What: The layout puts `?c=` on the manifest link only when the User-Agent says iPhone, iPad or
iPod, or Macintosh without `Chrome/`, `Edg/` or `Firefox/` (Safari on a Mac, because an iPad in
desktop mode sends the same string).
Why: Elsewhere the installed app shares the browser's cookies, so a code would do nothing, would
never be used up, and a changing `start_url` makes Chrome rewrite the installed app (on Android
sending the live code to Google's packaging service).

**[2026-11-27] What limits a manifest code, since it can sign somebody in**
What: It appears only in the signed-in person's own page, never in a page address in the browser.
The error log names routes, not addresses. The manifest echoes only a live manifest code of the
right shape; no GET uses a code up; signing out deletes the session's unused codes; a code whose
session is revoked is dead. Pages that carry a code are `private, no-cache`.
Why: A device link is the whole account. Left knowingly: an injected script, a saved copy of a
signed-in page on Apple devices, the "Add to Home Screen" sheet showing the start address, and
that a manifest code is known only by having a `session_id` (nothing else may pass `sessionId` to
`createDeviceLink`).

**[2026-11-27] The typed code is the way in wherever a link cannot be opened**
What: `/welcome` takes an 8-character code (behind "Have a sign-in code?"). Only wrong tries are
counted, and once an address has had 5 in 10 minutes even a right code is refused. Typed codes are
accepted on `/welcome` only.
Why: A Home Screen app has no address bar. A limit that still let a right code through would only
hide the answers from a guesser. Left knowingly: the limit is per address, so a missing
`X-Forwarded-For` would make it one bucket for everybody.

**[2026-11-27] An app launched at the install guide goes to the feed**
What: `/settings/install`, when running installed as the window's first page with no referrer,
replaces itself with `/`.
Why: If an iPhone ignores `start_url`, it opens the app at the page that was on screen when it was
added, which is usually the guide.

### Push (#9)

**[2026-11-27] Push recipients come from the slot rules, one person at a time**
What: For each candidate the slot is read with `getSlotForViewer` as that person, and the text is
written from what came back.
Why: A notification cannot reach someone who may not see the slot, and cannot say more than the
slot's page would. `slots/index.ts` still has no "slot regardless of viewer" export.

**[2026-11-27] A cap on "A friend is free": at most 2 posts per poster ring their friends in 6 hours**
What: `POSTED_PUSH_LIMIT`, `POSTED_PUSH_WINDOW_MS` in `push/slot-events.ts`. A post over the cap is
in the feed like any other; it rings nobody, and the poster is not told. A post that would ring
nobody is not counted. The count is in memory with a fixed window (a restart forgets it).
Why: Nothing limits how often somebody posts, and too many buzzes is how people come to switch
notifications off for good. The owner is to decide after trying it whether the numbers stay.

**[2026-11-27] Endpoints are restricted to known push services**
What: `PUSH_SERVICE_HOSTS` in `push/subscriptions.ts` (Google's, Mozilla's, Apple's,
Microsoft's). A browser whose push service is not listed is refused with the host named.
Why: The server makes an HTTPS request to whatever address a subscription names; without the list
a signed-in person could aim requests at the home network (and, while the test button existed,
read what came back).

**[2026-11-27] A re-send never signs anybody up**
What: The app re-sends its subscription on every open, marked with the id of the person the
browser remembers turning notifications on. The server refreshes or restores that person's own row;
for anyone else it answers "not subscribed" and the browser drops the subscription.
Why: A browser one person left subscribed must not ring for the next, and signing out turns
notifications off on that device until they are turned on again.

**[2026-11-27] "Turn off" unsubscribes in the browser first**
What: Then it tells the server.
Why: It works with no connection, and the app cannot turn itself back on at the next open.

**[2026-11-27] The push endpoints guard against cross-site posts themselves**
What: They refuse every content type but `application/json` and compare `Origin` with the site's
own; the session cookie is SameSite=Lax besides.
Why: SvelteKit 3.4.1 checks the origin of form content types only.

**[2026-11-27] One spelling per endpoint; keys must be on the curve**
What: An endpoint is stored and looked up as a URL parser writes it back; a subscription's public
key must be a point on P-256.
Why: Case, a `:443` or white space must not make a second row or get round "this one is another
person's", and a bad key would make every send fail.

**[2026-11-27] The push service is told a hash of the slot's id as the `Topic`**
What: Only the latest news about a slot waits for a phone that is off; the topic is a hash, not
the id.
Why: The header travels in clear to Google, Apple or Mozilla, and the id is also the slot's
address.

**[2026-11-27] One thing at a time in the browser**
What: Refresh, turn-on, turn-off and a switch run in turn (`inTurn` in `src/lib/push/client.ts`)
on the one browser object `thisBrowser()` returns.
Why: A slow answer to an old question must not undo what the person did since.

**[2026-11-27] On the notifications screen nothing is `disabled` while a tap is dealt with**
What: `aria-disabled`, further taps ignored, and focus moves to what replaced the tapped control.
Why: Disabling the control just used drops keyboard and screen-reader focus.

**[2026-11-27] Known limits of sending, accepted**
What: A restart drops sends in flight (no retry; the slot is in the feed all the same). An "is
free" notification is never withdrawn: after a claim it stays in other friends' trays and opens
"Taken" (on the owner's phone checklist). The timeout is per silence (10 seconds), one connection
per device.
Why: Web push cannot remove a notification without showing another, and the caps bound the rest.

**[2026-11-27] Left out of push, on purpose**
What: Declarative Web Push (a failed validation drops the message on iOS, untestable here); a
`pushsubscriptionchange` handler (the re-send on every open covers it); changing the VAPID keys
(every subscription would then fail with 401 or 403 and everyone would have to turn notifications
off and on); pruning on `failure_count` (only a 404 or 410 deletes); any prompt outside the
notifications screen and the slot page's one line.
Why: Each is either covered by something simpler or cannot be checked without a device.

### Deploy (#10)

**[2026-11-26] A failed deploy puts back both the previous image and the previous database**
What: `deploy.sh` builds first, then stops the old container, copies the database and starts the
new one. If it does not answer `/health` with 200 in 60 seconds (`HEALTH_TIMEOUT`), the current
database files are moved to `<time>-failed/`, the backup just taken is put back, and the previous
image is started. The image tags move only after `/health` has passed.
Why: The new version may already have migrated the database, and only "old code on old data" is
known to work. Nothing is deleted: the set-aside files hold anything written during the failed
minute.

**[2026-11-26] What a deploy that is cut short does depends on how far it got**
What: Before the old container is stopped: nothing changed. While it is only stopped: it is
started again. After the new one started but before `/health`: the full rollback. After `/health`:
the new version stays. The recovery ignores further signals and does not depend on printing.
Why: Each state has one safe way back. An uncatchable kill can still leave the old container
stopped; running the script again repairs that.

**[2026-11-26] The script refuses to start on an empty database while backups exist**
What: If `catchup.db` is missing while `~/catchup-backups/` holds any folder, the script stops
before building and says how to put a copy back. Starting over on purpose means moving
`~/catchup-backups` aside first.
Why: A deploy on a new, empty database would come up "healthy" and print a fresh setup link,
which looks like every friend's account has been wiped.

**[2026-11-26] Backups and the lock live outside the directory the container can write to**
What: Only `~/catchup-data` is mounted into the container; backups are in `~/catchup-backups`.
Why: A compromised or buggy server could otherwise delete every backup along with the database.

**[2026-11-26] The image is built from a fresh clone, and installs without running scripts**
What: `deploy.sh` clones `origin/<branch>` into a temporary directory; both image stages use
`npm ci --ignore-scripts`.
Why: A clone cannot pick up uncommitted work. npm still runs `node-gyp rebuild` for better-sqlite3,
which stops at once without Python (as in `node:22-slim`); with scripts skipped the prebuilt binary
is loaded as is.

**[2026-11-26] The container runs as the user who deploys, without privileges, on loopback only**
What: `docker run --user <owner's uid>:<gid> --init --cap-drop ALL --security-opt
no-new-privileges -p 127.0.0.1:8083:3000 --restart unless-stopped`. The script creates
`~/catchup-data` itself and refuses to run as root.
Why: The data stays owned by the owner; Tailscale is the only way in; the server needs no Linux
capability.

**[2026-11-26] One deploy at a time**
What: A lock on `~/catchup-backups/.deploy.lock`; a second run exits at once and changes nothing.
Why: Two interleaved runs could back up a half-written database or start two containers.

**[2026-11-26] `ADDRESS_HEADER` makes a missing `X-Forwarded-For` an error, not a fallback**
What: The env file sets `ADDRESS_HEADER=x-forwarded-for` and `XFF_DEPTH=1`; `getClientAddress()`
then throws when the header is missing, and code that needs the address catches that and falls
back to one shared bucket. Observed on 2026-11-27: Funnel forwards the visitor's address.
Why: Otherwise a missing header would be an error page on every route that reads the address.

## Wave 2 (issues #23–#46)

### Group calls (#23, #25, #27)

**[2026-11-27] A slot can have more than one person besides its owner**
What: Supersedes "one claimer per slot". Either the owner or the claimer can open the call to the
people who are friends with both of them (mutual friends), who can then join, up to six people on
the call. The claimer holds `claimed_by`; joiners are rows in `slot_participants`.
Why: Two friends already talking often want a third who knows them both. Asking for a friend of
both keeps anyone from meeting a stranger's name by surprise.

**[2026-11-27] One module knows who is on a call**
What: Only `slots/seats.ts` touches `slot_participants`, and it imports nothing but the schema (and
the chat's store). `peopleOnCall(db, slotId)` is empty unless the slot is `claimed` and takes no
`now`. An `open` slot has no joiners and is not opened; a slot has joiners only while opened; a
cancelled slot keeps its claimer and joiner rows.
Why: The friends module and the chat need the same answer to "who is on this call" without a
cycle, and one reader of the table means one place for its rules.

**[2026-11-27] Every group rule is one `immediate` transaction; claiming is still one statement**
What: `openToMutuals`, `closeToMutuals`, `joinSlot`, `leaveSlot`, `releaseSlot`, `cancelSlot` and
`removeFriendship` each run in one `BEGIN IMMEDIATE`. Call them at top level or inside an
`immediate` transaction, never inside a deferred one that has already read.
Why: The write lock is taken before the first read, so the last seat cannot be taken twice and a
refusal names the real reason. Inside a deferred transaction the inner `immediate` is a savepoint
with no lock and can throw `SQLITE_BUSY_SNAPSHOT`.

**[2026-11-27] Giving a slot back promotes the earliest joiner**
What: When the claimer goes and there are joiners, the earliest (by `joined_at`, then `user_id`)
becomes `claimed_by` with `claimed_at` set to when they joined; `released_by` stays empty; the slot
stays opened, now to the friends of the owner and the new claimer. With no joiners the slot is
open again and `opened_at` is cleared.
Why: A call three people agreed on should not fall apart because one cannot make it. `claimed_at`
goes back to the join so what the promoted person may read of the chat does not shrink.

**[2026-11-27] Only the owner's friendship holds a seat**
What: To join, a person must be a friend of the owner and of the current claimer. After that, a
joiner who stops being the owner's friend loses the seat; one who is not the claimer's friend
keeps it.
Why: A slot is its owner's and visible only to the owner's friends, without exception. The claimer
can change under a joiner through no act of theirs.

**[2026-11-27] What each person sees of an opened catch-up**
What: The owner and the claimer: their view, with `opened` and every joiner. A joiner: `joined`,
with everyone by name. A mutual friend with a seat free: `joinable`, with the claimer's name, the
joiners who are their friends by name and a number for the rest. A full call, or a friend of the
owner only: plain `taken`. Anyone else: nothing. Phone numbers only between people on the call who
are friends (a joiner always gets the owner's).
Why: Opening must tell nobody anything new except the people it was opened to, and only about
their own friends. On a call names pass; how to reach a stranger does not.

**[2026-11-27] Nothing remembers a catch-up that was opened and nobody joined**
What: Closing clears `opened_at`; a slot back to `open` is not opened; the two people get
`opened: true` and an empty list, never a count; the hourly `cleanUp` clears `opened_at` on ended
slots nobody joined.
Why: Asking and not being answered must not look like rejection, to anyone, later.

**[2026-11-27] A former friend gets the answer of a made-up id from every group rule**
What: Someone no longer the owner's friend gets `not_found` / `not_visible` / `not_joined`
whatever they were to the slot and whatever became of it. Friendship is tested first.
Why: Their page shows nothing; a refusal that said "cancelled" or "ended" would tell them more.

**[2026-11-27] Refusals that screens must not show as errors (group)**
What: `joinSlot` → `already_joined`: success. `leaveSlot` → `not_joined`: "already done" (the
owner and claimer never leave, they cancel or give back). `joinSlot` → `not_visible`: one answer
for "no such slot", "not opened" and "not a friend of both". `openToMutuals` → `{ firstTime:
false }`: nobody needs telling again. Never offer Join on a `taken` card; `full` is only for
someone who lost the last seat.
Why: Retries of something that happened, and answers as tight as what the person is shown.

**[2026-11-27] With anyone joined, the owner starts the call**
What: Between two people the claimer calls the owner. From the first joiner on, the owner calls
everyone ("You start the call"), and the claimer reads what a joiner reads ("Ana will call you").
Why: Six people who each wait for another never talk; the owner is the one person everybody on the
call is a friend of.

**[2026-11-27] Nothing says who opened a call, or that anyone took the claimer's place**
What: Both of the two see "Open to mutual friends"; a promoted joiner sees the ordinary claimer's
page; the owner is not told who gave it back. (Notifications can name who opened, since the action
knows.)
Why: The rules keep no record of either, and a screen cannot show what is not kept.

**[2026-11-27] Opening is checked against the name the owner was shown**
What: The owner's open form posts the claimer's display name as its warning showed it; in one
`immediate` transaction the action checks it (`sameName`) and, if someone else holds the slot,
opens nothing and says who has it now (`?changed=1`).
Why: Opening shows the call to the mutual friends of a specific pair, so it must match what the
confirm said. Two friends with the same display name pass for each other; accepted.

**[2026-11-27] Joining always goes through the slot's page**
What: The feed card's Join is a link, not a form post.
Why: The page carries the two lines to read first: who will call, and that a WhatsApp group call
shows everyone's number to everyone.

**[2026-11-27] Group screens' wording under the owner's "minimal" rule**
What: Only the sentences that prevent a mistake: the open confirm, who will call, the WhatsApp
number line, and the group wording of the cancel and release confirms. Never the limit of six,
"nobody joined yet", or a count of zero.
Why: The owner's rule: less text; a limit is shown only when it is met.

**[2026-11-28] Group notifications say who starts the call**
What: Every "is joining" and "can't make it" notification ends with who starts the call, from the
reader's own view; the two-person wording only when it is true.
Why: Who calls changes exactly when someone joins or leaves; a notification that said otherwise
would send the wrong person to the phone.

**[2026-11-28] One notification per catch-up: group news replaces "will call you"**
What: The group kinds keep the tag `slot-<id>` and the slot's hashed topic.
Why: The older line can have become false, and a notification left beside a newer one cannot be
withdrawn. Chat messages are not news about the call's state and use their own tag and topic.

**[2026-11-28] The name of someone who left is read by id, for the people who were there**
What: After a leave or a give-back with promotion, the name is read from `users` and sent only to
people whose seat began before the hook was called.
Why: They had the name on their page a moment ago; later arrivals never did.

**[2026-11-28] Caps on group notifications**
What: The invitation to friends of both: once per slot and claimer, and at most 3 of one owner's
calls in 6 hours. The message to the other of the two: at most 3 per slot and claimer. One
person's joining and leaving: at most 4 per call. A give-back with promotion is uncounted. All in
memory, spent only when somebody would be rung; what is over a count still happens on everyone's
page.
Why: A slot claimed by someone else is another pair with other mutual friends; review measured
open-and-close and join-and-leave loops ringing phones 30 to 60 times. Being rung too often is
what makes people turn notifications off for good.

### Week (#24, #39)

**[2026-11-27] A week grid beside the feed**
What: `/week` draws the feed's slots as a seven-day grid; the feed stays the home screen.
Why: The feed answers "who is free next"; the owner also wants the week at a glance, with its gaps.

**[2026-11-27] The server lays the week out; the page only draws it**
What: The load computes every position in the viewer's zone with the server's clock; the page gets
per block an id, a name or "You", the times, a style and a position.
Why: One clock decides what is visible and where; the page works before its scripts load; notes
and claimers' names stay off a screen that does not show them.

**[2026-11-27] A block's style comes from the slot's view as a plain string**
What: `blockStyle(view: string)` draws an unknown view as "taken".
Why: New views come from other issues; the week must neither stop compiling nor show too much.

**[2026-11-27] The axis shrinks to the hours in use, with guards**
What: An hour either side of what is drawn, at least six hours, 08–23 when empty.
Why: Readable on a phone without scrolling past empty mornings.
Superseded by "The axis is never less than 08–23" (2026-11-28).

**[2026-11-27] Two lanes at every width, and "+N more" takes the second**
What: Where more than two blocks coincide, the extra ones fold with the second-lane blocks they
touch into one "+N more" block linking to the feed.
Why: A phone column is about 100 px; two lanes are a thumb wide each.

**[2026-11-27] The viewer's own slots and agreed calls are placed first**
What: Blocks of style `mine` and `call` take a lane first; the first lane is never folded.
Why: What the viewer has committed to is what they most need to see.

**[2026-11-28] An empty time in the week can be tapped**
What: Tapping empty space in a day's column opens the post screen on that day and quarter-hour.
Why: The owner asked for it after using the week: the gaps are what the screen shows.

**[2026-11-28] Links decide, the browser tells a tap from a drag**
What: Each hour is a real link (`/new?day=…&start=…`); scripts watch no touches and only refine
the start to the quarter-hour of a pointer click.
Why: It works before scripts load, and a finger that scrolls never produces a `click`.

**[2026-11-28] The axis is never less than 08–23**
What: `axisHours` starts from 08–23 and only grows to the whole hour a slot outside it needs. With
scripts the page opens once at the present hour.
Why: With the shrinking axis a week whose only slot was at 09:00 had no evening to tap.

**[2026-11-28] The day names are held by a scroll-driven animation**
What: The headings are translated down as the page scrolls, by CSS alone.
Why: `position: sticky` cannot work inside the sideways scroller, and a second heading row or
scroller would need scripts or take the page's scrolling away. Older browsers (Safari before 26)
keep the headings at the top of the grid.

**[2026-11-28] Hour links are not Tab stops**
What: `tabindex="-1"` on every hour link; the day's "+" is the keyboard's route.
Why: Fifteen or more extra stops per day would bury the slots for a keyboard user.

**[2026-11-28] Opened for a day, the post screen has no presets**
What: With a valid `day`, `/new` shows only the custom row.
Why: "Now" and "Tonight" are about this moment; someone who picked a time has already said when.

### Chat (#26, #28)

**[2026-11-27] A catch-up has a chat, for the people on its call and nobody else**
What: While a slot is claimed and has not ended, its owner, claimer and joiners (from
`peopleOnCall`) can write and read short messages. Anyone else gets exactly what a made-up slot id
gets (`null` / `not_on_call`); nothing tells them a chat exists.
Why: "Calling in 5" should not need another app, and a chat is only safe if it can never show a
word to someone who was not on the call when it was written.

**[2026-11-27] Each person reads from when they came on the call, strictly after**
What: The owner reads everything; the claimer reads after `claimed_at`, a joiner after `joined_at`.
Someone who leaves and joins again starts over.
Why: A tie has to fall one way; falling toward hiding costs at most one message.

**[2026-11-27] A chat is erased by whatever ends its call, in the same transaction**
What: Given back with nobody else on it (`vacateClaim`), cancelled (`cancelSlot`): erased. With
joiners the call and chat go on under the promoted joiner. Ended: unreadable from `ends_at`,
erased by the hourly `cleanUp`. The chat ends at the slot's end even if the call goes on.
Why: A chat that outlived its call would be read by the next people to hold the slot.

**[2026-11-27] What a person wrote stays when they leave**
What: Leaving takes away reading at once; their messages stay under their name for those who could
already read them. Nobody can edit or delete a message.
Why: A conversation with holes is harder to follow, and every reader was on the call with the
author.

**[2026-11-27] The chat's answer puts the "joined" lines in place**
What: `listMessages` gives `{ items, readers }`: the newest 50 readable messages with one `joined`
line per later arrival, placed so the messages below it are exactly those that person can read. No
author id, no total.
Why: Where the line goes is the reading rule; deciding it on the server keeps that rule in one
place.

**[2026-11-27] Chat limits, and text kept as written**
What: Trimmed, 1–500 code points, at least one visible character; over 2,000 UTF-16 units refused
unread. 20 messages a minute per person (in memory), 200 per chat (counted in the write
transaction). Nothing is escaped on the way in.
Why: A note pad for a call, not a messenger. The screen renders text as text; cleaning in two
places is how text gets mangled.

**[2026-11-27] One module touches `slot_messages`**
What: `chat/store.ts` writes and erases (imports only the schema and the id maker); `chat/index.ts`
holds every read and rule.
Why: One place for a table whose whole point is who may see it, usable from `seats.ts` without a
cycle.

**[2026-11-28] The chat sits inside the call's views; the page keeps what is typed**
What: Each on-call view renders the block between its card and its confirm; the field's text is
page state, cleared only when the page shows another slot.
Why: A joiner promoted to claimer changes view and must not lose a half-typed line; screen-reader
order must match what is seen.

**[2026-11-28] Less on the chat screen than the issue asked for**
What: No heading, no list of readers, no standing line; "«Name» joined"; a time beside each
message.
Why: The owner's rule: labels and buttons. The time earns its place: "calling in 5" needs a when.

**[2026-11-28] Sending keeps the page still**
What: With scripts, a sent message leaves focus in the field and the scroll where it is; the field
empties when the server has the message; Send is never disabled (`aria-disabled` while sending).
Why: Focus leaving the field closes a phone's keyboard after every line.

**[2026-11-28] A chat notification has its own tag and topic, and rings once a minute**
What: `chat-<slot id>` and `chatTopicFor(slotId)`; one push per person and call per 60 seconds.
Why: A chat line must not replace news about the call, and being rung for every line of a quick
exchange makes people turn notifications off.

**[2026-11-28] A catch-up's page has no floating "I'm free" button**
What: The layout leaves it off `/slots/[id]`; the bar stays.
Why: It lay over the chat's Send and refusal line at common phone heights.

**[2026-11-28] A notification is one line, whatever was typed**
What: `lockScreenText`: whitespace runs and blank-drawing characters become one space; control,
direction and invisible format characters are dropped (zero-width joiners, emoji tags and drawn
format characters stay); then the message is cut at 120 graphemes.
Why: Line breaks could draw what looks like a second notification on a locked screen; dropping
the joiners would break family and flag emoji and change Persian and Indic words.

**[2026-11-28] A refused message comes back cut at 2,000 characters**
What: The refused text returns to the field up to 2,000 characters.
Why: Enough to shorten anything typed; a pasted file should not travel back in the page.

### Accounts (#32, #33)

**[2026-11-27] Accounts: a username and a password, beside invite links and sessions**
What: Each person has a unique username and a password; one person, the owner, can make reset
links. Sessions, invite links, "add another device", sign-in codes and the install hand-off stay.
Why: Supersedes "No accounts: invite link + name + server-set cookie". A person was only as durable
as one browser's cookie: clearing site data on their only device locked them out for good, and
joining again made a second, empty person. Owner's decision.

**[2026-11-27] scrypt from Node's own crypto: N = 2^17, r = 8, p = 1**
What: `crypto.scrypt` (asynchronous), 32-byte key, 16-byte salt, `maxmem = 256 * N * r`, stored as
`scrypt$N$r$p$salt$hash`. Verification accepts N a power of two from 2^14 to 2^18, r = 8, p up to
3, compares with `timingSafeEqual`, and a successful sign-in re-hashes at today's cost.
Why: No new dependency; Node 22 has no argon2. Measured on the home server: about 0.4 s and 129 MiB
per hash when idle, 0.8–1.1 s with all CPUs busy.

**[2026-11-27] At most two hashes at once, eight waiting, the rest refused**
What: `withHashSlot` in `accounts/hash-gate.ts`; a full queue answers `refused` ("Catchup is busy
right now…") with nothing hashed, counted or written.
Why: scrypt runs on Node's four-thread pool, which file reads share; two at once kept reads at 2 ms
worst, four at once 524 ms.

**[2026-11-27] Hash first, then one synchronous transaction that decides again**
What: Cheap checks, await the hash, then one `immediate` transaction that decides again and writes;
a taken username is decided by the unique index, which rolls everything back.
Why: better-sqlite3 refuses a transaction function that returns a promise, and 0.4 s is too long
to hold the write lock.

**[2026-11-27] Wrong sign-in tries are limited per username and per address**
What: Per username: 5 wrong in 10 minutes and 30 in 24 hours, counted the same for a username
nobody has. Per address: 20 in 10 minutes, not applied to `'unknown'`. Only wrong tries count;
nothing clears a count. `changePassword` has its own 5 in 10 minutes per person. Reset links are
behind none of them.
Why: A guesser changes address freely and must not learn whether a username exists; limiting
`'unknown'` would let anyone lock everybody out.

**[2026-11-27] Typed text is measured before it is normalised**
What: Over 256 UTF-16 units as a username or 2,048 as a password is refused (or wrong) before
`normalize` runs.
Why: NFKC can expand a character eighteenfold; one request at the size limit held the thread for
a second in review. The caps refuse nothing that could be valid.

**[2026-11-27] The limiter sweeps expired keys at most once a minute**
What: `rate-limit.ts` sweeps only above 5,000 keys and no more than once a minute.
Why: Visitor-chosen 24-hour keys could otherwise make every `allow()` scan the whole map.

**[2026-11-27] Accounts behaviours accepted as they are**
What: A known username can be kept locked by five wrong tries every ten minutes (the way out is a
reset link); a member can keep the hashing gate busy with their own correct password; Turkish
dotted and dotless i give different usernames; eight spaces are a valid password; after a future
change of cost, old-cost accounts answer wrong passwords faster until their owner signs in once.
Why: The price of limits a guesser cannot reset, and of rules the owner chose (no locale, no
composition rules).

**[2026-11-27] The owner is whoever joined first; reset links are the only recovery**
What: `users.is_admin`, set by the migration for the earliest person and at join for a fresh
install's first account, read from the database by `createPasswordReset` and `listPeopleForAdmin`.
A reset link is a 256-bit hashed token, 24 hours, single use; a new one replaces unused ones;
redeeming signs the person out everywhere. `scripts/reset-link.mjs` makes one on the box.
Why: No email, by design, so somebody hands the link over; a shell on the box already owns the
database, so the script adds no secret. `reset-link-script.spec.ts` keeps it in step with the app.

**[2026-11-27] Nothing secret in an error: query builder only in the accounts module**
What: `src/lib/server/accounts/` never logs and never builds a query with raw `sql` holding a
value.
Why: On drizzle-orm 0.45.4 a builder query's failure names a column but no value; a `db.run(sql…)`
failure carries the query text.

**[2026-11-28] A friend sees your username**
What: The Friends list shows usernames; the sign-in screen says to ask the friend who invited you.
Why: The owner's choice: with no email there is nobody else to ask. The price: a friend can spend
that username's sign-in limit.

**[2026-11-28] No screen says "owner" or "admin"; People shows nobody else anything**
What: The People link is in Settings only for the owner; to anyone else the page is the not-found
page (as HTML). Its existence can still be found (the data endpoint, the client bundle).
Why: To friends the app has no roles; hiding the route fully would need the guard and the build to
treat one page differently, for nothing a person could use.

**[2026-11-28] Labels and placeholders, not hints**
What: The join form has three labels and one example (`maria.p`); a rule appears only when broken,
with focus on that field.
Why: The owner's "less text on screen".

**[2026-11-28] Signing in from an invite link does not connect**
What: After "Already joined? Sign in", someone not yet the inviter's friend gets the "Connect with
«Name»" button; a friend goes straight on.
Why: Opening a link connects nobody, and typing a password is not agreeing to a connection.

**[2026-11-28] The time on a copied reset sentence is in the zone of whoever made the link**
What: "Works once, until Sunday, 14:05." names a weekday, never "tomorrow".
Why: It is read in a chat, possibly a day later; a weekday stays right.

**[2026-11-28] Accounts screens behaviours accepted as they are**
What: "That one is taken" is also said to people the app already knows; without scripts a second
tap on Join gets "taken… sign in" for the account the first made; a signed-out visitor of
`/settings/people` gets the sign-in screen, not the 404.
Why: None tells anybody anything joining does not.

### Forms (#46)

**[2026-11-28] `ConfirmDetails` binds nothing to its `<details>`**
What: The element holds whether it is open; "Cancel" and a successful post close it when it is
still in the page.
Why: A bound state is written over the element when scripts start, shutting one the person opened.

**[2026-11-28] A field changed while "Save" is on its way is left as typed**
What: After `?/profile` answers, a field is written from the answer only if it still holds what
was sent.
Why: Otherwise the answer is one more thing that writes over typed text.

**[2026-11-28] "About you" seeds from the action's answer, and untouched fields follow the data**
What: `?/profile` returns the stored row on success and refusal; a field takes a changed stored
value from the data only while it still holds the stored value it last took (`ServerField`).
Why: In SvelteKit 3.4.1 `refreshAll()` can return without applying data, so seeding from `data`
after awaiting it showed old values and the next Save wrote them back.

### Polish (#31, #35)

**[2026-11-27] The "Send a test notification" button is removed**
What: Removed at the owner's request with `POST /api/push/test`, with no other diagnostic screen.
`PUSH_SERVICE_HOSTS` stays; a refused send is in the server's log.
Why: The owner did not want it; delivery is checked with a real event and "Last delivered".

**[2026-11-27] Minimal: less text on screen**
What: A screen has labels and buttons. A rule or a limit is shown only when it is broken. No
explanatory sentence unless it prevents a real mistake (confirm warnings, the sign-in-link warning,
"Connect with … to see it", empty-state cards).
Why: The owner's first use of the live app: it read wordier than it needed to.

**[2026-11-27] Nobody is asked how to be reached; the phone number is optional**
What: Supersedes "Has the poster been asked how to be reached is read from the profile". The reach
note is no longer shown, asked for or sent anywhere (the column stays, unused).
Why: The owner's call: friends already have each other's numbers or a chat, and the step stood
between a new person and their first post.

**[2026-11-27] Links are shared with the button, not printed**
What: The slot page and Friends no longer print the link.
Why: The owner asked for the links to go. Accepted: before scripts load Share does nothing there.

**[2026-11-27] The colour is a cookie applied by the layout, from a fixed table**
What: Eight presets in `accent.ts`, picked per device (the `accent` cookie), no database change;
a unit test proves every preset readable in both schemes.
Why: A cookie lets the server draw the first byte in the right colour; a fixed table keeps what a
person sent out of the styles. No red preset (it would read as a warning). Accepted: on an iPhone
the colour does not carry from Safari into the installed app.

**[2026-11-27] On a wide Week screen the "I'm free" button is in the bar**
What: From 56rem wide, the button sits in the bottom bar beside the tabs.
Why: Floating over the scrolling grid it covered a day.
