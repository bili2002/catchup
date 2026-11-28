# 39 — Week: tap a time to add a slot there

## Status

**Tapping an empty time on `/week` opens the post screen on that day and time.**

- Every hour of a day's column in which the post screen still offers a start is a link, an hour
  tall and as wide as the column, to `/new?day=YYYY-MM-DD&start=HH:MM`. Before the page's scripts
  load that is all there is, and the start is the full hour. With scripts, a tap or a click
  starts on the quarter-hour it landed in, rounded down.
- Only times the post screen offers: no day it does not list, no hour of today that has passed.
  Today's hour under way stays while one of its quarters is left and starts at that quarter (at
  17:40 it is "Add a time, Today 17:45"); a tap higher up in it gives that quarter too.
- The hours lie under the slot blocks, "+N more" and the "now" line, which keep their taps. An
  hour behind a block still has its link: a screen reader can add a slot at a friend's time.
- A press shows a faint band, an hour tall, from the start it stands for; nothing else about the
  grid changed.
- Each day's hours are a list of their own after the day's slots, labelled "Add a time,
  Tomorrow, by hour", with links named "Add a time, Tomorrow 18:00". They are out of the Tab
  order: the day's "+" is the keyboard's way to the same form. A click without a pointer (the
  keyboard, a screen reader) goes to the full hour the link names.
- The post screen is not loaded ahead for these links (`data-sveltekit-preload-data="false"`).
- `src/lib/week-layout.ts` gains `tapHours(firstHour, lastHour, firstStart)` (the tappable hours
  of a day, each as the earliest start a tap in it gives, in minutes after midnight) and
  `tappedStart(from, fraction)`. The load of `/week` adds `hours` to each day.

**The week always shows 08:00 to 23:00.** The axis no longer shrinks to the hours that have
slots: it is never less than 08–23, and grows to an hour either side of a slot outside that
(00–24 when a slot crosses midnight). On a phone the grid is now about 900 px tall, so with
scripts the page opens once at the present hour: scrolled so that today's "now" line is about a
quarter of the way down the screen, or as far as the page goes (in the evening the grid ends
first). Not when the page is already scrolled, not on coming back to it, not on the 30-second
refresh, never sideways, and not animated. Without scripts it opens at the top.

**`/new` opened for a day is the custom row alone.**

- `/new?day=…` (a day's "+" or a tapped time) shows the day, start, length, note and Post: no
  "Now" or "Tonight" buttons and no "Or pick a time" heading. `/new` without a day is unchanged.
- `/new` accepts `start=HH:MM` beside `day`: used when the form offers that start on that day (a
  quarter-hour step, today not one that has passed), ignored otherwise and without a valid day.
  The length is one hour, as it always was by default.
- Precedence for day and start: picked on the screen, then what a refused post sent back, then
  the address, then the default.
- The custom form carries the day the screen was opened for in a hidden field, `asked`. The
  `custom` action checks it as the address's day is checked and hands it back with a refusal, so
  the page that answers a refused post (whose address names no day) still has no presets. This
  also ends the "not done" item of #24: with no presets on that screen, none can be refused.
- `src/lib/presets.ts` gains `offeredStart(start, day, now, tz)` and
  `chosenStart(starts, wanted, fallback)`, and exports `stepLabel(minutes)`.

**The note's placeholder is "let's yap / league duo?".**

**Size.** The `/week` document grew from about 11 KB to 27 KB (empty week) and from 21 KB to
37 KB (21 slots), uncompressed: 105 links of about 137 bytes each. The page has 444 elements
where it had 225; load timings in the test browser did not change.

**For the owner to check on a phone** (the tests drive real touch input, but only in desktop
Chromium):

- On an iPhone and on an Android phone: scrolling the week sideways and the page up and down,
  starting with the finger on an empty time, opens nothing; a tap does.
- The calendar now shows the whole day from 08:00 to 23:00, and opens at the present hour.

## Decision

**[2026-11-28] An empty time in the week can be tapped**
What: Tapping empty space in a day's column starts a slot there. This reverses the calendar
issue's choice (#24) to leave that out.
Why: The owner asked for it after using the week: the gaps are what the screen shows, and the
natural thing to do with one is to tap it.

**[2026-11-28] Links decide, the browser tells a tap from a drag**
What: The hours are real links and navigation happens only on `click`; the scripts watch no
touches. They only refine the start from where the click landed, and only for a plain pointer
click.
Why: It works before the scripts load, and a finger that scrolls never produces a `click`, so
there is no gesture code to get wrong.

**[2026-11-28] The axis is never less than 08–23**
What: This replaces "The axis shrinks to the hours in use, with guards" (#24): `axisHours` now
starts from 08–23 and only grows.
Why: With the shrinking axis a week whose only slot was at 09:00 had no evening to tap, which
defeats tapping a time. The cost is a taller grid on a phone, met by opening at the present hour.

**[2026-11-28] Hour links are not Tab stops**
What: `tabindex="-1"` on every hour link; the day's "+" stays the keyboard's route.
Why: Fifteen or more extra stops per day would bury the slots for a keyboard user, and the "+"
reaches every time through the form.

**[2026-11-28] Opened for a day, the post screen has no presets**
What: With a valid `day` the "Now" and "Tonight" buttons are not shown.
Why: They are about this moment; someone who picked a day or a time in the calendar has
already said when.
