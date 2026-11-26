# 6 — Slot page: claim, release, cancel and the call hand-off

## Status

A slot now has a page, and the three things a person can do to one happen there:

- **`/slots/<id>`** shows the slot as the slot rules let this viewer see it: a friend's open slot
  with "Claim this call"; the claimer's page with "WhatsApp" and "Call" buttons, the owner's reach
  note and "Can't make it"; the owner's page (open, open again after a friend gave it back, or
  "«Name» will call you" with the claimer's buttons) with "Cancel"; "Taken" for other friends; "«Name»
  had to cancel this one" for the friend who held it. A slot the viewer may not see, for whatever
  reason, is one page: "That one's gone".
- **Form actions** `?/claim`, `?/release`, `?/cancel` on that page. Each calls the slot rule, then
  the matching `notify*` function (which still does nothing), then redirects back to the page.
- **The page refreshes itself** every 15 seconds while it is on screen, so the owner sees a claim
  arrive.
- **`src/lib/auto-refresh.ts`** — `autoRefresh(intervalMs)`, the shared helper for any screen that
  keeps itself fresh. The feed uses it next.
- **`src/routes/slots/[id]/slot-page.ts`** — the page's wording as pure functions (`describeWhen`,
  `dayPhrase`, `headingFor`, `noticeFor`, `whatsAppNumber`).

Signed-out visitors are sent to `/welcome`. Nothing links to the page yet: the feed, the post
screen and the share link arrive in the next issues.

Two corrections to `CLAUDE.md`, for whoever next edits it:

- It says SvelteKit 3.2; the lock file installs **3.4.1**.
- On that version `invalidateAll()` is deprecated in favour of **`refreshAll()`** (the same thing,
  without resetting `page.state`). The layout still calls `invalidateAll()`.

## Decision

**[2026-11-26] Every slot action answers with a redirect to the slot page, whatever the rules said**
What: `?/claim`, `?/release` and `?/cancel` never return a failure or an error page. They redirect
to `/slots/<id>`, and the page shows the slot as it now is for that viewer. Three outcomes add a
flag so the page can say what just happened: `?lost=1` (a friend was faster: "Someone got there a
moment before you"), `?released=1` ("You gave it back") and `?cancelled=1` ("Cancelled"). A flag
counts only while the slot is in the state that action leaves behind.
Why: The page as it now is happens to be the right answer to every refusal: a second tap, a slot
that ended meanwhile, one that was never the viewer's to see. It also means a screen that posts
here from elsewhere (the feed's Claim button) needs no failure handling of its own, and reloading
the result can never post the action again. Because a flag is checked against the slot's state,
one typed by hand tells nobody anything about a slot.

**[2026-11-26] The race loser's sentence is repeated in the page, and a test holds the two together**
What: `LOST_RACE_MESSAGE` in `slot-page.ts` is the same text as `claimSlot`'s `already_claimed`
message. A unit test makes a real lost race and compares them.
Why: A redirect cannot carry the rule's message, and putting text from the address onto the page
would let anyone craft a link that shows their own words.

**[2026-11-26] A page asks `/health` before it refreshes itself**
What: `autoRefresh` fetches `/health` first and calls `refreshAll()` only if that answers.
Why: When the request behind `refreshAll()` fails, SvelteKit falls back to loading the whole page
again. On a phone that has just lost signal, that replaces the page (here: the call buttons) with
the browser's "no connection" page. A browser test shows exactly that with the check removed.
The cost is one small extra request per turn. Anything that refreshes on a timer should use
`autoRefresh` and not call `refreshAll()` directly.

**[2026-11-26] Every sentence about a slot names the day**
What: "Ana is free 18:00–19:00 today", "… tomorrow", "… on Friday". A slot already under way is
"today", also when it began before midnight.
Why: A slot can be posted up to seven days ahead, so a time alone is not enough to act on.

**[2026-11-26] The owner sees an acknowledgement after cancelling, not the neutral page's wording**
What: After `?/cancel` the owner reads "Cancelled — your friends won't see it any more". Opening
the same address later shows "That one's gone", like any slot they cannot see.
Why: The slot rules hide a cancelled slot from its owner too, and "see who else is free" is an odd
thing to be told about a slot one has just cancelled oneself.
