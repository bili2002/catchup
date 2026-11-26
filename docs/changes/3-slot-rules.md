# 3 — Slot rules: create, cancel, claim, release, visibility and quiet expiry

## Status

The rule set every slot screen calls is on `develop` in `src/lib/server/slots/` (import from
`#lib/server/slots/index.ts`), as tested server logic with no screens:

- **Changing a slot:** `createSlot`, `cancelSlot`, `claimSlot`, `releaseSlot`. Each returns a
  `Result` with a typed code and a message that can be shown as is.
- **Seeing a slot:** `listFeed` (the home screen) and `getSlotForViewer` (one slot). Each row has a
  `view` (`mine-open`, `mine-claimed`, `mine-released`, `open`, `claimed-by-me`, `taken`,
  `cancelled-on-me`) and only the names and contact details that view may show.
- **Limits:** a slot lasts 10 minutes to 6 hours, starts at most 7 days ahead, and has a note of
  at most 80 characters (`SLOT_MIN_MS`, `SLOT_MAX_MS`, `SLOT_MAX_AHEAD_MS`,
  `SLOT_NOTE_MAX_LENGTH`).

No screen calls these yet: the slot page, the post screen and the feed are the next issues.

## Decision

**[2026-11-26] Every slot leaves the server through one visibility function**
What: `listFeed` and `getSlotForViewer` both pass each row through one unexported `classify`,
which builds the answer field by field. A slot is seen by its owner and its owner's friends only;
a slot that has ended is seen by nobody; a cancelled slot only by the friend who had claimed it,
until its end; the claimer's name only by the owner; phone and reach note only between the owner
and the claimer of a claimed slot. There is no export that returns a slot whoever is asking.
Why: Three screens, the share flow and push all read slots. One place to get the privacy rules
right, and types (`taken` has no name field, `contact` exists on two views) that stop a screen
from showing what it was never given. The share flow and push read the `slots` table themselves
under their own rules.

**[2026-11-26] A name or contact detail is shown only while the two are still friends**
What: The owner sees `mine-released` (with who gave the slot back) and `mine-claimed` (with the
claimer's name and contact details) only while that person is their friend. Otherwise a released
slot shows as plain `mine-open`, and a claimed one is not shown to its owner at all.
Why: Unfriending reopens live claims but leaves `released_by` on the row, and a friendship may one
day end some other way (a block, a data fix). Contact details are the most sensitive thing these
functions return, so each view checks for itself.

**[2026-11-26] Claiming is one statement, friendship included**
What: `claimSlot` runs a single `UPDATE … WHERE id = ? AND status = 'open' AND ends_at > now AND
owner_id <> claimer AND EXISTS (the two are friends)`, and the claimer wins only if exactly one
row changed. A read afterwards only chooses the refusal.
Why: Nothing can come between the friendship test and the claim, even with a second process
writing to the database.

**[2026-11-26] Refusals that screens must not show as errors**
What:

- `claimSlot` → `already_yours`: the caller already holds the slot (a double tap). Treat it as
  success.
- `releaseSlot` → `not_found` straight after the caller's own release (a double tap): the first
  request worked. Treat it as "already done" and show the slot page again.
- `claimSlot` → `ended` and `not_visible`: show the same "That one's gone" message for both.
  `not_visible` already covers "no such slot", "not a friend's" and "cancelled", so a guessed id
  tells a stranger nothing.
  Why: The first two are retries of something that succeeded. The last keeps what a person can
  learn about a slot the same before and after the hourly cleanup deletes it.

**[2026-11-26] An overlap refusal says which slot is in the way**
What: `createSlot`'s `overlap` error carries `clash: { id, startsAt, endsAt }`, the earliest of
the owner's open or claimed slots that the new window overlaps. Its message has no clock time.
Why: The domain layer does not know the viewer's time zone. The post screen formats the range
("You already have a slot from 18:00 to 19:00") and can link to that slot.

**[2026-11-26] A slot may start in the past, but must have 10 minutes left**
What: `createSlot` accepts a start before `now` as long as the end is at least 10 minutes away;
with less it answers `too_little_left`.
Why: "Free now" has already started by the time the request arrives. A slot with a moment left
would notify every friend for nothing.

**[2026-11-26] Claiming does not look at the claimer's own plans**
What: A person can claim two slots that overlap, or one that overlaps a slot they posted. Only the
owner's own slots are kept from overlapping.
Why: Not asked for in wave 1. If it becomes a problem it is a product decision about what the
claimer should be told, not a silent refusal.
