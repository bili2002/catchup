# 27 — Group catch-ups, notifications: opened, joined, left, a new caller, cancelled

## Status

The group events are pushed to the people who may see them. Nothing on any screen changed except
that a friend who joined a call is now offered the "Turn on notifications" line.

- **Hooks** (`src/lib/server/notify.ts`, same contract as before: each returns at once, never
  throws or rejects, and with no VAPID keys nothing is read or sent):
  `notifySlotOpened(slotId, byUserId)`, `notifySlotJoined(slotId, joinerId)`,
  `notifySlotLeft(slotId, leftId)`; `notifySlotReleased(slotId, byUserId, promotedId)` and
  `notifySlotCancelled(slotId, previousClaimerId, joinerIds)` each gained their last argument. The
  slot page's actions call them; `?/close` and unfriending have no hook and tell nobody.
- **Who is told what** (`push/slot-events.ts`, decided when it is sent through
  `getSlotForViewer` for each person; never whoever did it). W is the time in the reader's zone,
  with the day when it is not today, and "UTC" when their zone is not known.
  - opened → the other of the two: "«Name» opened your catch-up W" / "Mutual friends can join.";
    and → each friend of the owner whose view is `joinable`, on devices with "A friend is free"
    on: "«Owner» and «Claimer» are catching up W" / "Tap to join them.";
  - joined → everyone else on the call: "«Name» is joining W" / who starts the call;
  - left, and a claimer giving the slot back with joiners on it → everyone still on the call who
    was on it before: "«Name» can't make it" / who starts the call, with W. The joiner who has
    the claimer's place and is now alone with the owner reads "You're calling «Owner» now" /
    "«Name» can't make it W." instead. The owner is not told the slot is open again: it is not;
  - cancelled → the friend who had claimed it and every friend who had joined: "«Owner» had to
    cancel W" (unchanged text);
  - all but the invitation to join on devices with "Activity" on.
- **Who starts the call** is said as the reader's page says it: "«Claimer» will call you" /
  "You're calling «Owner»" between two people, "You start the call" / "«Owner» will call you"
  once anyone has joined. A test holds `whoCalls` (`push/messages.ts`) to `headingFor`.
- **How often a phone is rung** (counts in `slot-events.ts`, beside the poster's cap of 2 posts
  in 6 hours, which they never touch):
  - the friends of both hear of an opened call once per slot and claimer
    (`push-opened:<slotId>:<claimerId>`), and of at most 3 of one owner's calls in 6 hours
    (`push-opened-by:<ownerId>`);
  - the other of the two hears that it was opened at most 3 times per slot and claimer
    (`push-opened-pair:<slotId>:<claimerId>`);
  - one person's joining and leaving a call is told at most 4 times per slot
    (`push-seat:<slotId>:<personId>`); a claimer giving their place to a joiner is not counted.
- **The counts are kept in memory**, like the poster's cap: a restart forgets them, which allows
  one more round of each. The per-slot counts last 7 days and 6 hours, the longest a slot can
  exist. Every count is spent only when somebody would be told. What is over a count still
  happens and is on everybody's page; it rings nobody.
- **Display names are not sanitised.** `checkName` keeps line breaks, control characters and
  direction overrides, and a notification's title begins with a name. New here: a joiner's name
  now reaches the lock screen of people on the call who are not their friends. Tightening the
  name rule belongs to the users module and is left to an issue of its own.
- **The nudge:** `wantsNudge` is true for `joined` too, so `pushReady` is in the page's data for
  a friend on the call. A friend who only may join gets neither.
- Each kind of notification names its switch in one table (`SWITCH` in `slot-events.ts`); a new
  kind does not compile without an entry.

## Decision

**[2026-11-28] Group notifications say who starts the call, not what the issue's texts said**
What: Every "is joining" and "can't make it" notification ends with who starts the call, taken
from the reader's own view. The issue's "«New» will call you" and "You're calling «Owner» now"
are sent only when they are true: the joiner who took the claimer's place is alone with the owner.
Why: Since the group screens, the owner calls everyone once anyone has joined. Who calls changes
exactly when someone joins or leaves, so a notification about that which said nothing, or the
two-person wording, would send the wrong person to the phone.

**[2026-11-28] One notification per catch-up still: group news replaces "will call you"**
What: The new kinds keep the tag `slot-<id>` and the slot's hashed topic. "Mira is joining"
takes the place of "Bob will call you" on the owner's phone and at the push service.
Why: The older line can have become false ("Bob will call you" once the owner starts the call),
and a notification left beside a newer one cannot be withdrawn ("Mira is joining" next to "Ana
had to cancel"). Nothing is lost by replacing, since each says who calls. A chat message is not
news about the call's state: chat notifications should use a tag and topic of their own.

**[2026-11-28] The name of someone who left is read by id, for the people who were there**
What: After a leave or a give-back with promotion, no view names the person who went. Their
display name is read from `users` by the id the action passes, and sent only to people whose seat
on the call began before the moment the hook was called.
Why: Those people had the name on their page until a moment ago. Anyone who came on the call
later never did, and is told nothing.

**[2026-11-28] "Once per slot" is once per slot and claimer; the other of the two is capped at 3**
What: The invitation to the friends of both is counted per slot and claimer, not per slot. The
message to the other of the two, which the issue left uncounted, is limited to three.
Why: A slot given back and claimed by someone else is another pair with other mutual friends,
who should hear they are welcome; closing and opening again by the same two still rings nobody
twice. Three is enough for real changes of mind and stops an open-and-close loop from ringing a
phone without end.

**[2026-11-28] Two more counts after review: per owner for invitations, per person for seats**
What: The friends of both are invited to at most 3 of one owner's calls in 6 hours, and one
person's joining and leaving is told at most 4 times per call.
Why: Review measured both loops. Two people posting, claiming and opening 30 short slots rang
each mutual friend 30 times, since each slot was its own "once"; one joiner tapping Join and
"Can't make it" 30 times sent 60 notifications to every phone on the call, strangers' included.
Being rung too often is what makes people turn notifications off for good, which is why the
poster's cap exists. A give-back with promotion stays uncounted: nobody can repeat it alone, and
it changes who makes the call.
