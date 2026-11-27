# 4 — Post a slot: the "I'm free" screen

## Status

A person can now say they are free:

- **`/new`** (the "I'm free" button in the layout already points here) shows, top to bottom: the
  one-tap presets "Now · 30 min (17:40–18:10)", "Now · 1 hour (17:40–18:40)" and "Tonight ·
  18:00–19:00", each labelled with its clock range in the viewer's zone; then a custom row (day,
  start time in 15-minute steps, length), an optional note and "Post". A posted slot leads to
  `/slots/<id>?posted=1`.
- **The first time**, someone with neither a phone number nor a reach note is asked for one of
  them before the times are shown ("Only the friend who claims your slot sees this."). The post
  actions refuse such a person too, whatever page the post came from.
- **Form actions** on `/new`: `?/preset` (field `preset`: `now-30`, `now-60` or
  `tonight-<start in epoch ms>`), `?/custom` (fields `day` as `YYYY-MM-DD`, `start` as `HH:MM`,
  `length` in minutes, `note`) and `?/contact` (fields `phone`, `reachNote`). All three work as
  plain form posts, before the page's scripts have loaded.
- **`src/lib/presets.ts`** — the time maths as pure functions of a moment and a zone: `presets`,
  `nowWindow`, `tonightWindow`, `presetWindow`, `dayOptions`, `startOptions`, `nextStart`,
  `customWindow`, and the `LENGTHS` on offer.
- Every `createSlot` refusal is shown beside what it is about: day and start for a time that has
  passed, is too far ahead or overlaps ("You already have a slot from 18:00 to 19:00", with a link
  to that slot); the length; the note; or under the tapped preset.

"Tonight" is the next full hour at or after 18:00 for one hour, and is not offered once that would
start after 21:00. (The issue's example label, "Tonight · 19:00–20:00" at 17:40, did not follow
its own rule; the rule won.)

## Decision

**[2026-11-27] "Now" is worked out on the server at the tap; "Tonight" posts the hour its button showed**
What: A "now" preset posts only its name, and the action takes the window from the server's clock,
from the start of the current minute. The "Tonight" button posts the start of the hour written on
it. With scripts running, the screen works its labels out again every 20 seconds, on the server's
clock.
Why: "Now" has to mean the moment of the tap, also on a page that was left open or never got its
scripts. A named clock hour is a promise about that hour: a page that says 18:00–19:00, tapped at
18:01, must not quietly post 19:00–20:00. If the hour has passed, the slot rules say so.

**[2026-11-27] The note goes with the custom row, not with a preset**
What: The presets and the custom row are two forms. A preset tap posts no note.
Why: In one form, the Go key in the note field would fire the form's first button, which is "Now ·
30 min". A preset is the no-typing path; a note is typing.

**[2026-11-27] Before scripts run the start list holds the whole day**
What: The page arrives with all 96 start times and the next one selected. Once scripts run,
choosing today leaves out the times that have passed. A passed time posted before that is refused
by the slot rules, beside the start field.
Why: Which start times are in the past depends on the chosen day, and a page without scripts
cannot follow that field. Leaving the past times out on the server would make tomorrow morning
impossible to pick there.

**[2026-11-27] Asking twice for exactly the same slot is one slot**
What: When `createSlot` refuses a post as overlapping a slot with the very same start and end, the
action sends the person to that slot's page as if the post had just made it, and friends are not
notified again.
Why: That is a second tap on a button before the first answer arrived (buttons are only disabled
once scripts run). The person asked for a slot and has it; an error would be wrong.

**[2026-11-27] "Has the poster been asked how to be reached" is read from the profile**
What: The contact step shows whenever the poster has neither a phone number nor a reach note.
Nothing records that it was asked. Someone who later clears both in Settings is asked again.
Why: The point of the step is that a claimer can reach the owner, so the profile is the fact that
matters, and it needs no new column.
