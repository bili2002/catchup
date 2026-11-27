# 25 — Group catch-ups, screens: open, join, leave and who starts the call

## Status

The group rules (#23) now have their screens. Nothing is sent for the new events yet: the group
notifications are issue #27, and each new action has a spot marked `#27` for its call.

- **Slot page** (`src/routes/slots/[id]/`): the owner and the claimer of a claimed call get "Let
  mutual friends join" behind a confirm, then the line "Open to mutual friends" with "Close it
  again" while nobody has joined. A mutual friend gets the `Joinable` screen (who is catching up,
  who else is in, who will call, Join, and one line about phone numbers on WhatsApp). A joiner
  gets `Joined` (everyone on the call, "Can't make it"). `People` lists the others on a call with
  WhatsApp / Call only for the viewer's friends.
- **Actions:** `?/open`, `?/close`, `?/join`, `?/leave`, each answering with a 303 to the page.
  `?/release` now answers `?left=1` when someone took the claimer's place, `?released=1` as before
  when the slot is open again. `?/cancel` is unchanged.
- **Notices** (`noticeFor` in `slot-page.ts`): `?full=1` (lost the last seat, heading on "Taken"),
  `?left=1` ("You're out."), `?kept=1` ("Someone has already joined"), `?changed=1` ("Mira has it
  now, so it wasn't opened."). Each is honoured only on the views that bear it out.
- **Load data:** no new key. Everything the screens show is on `slot` as `getSlotForViewer` builds
  it per view. `wantsNudge` is unchanged: a joiner gets no "turn on notifications" line until #27
  sends them something.
- **Feed card:** `joinable` says "Catching up with Bob" with a Join link to the slot's page;
  `joined` says "You're in". With joiners, `mine-claimed` says "You start the call" and
  `claimed-by-me` "You're in".
- **Week:** a `joinable` block is named after both people ("Ana & Bob") and drawn as an open slot;
  a `joined` block is drawn as an agreed call.
- **Shared code:** `ConfirmDetails` has an optional `tone` (`danger` by default, `primary` for the
  open confirm), and with scripts scrolls itself into view when it opens, clear of the bottom bar
  and the floating button (a glide, or a jump for someone who asked for less motion). The slot
  page's browser tests share `slot-test-helpers.ts`.
- **For a screen reader:** every WhatsApp / Call link says whose it is ("WhatsApp Bob"), the
  claimer's big buttons included. Opening a call and closing it again change neither the heading
  nor the title, so after the viewer's own tap the status region says "Open to mutual friends" or
  "Closed to mutual friends" (the second is on no screen).
- **Feed:** the greeting "Hi, «name»" wraps a 40-character name instead of scrolling the page.
- **Tests:** `group.e2e.ts` (the paths above), `share.e2e.ts` (the non-friend matrix now includes
  opened, joined and full calls; a second matrix proves a friend of the owner alone gets the same
  page and data, to the byte, for a claimed, an opened, a joined and a full call).

## Decision

**[2026-11-27] With anyone joined, the owner starts the call**
What: Between two people the claimer calls the owner, as before ("It's yours — call Ana"). From
the first joiner on, the owner calls everyone: the owner reads "You start the call" and "Call Bob,
then add the others", and the claimer reads what a joiner reads, "You're in — Ana will call you".
When the last joiner leaves, the two-person wording is back.
Why: Six people who each wait for another never talk. One rule that names one person removes the
question, and the owner is the one person everybody on the call is a friend of.

**[2026-11-27] Nothing says who opened a call, or that anyone took the claimer's place**
What: Both of the two people see "Open to mutual friends", not who opened it (the rules keep no
record; the notification in #27 can name the person, since the action knows who tapped). Someone
moved into the claimer's place sees the ordinary claimer's page: unchanged while others are
joined, "It's yours — call Ana" when they are alone with the owner. The owner is not told who
gave it back.
Why: The rules were written to keep no trace of either ("nothing records who left"), and a screen
cannot show what is not kept. The headings already tell each person what to do next.

**[2026-11-27] Opening is checked against the name the owner was shown**
What: The owner's open form posts the claimer's display name as its warning showed it. In one
`immediate` transaction the action looks at the slot as the owner now sees it; if someone else
holds it, nothing is opened and the page says who has it now (`?changed=1`). The claimer's form
needs no check: the two people cannot change without them. Closing, joining and leaving call
their rule at top level.
Why: Opening shows the call to the mutual friends of a specific pair, so what happens must match
what the confirm said. The page has only a name for the claimer (no id leaves the server), so two
friends with the same display name pass for each other; accepted. The two names are compared
with line breaks taken as one kind and whitespace around them left out (`sameName`): a browser
posts a form's line breaks as CR LF.

**[2026-11-27] Joining always goes through the slot's page**
What: The feed card's Join is a link to the slot's page, not a form post as Claim is.
Why: That page carries the two lines a person should read before joining: who will call, and that
a WhatsApp group call shows everyone's number to everyone, which is the one thing the app's rule
(numbers pass only between friends) cannot hold once the call starts.

**[2026-11-27] Wording under the owner's "minimal" rule**
What: The issue's explanatory sentences were cut to the ones that prevent a mistake: the open
confirm (who will see it, and that the other is told), who will call, the WhatsApp number line,
and the group wording of the cancel and release confirms. Not said anywhere: the limit of six
(a full call is plain "Taken"), "nobody joined yet", or any count of zero.
Why: The owner's rule from first use: less text on screen; a limit is shown only when it is met.
