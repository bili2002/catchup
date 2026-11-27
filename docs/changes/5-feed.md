# 5 — Feed: friends' and my slots, grouped by day

## Status

The home page is the feed:

- **`/`** lists what `listFeed` returns for the signed-in person, under the headings "Now", "Later
  today", "Tomorrow", then the weekday. Headings with nothing under them are left out.
- **Each slot is a card** (`src/lib/components/SlotCard.svelte`): the owner's name ("You" for my
  own) and the time range in the largest text, the note, and one line for where the slot stands. On
  a friend's open slot that line is a "Claim" button, which posts the slot page's `?/claim` and
  lands on the slot page. The whole card opens `/slots/<id>`.
- **Two empty states:** with no friends, an explanation and a link to `/friends` (shown above my
  own slots too, since nobody can see those yet); with friends and nothing to show, "Nobody's free
  right now" and an "I'm free" button.
- **It refreshes itself** through `autoRefresh`: every 30 seconds while it is on screen, and at
  once when the person comes back to the tab or the window. A refresh is what adds new slots,
  moves one that has begun up to "Now" and takes an ended one off the page.
- **`src/lib/feed-sections.ts`** — `feedSections(rows, tz, now)`, the pure function that cuts the
  rows into sections.

The "I'm free" button in the empty state and the one in the layout point at `/new`, which the post
screen issue adds.

## Decision

**[2026-11-26] The feed's headings are "Now", "Later today", "Tomorrow", then one per day**
What: This replaces "Today / Tomorrow / This week" from the earlier day-grouped-feed entry. A slot
under way is under "Now" whatever day it began on (one from 23:45 to 00:15 is still "Now" at
00:05). The days after tomorrow are named by weekday. A slot can start up to 7 days ahead, and the
seventh day has today's weekday, so that one is headed by a short date ("Thu 3 Dec") instead.
Why: "Who can I call right now" is the first question the screen answers, and it is a different
one from "who is free tonight". One heading per day keeps the feed readable as the calendar it
stands in for.

**[2026-11-26] The server cuts the feed into sections; the page only draws them**
What: The page's load calls `feedSections` with the server's clock and the viewer's zone, and the
page keeps no clock of its own. Between two refreshes (30 seconds) the page can be that much
behind: a slot that just ended may still be shown, and tapping "Claim" on it leads to the slot
page's "That one's gone".
Why: One clock decides both which slots are visible and where they are filed, so the two cannot
disagree, and a phone with a wrong clock sees the same feed as everyone else.

**[2026-11-26] "Claim" on a card is a plain form post, with no handling of its own**
What: The card's form posts to `/slots/<id>?/claim` without scripts involved. The slot page
answers every outcome, the lost race included. A tap with no connection gets the browser's own
"no connection" page; going back returns to the feed.
Why: It works before the page's scripts have loaded, and every answer to a claim already lives on
the slot page. The inline "You're offline" message exists there, on the screen whose one job is
that button.
