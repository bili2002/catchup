# 24 — Week: my and my friends' slots as a seven-day grid

## Status

There is a week screen beside the feed.

- **`/week`**, the second item of the bottom bar ("Week"). The seven calendar days from today in
  the viewer's zone, headed "Today", "Tomorrow", then "Sat 28". Each day is a column on one
  wall-clock axis, and each slot `listFeed` returns is a block in it: the owner's name or "You",
  linking to `/slots/<id>`, named "Ana, 18:00–19:00, open" for a screen reader. A block with the
  column to itself also shows its times. Ended slots are not drawn, nor anything on the eighth
  day.
- **On a phone** three days show with a sliver of the fourth; the days scroll sideways and snap,
  and the hour labels stay put. A day reached with the keyboard is scrolled wholly into view. From 56rem wide all seven days show, in a column wider than the
  rest of the app. The day headings scroll away with the page.
- **The axis covers only the hours that matter**: from an hour before the earliest drawn start to
  an hour after the latest drawn end, at least six hours, 08–23 for an empty week. A slot that
  crosses midnight is drawn in both days and makes the axis the whole day.
- **A block is never shorter than 44 px**, so a short slot is drawn taller than its time. Blocks
  that would cover each other sit side by side, two at most; where more coincide, the first lane
  is drawn and the rest become one "+N more" block linking to the feed. The viewer's own slots and
  agreed calls take the first lane before anyone else's.
- **A "now" line** crosses today's column when the present hour is on the axis.
- **Each day has a "+"** that opens `/new?day=YYYY-MM-DD`. It is there only for a day the post
  screen offers (today drops out after 23:45).
- **Empty states:** with no friends, the feed's explanation and link to `/friends`; with friends
  and nothing drawn, "Nobody's free this week yet" and an "I'm free" button. The grid shows in
  both.
- **It refreshes itself** through `autoRefresh(30_000)`, as the feed does, and works before the
  page's scripts load: it is links only.
- **`/new` reads an optional `day`** from its address and starts the custom row on it if it is a
  day on offer. A day picked on the screen comes first, then what a refused post sent back, then
  the address, then the first day. The first-post contact step carries the day in a hidden field
  and its action hands it back, checked again.
- **`src/lib/week-layout.ts`** — `weekLayout(slots, tz, now)`, `axisHours(spans)`,
  `weekSlot(row)`, `blockStyle(view)`: pure, and independent of the slot rules' types.
  **`src/lib/presets.ts`** gains `chosenDay(days, wanted)` and `offeredDay(value, now, tz)`.

Not done: a refused preset on `/new?day=…` comes back with the custom row on its first day (the
answer to any post is a page at the action's address, which has no `day`; only the contact step
carries it).

## Decision

**[2026-11-27] A week grid beside the feed**
What: `/week` draws the feed's slots as a seven-day grid. This takes up the calendar that
"Day-grouped feed instead of a calendar grid in wave 1" put off; the feed stays the home screen.
Why: The feed answers "who is free next"; the owner also wants the week at a glance, with its
gaps.

**[2026-11-27] The server lays the week out; the page only draws it**
What: The load computes every position in the viewer's zone with the server's clock. The page
gets, per block, an id, a name or "You", the times, a style and a position, and keeps no clock: the
"now" line moves with the 30-second refresh.
Why: The same reasons as the feed's sections: one clock decides what is visible and where it is
drawn, and the page works before its scripts load. Sending only those fields keeps notes and the
names of claimers off a screen that does not show them.

**[2026-11-27] A block's style comes from the slot's view as a plain string**
What: `blockStyle(view: string)` has a `default`: a view it does not know is drawn as "taken",
under the owner's name. `weekSlot` takes the row's shape, not `FeedRow`.
Why: New views are added by other issues; the week screen must neither stop compiling nor show
something it should not when one appears.

**[2026-11-27] The axis shrinks to the hours in use, with guards**
What: An hour of room either side of what is drawn, a minimum of six hours (grown later first),
08–23 when empty. The rule is one function, `axisHours`.
Why: On a phone the week should be readable without scrolling down past empty mornings. The
guards keep a week with one short slot from being a thin strip. If a fixed day turns out to read
better, it is a change to that one function.

**[2026-11-27] Two lanes at every width, and "+N more" takes the second**
What: Lanes are decided on the drawn blocks. Where more than two coincide, the slots beyond the
second lane are folded, with the second-lane blocks they touch, into one "+N more" block in the
second lane.
Why: A phone column is about 100 px: two lanes are just a thumb wide each, and a third thing
beside them would not be. A wide screen's columns are barely wider, so one layout serves both.

**[2026-11-27] The viewer's own slots and agreed calls are placed first**
What: Among blocks that coincide, those of style `mine` and `call` take a lane first, then the
rest, each by start. The first lane is never folded, so "+N more" does not stand for the viewer's
own slot or call while a friend's open slot is drawn beside it. The exception is a viewer booked
twice at one time (nothing stops a claim that overlaps their own slot): the earlier of their two
keeps the first lane and a crowd can fold the other.
Why: What the viewer has committed to is what they most need to see on their own week.
