# 62 — Per-slot audience: only some friends, or all except some

## Status

A slot can now be for all friends (as before), for only some of them, or for all but some:

- **`/new`** has one closed line under the title, above the presets: "All friends", "Only 2
  friends", "All except 1". Opened, it offers All friends / Only… / All except… and, for the last
  two, the poster's friends as checkboxes (name, username muted). It is absent for someone with
  no friends. It goes with a preset tap and with the custom row alike, works without scripts
  (the friend list is shown and hidden by CSS `:has()`), and a refused post sends the choice back,
  open. Refusals, beside the choice: "Pick at least one friend" (`only` with nobody) and "Pick at
  least one friend to show it to" (`except` with everybody).
- **The owner's own slot page** says whom it is for in one muted line: "Only Ana, Bob" / "Not
  Mira" (on an open slot it takes the place of "Open to your friends"; "Only you" when everyone
  named has since been unfriended). Nowhere else shows an audience. A slot not for all friends has
  no Share button, and its shared-link card (`sharePreview`) is not drawn.
- **Data:** migration `0005_slot_audience`: `slots.audience` (`all` | `only` | `except`, default
  `all`) and `slot_audience` (slot_id, user_id; cascade on both). No SQL CHECK on the column: on an
  existing table it would mean rebuilding `slots`; the slot rules check it.
- **`src/lib/server/slots/audience.ts`** — `seenBy(db, viewerId)`: THE rule for whether a person
  sees a slot, as an SQL condition (the owner; or a friend of the owner the audience is for).
  `canSeeSlot(db, slotId, viewerId)`, `settleAudience`, `writeAudience`, `sameAudience`,
  `audienceOf(db, slotId, ownerId)`.
- **Every path uses it:** `liveSlots` (feed, Week, `getSlotForViewer`, and so every push
  recipient), `claimSlot`'s one conditional UPDATE, `releaseSlot`, `openToMutuals` /
  `closeToMutuals`, `joinSlot`, `leaveSlot`, and the chat (`peopleWithChat`). A friend the audience
  leaves out gets, from each, what a person who is not the owner's friend gets.
- `createSlot(db, owner, { …, audience?: { mode, userIds } }, now)` checks the audience against the
  owner's friends in its write transaction: ids that are not friends are dropped; `except` naming
  nobody is stored as `all`. New refusal codes `audience_empty`, `audience_everyone`.
- `src/lib/audience-text.ts` — `audienceSummary(mode, count)`, `audienceLine(mode, names)`.
- Proof that no path was missed: `slots/audience-surface.spec.ts` lists every exported function of
  the slot, chat and push modules (a new one fails until listed), runs every viewer function and
  every push event for two left-out friends against a stranger on every state of an `only` and an
  `except` slot, and checks the source (only `friends/` and `audience.ts` look at friendships; only
  `audience.ts` reads `slot_audience`; every read of `slots` is accounted for). The browser matrix
  in `slots/[id]/share.e2e.ts` compares left-out friends with a stranger to the byte, page and
  `__data.json`, at every address and for every action.

## Decision

**[2026-11-29] One rule for who sees a slot, inside each query**
What: `seenBy` is an SQL condition that every slot read, claim and group rule puts into its own
statement (or asks through `canSeeSlot`); `classify` still decides what a viewer sees of a slot
they may see.
Why: a filter added to each query separately is how one gets missed. One condition, tested once,
and a test that fails when a new function or a new read of `slots` appears, keep a left-out friend
indistinguishable from a stranger everywhere.

**[2026-11-29] The post screen is one form; the Go key still posts the custom row**
What: the presets and the custom row are buttons of one `<form>` (presets have
`formaction="?/preset"`); its first element is a clipped default submit for `?/custom`, which the
Go key presses. A preset still posts no note. This replaces the two forms of #4.
Why: the audience must go with a preset tap without scripts, and a field belongs to one form only.
#4's reason for two forms (the Go key in the note fired "Now · 30 min") is kept by the default
button.

**[2026-11-29] Unfriending leaves the list; a slot for some friends is not shared**
What: `slot_audience` keeps its rows when people stop being friends: a non-friend never sees a slot
whatever it says, and someone who becomes a friend again is in an `only` audience again. A friend
made after posting sees an `except` slot and not an `only` one. Only a slot for all friends offers
a link to share.
Why: the issue asks for exactly this. A shared link is for people who are not yet friends; it
would broadcast a restricted slot into a chat its left-out friends may be in.

**[2026-11-29] A shared link of the owner's still tells a friend nothing more**
What: for `/slots/<id>?via=<the owner's current token>`, a left-out friend gets "That one's gone",
as without the `via`; a stranger is offered to connect.
Why: what the link offers depends on the token alone (#7): the offer is about being the owner's
friend, which the friend knows, not about the slot.
