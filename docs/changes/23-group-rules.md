# 23 — Group catch-ups, rules: mutual friends can join a claimed slot

## Status

A claimed slot can become a small group. The data model and the tested server rules are on
`develop`; **no screen calls them yet** (the group screens are issue #25, the notifications #27),
so nothing a person can do in the app has changed, and a call between two people behaves exactly
as before.

- **Model** (migration `0001_group_catchups`, `ADD COLUMN` plus `CREATE TABLE`, no backfill):
  `slots.opened_at`, and `slot_participants(slot_id, user_id, joined_at)` for the joiners, which
  goes with its slot and with its person. The claimer stays in `slots.claimed_by`.
- **Who is on a call:** `src/lib/server/slots/seats.ts`, the only module that reads or writes
  `slot_participants`: `peopleOnCall`, `joinersOf`, `vacateClaim`, `GROUP_MAX_PEOPLE` (6) and
  `hasFreeSeat`.
- **Rules** (`src/lib/server/slots/group.ts`, exported from `#lib/server/slots/index.ts`):
  `openToMutuals`, `closeToMutuals`, `joinSlot`, `leaveSlot`. `releaseSlot` now returns
  `{ promotedId }` and `cancelSlot` also returns `joinerIds`.
- **Views:** `mine-claimed` and `claimed-by-me` carry `opened` and `others`; two new views,
  `joined` and `joinable`. The feed card and the slot page have one placeholder line for each
  until #25 writes the screens.
- **Unfriending** (`removeFriendship`) takes a joiner off the former friend's live catch-ups, and
  puts the earliest joiner in the place of a claimer who is no longer the owner's friend.
- **Cleanup:** the hourly `cleanUp` clears `opened_at` on slots that ended with nobody having
  joined.

For the screens issue (#25), two things the rules leave to the screen:

- **Call the rules at top level or inside an `immediate` transaction.** Each rule opens an
  `immediate` transaction of its own. Inside a caller's `immediate` transaction that is a
  savepoint under the caller's lock, which is fine (the slot page's `cancel` action does this).
  Inside a DEFERRED transaction that has already read, the `immediate` is silently a savepoint
  with no lock of its own, and the rule throws `SQLITE_BUSY_SNAPSHOT` if another process wrote in
  between.
- **Never offer Join on a `taken` card.** A mutual friend sees a full catch-up as plain `taken`,
  the same as one that was never opened; if they try to join it anyway, `joinSlot` answers
  `full`. Join belongs to the `joinable` view only; `full` is for someone whose page said
  `joinable` and who lost the last seat.

Known and left as it was: a claimed slot whose claimer's account was deleted stays `claimed` with
nobody in that seat (see 1-foundation). If such a slot had joiners, nobody else can join it and
its joiners see it as plain `taken`. Account deletion is not built; whoever builds it must vacate
the claim (`vacateClaim`) instead of only deleting the person.

## Decision

**[2026-11-27] A slot can have more than one person besides its owner (supersedes "one claimer
per slot")**
What: The wave 1 rule that a slot is one call between its owner and one claimer no longer holds.
Either of those two can open the call to the people who are friends with BOTH of them (their
mutual friends), who can then join, up to six people on the call. Terms: the owner posted the
slot; the claimer holds `claimed_by`; joiners are rows in `slot_participants`; the people on the
call are all of them.
Why: Two friends who are already talking often want a third who knows them both. Asking for a
friend of both keeps anyone from meeting a stranger's name by surprise.

**[2026-11-27] One module knows who is on a call**
What: Only `slots/seats.ts` touches `slot_participants`, and it imports nothing but the schema.
`peopleOnCall(db, slotId)` gives the owner, the claimer and the joiners with the moment each came
on; it is empty unless the slot is `claimed`, and it takes no `now`, so a caller must test
`ends_at > now` itself. Three things always hold: a slot that is `open` has no joiners and is not
opened; a slot has joiners only while it is opened; a cancelled slot keeps its claimer and its
joiner rows.
Why: The friends module has to vacate claims when people unfriend, and the chat that comes next
needs the same answer to "who is on this call". A module with no imports of its own can be used
by both without a cycle, and one reader of the table means one place for its rules.

**[2026-11-27] Every group rule is one `immediate` transaction; claiming is still one statement**
What: `openToMutuals`, `closeToMutuals`, `joinSlot`, `leaveSlot`, `releaseSlot`, `cancelSlot` and
`removeFriendship` each run in one `BEGIN IMMEDIATE` transaction. `claimSlot` is unchanged.
Why: The write lock is taken before the first read, so nothing (another request, the browser
tests' seed process, an unfriending) can come between the look and the change: the last seat
cannot be taken twice, a catch-up cannot be closed under someone who is joining, and a refusal
names the real reason (`full` only for someone who lost the last seat). `cancelSlot` is called by
the slot page inside a transaction of its own; the inner one becomes a savepoint.

**[2026-11-27] Giving a slot back promotes the earliest joiner**
What: When the claimer goes (they gave it back, or the owner and they stopped being friends) and
there are joiners, the earliest by `joined_at`, then `user_id`, becomes `claimed_by`, with
`claimed_at` set to the moment they joined; their joiner row goes; `released_by` stays empty. The
other joiners stay, friends of the new claimer or not, and the slot stays opened, now to the
friends of the owner and the NEW claimer. With no joiners the slot is open again as before and
`opened_at` is cleared.
Why: A call three people agreed on should not fall apart because one of them cannot make it.
`claimed_at` goes back to the join so that what the promoted person may read of the call (the
chat) does not shrink when they are promoted.

**[2026-11-27] Only the owner's friendship holds a seat**
What: To join, a person must be a friend of the owner and of the current claimer at that moment.
After that, a joiner who stops being the owner's friend loses the seat; one who stops being the
claimer's friend, or who never was a friend of a later claimer, keeps it.
Why: A slot is its owner's, and is visible only to the owner's friends: that rule has no
exceptions. The claimer can change under a joiner through no act of theirs.

**[2026-11-27] What each person sees of an opened catch-up**
What, while it is on:

- the owner and the claimer: their usual view, with `opened` and every joiner;
- a joiner: `joined`, with the claimer and every other joiner by name;
- a mutual friend who has not joined, while there is a seat: `joinable`, with the claimer's name,
  the joiners who are THEIR friends by name, and only a number for the rest;
- a mutual friend when all six seats are taken, and a friend of the owner who is not the
  claimer's friend: plain `taken`, the same as before the catch-up was opened;
- anyone else: nothing.

Contact details are on the slot page only, and only between people on the call who are friends
with each other: a joiner gets the owner's always, and the claimer's or another joiner's only if
they are friends. After a cancel, the claimer and the joiners see `cancelled-on-me` until the end
and nobody else sees anything; from the end, nobody does.
Why: Opening must tell nobody anything new except the people it was opened to, and tell those
only about their own friends. On a call everyone hears everyone, so names pass; how to reach a
stranger does not.

**[2026-11-27] Nothing remembers a catch-up that was opened and nobody joined**
What: Closing sets `opened_at` back to empty and the row is what it was before; closing a slot
that is not open answers the same as closing one that is. A slot that goes back to `open` is no
longer opened. The two people on it are given `opened: true` and an empty list, never a count.
A slot that ends still opened, with nobody having joined, is a kept row (ended claimed slots are
never deleted): the hourly `cleanUp` clears its `opened_at`. One that was joined keeps it, since
its joiner rows say as much.
Why: The same reason an unclaimed slot disappears without a trace: asking and not being answered
must not look like rejection, to anyone, later.

**[2026-11-27] A former friend gets the answer of a made-up id from every rule**
What: Someone who is no longer the owner's friend gets `not_found` / `not_visible` / `not_joined`
from `openToMutuals`, `closeToMutuals`, `joinSlot`, `leaveSlot` and `releaseSlot`, whatever they
were to the slot (its claimer, a joiner) and whatever became of it (cancelled, over). The
friendship is tested before anything is said of the slot's state.
Why: Unfriending leaves cancelled and ended slots as they are, with the former friend still on
the row. Their page shows nothing; a refusal that said "cancelled" or "ended" would tell them
what the page does not.

**[2026-11-27] Refusals that screens must not show as errors**
What:

- `joinSlot` → `already_joined`: the person is on the call already, as a joiner or (having been
  promoted since their page was drawn) as its claimer, or is its owner. Treat it as success.
- `leaveSlot` → `not_joined`: a second leave, or someone who holds no joiner's seat. The owner
  and the claimer never "leave" (they cancel and give back), so a stale "can't make it" from
  someone promoted to claimer changes nothing. Treat it as "already done".
- `joinSlot` → `not_visible`: one answer for "no such slot", "not opened" and "not a friend of
  both", so a friend of only one of the two learns nothing by trying.
- `openToMutuals` → `{ firstTime: false }`: it was open already. Nobody needs telling again.
  Why: The first two are retries of something that already happened; the third keeps the rule's
  answers as tight as what the person is shown.
