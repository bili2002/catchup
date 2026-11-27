# 7 — Share a slot into a chat: the link, its preview, and joining from it

## Status

An open slot can now be dropped into a chat as a link, and a person who is not connected yet can
get in through it.

- **The owner's slot page** (`/slots/<id>`, while nobody holds the slot) has a Share button and
  the line "Anyone who opens this link can connect with you." It shares one sentence, "I'm free
  18:00–19:00 today if anyone fancies a call", with the address `/slots/<id>?via=<token>`, where
  the token is the owner's invite token. The sentence says "18:00–19:00 my time" when some
  friend's clock shows another time at the start or the end of the slot. The link is also
  printed under the button, to copy by hand where the button cannot work (it needs the page's
  scripts). Straight after posting (`?posted=1`) Share is the page's main button.
- **Opening `/slots/<id>?via=<token>`**, where the token is some person's current invite token:
  - signed out → on to `/join/<token>?next=/slots/<id>`; after typing a name the person is that
    person's friend and lands on the slot, ready to claim;
  - signed in and not that person's friend → "«Name» shared this with you" and one button,
    "Connect and view" (the new form action `?/connect`, field `via`), which makes the two
    friends and shows the slot page;
  - signed in, and the token is the viewer's own or a friend's → the slot page as always.
- **A `via` that is nobody's current token** (missing, mistyped, or replaced since) is as if it
  were not there: every viewer gets what they got before this change. Getting a new invite link
  on the Friends screen therefore also switches off every slot link shared earlier.
- **The link preview** is on the join screen: when its `next` is a slot of the inviter's that is
  open and not over, the head has Open Graph tags: "«Name» is free for a call", "Tap to grab it"
  plus the note, and the picture `static/og.png` (1200×630). No time, and no `og:url`.
- **`src/lib/server/slots/share.ts`** — `resolveShare(db, slotId, via, viewerId)`,
  `sharePreview`, `connectByShare`, `sharedJoinPath`, `sharedSlotId`. Imported directly; the slot
  rules' `index.ts` does not export it. `resolveShare` takes no `now` (the issue's signature had
  one): it reads no slot, so nothing in it depends on the time.
- **On the join screen, when `next` is a slot's page**, the "Already joined? …" card stands
  directly under the heading, before the name field, where an invite link has it at the bottom.
- The slot page's "WhatsApp" link now has `rel="noreferrer"`.

Outside the issue's "Touched files": one field in the join screen's `load`, one block in its
head and the place of its "Already joined?" card (`src/routes/join/[token]/`), for the first and
the last decision below. The join screen's actions are unchanged.

## Decision

**[2026-11-27] The link preview is drawn on the join screen, not on the slot page**
What: A signed-out request for `/slots/<id>?via=<token>` is answered with a 303 to
`/join/<token>?next=/slots/<id>`, and it is the join screen that carries the Open Graph tags,
when `next` names a slot of the inviter's that is open and has not ended.
Why: The issue asks for two things that cannot both happen on the slot page: a signed-out visitor
is redirected to the join screen, and the server-rendered head has the preview tags. The apps that
draw previews (WhatsApp, iMessage, Telegram) fetch the link signed out, so they get the redirect,
and a redirect has no head. They do follow it, so the tags are put where they end up. The
alternative, answering signed-out visitors on the slot page itself, would have meant a second
join form there.

**[2026-11-27] Whether a shared link offers to join or connect depends on the token alone**
What: The offer is made when `via` is somebody's current invite token and the viewer is not that
person or their friend, whatever the slot in the address is: live, claimed, cancelled, ended,
deleted, another person's, or never there. `resolveShare` reads no slot at all. Everything about
the slot itself needs the slot to be that person's own: the preview (their open, not-ended slot
only), and the slot page after connecting (through the ordinary slot rules). Another person's
token on a slot offers that person's invitation, shows nothing of the slot, and ends on "That
one's gone" unless the viewer could see the slot anyway. That holds for the slot's owner and the
owner's friends too: with a third person's token in the address they are offered that person's
invitation first. Only a link edited by hand looks like that; the app never makes one.
Why: The issue says two things here as well: a link whose `via` is "not the slot owner's current
invite token" must change nothing, and a link to a slot that ended must still let a newcomer in.
The hourly clean-up deletes ended unclaimed slots, so for an old link there is often no row to
ask who the owner was. An offer that depended on the row would also tell whoever holds the link,
a day later, whether anybody took the call (a claimed slot is kept, an unclaimed one is not). And
the offer gives nothing that the same token does not already give at `/join/<token>`.

**[2026-11-27] Opening a shared link changes nothing; only a button does**
What: A GET of a shared link, by a person or by a chat app drawing a preview, creates no
friendship and no account, and counts against no rate limit. Connecting is a form post
(`?/connect` here, `?/join` and `?/connect` on the join screen).
Why: Chat apps fetch every link posted into them, some more than once, and browsers preload.

**[2026-11-27] The connect screen and the preview say as little as they can**
What: "«Name» shared this with you" carries the sharer's name and nothing of the slot, in the
page or in its data, and is the same screen whatever became of the slot. The preview has the
owner's name and the note and nothing else from the slot; it is there only while the slot is open
and has not ended, so a claimed, cancelled, ended, missing or other person's slot all give the
same join screen. The slot page's data carries `share` (which holds the owner's invite token) only
on the owner's own open slot, and `sharedBy` only on the connect screen; other viewers' data is
what it was.
Why: The join screen with the preview is readable signed out by anybody who has the address, so
it must not show more than the sharer chose to put in the chat. No time is shown because the
reader's time zone is not known there. The address is not repeated in an `og:url` tag, and the
one link that leaves the site passes no referrer, because the address holds an invite token.

**[2026-11-27] "my time" goes by the clock, not by the zone's name**
What: The shared sentence says "my time" when a friend's stored zone is at a different offset from
UTC than the owner's at the start or at the end of the slot. Friends whose zone is not known, or
is one the server cannot read, are left out.
Why: Sofia and Athens are two zone names and one clock; saying "my time" to friends who all read
the same time is noise. The issue's wording ("a stored time zone different from mine") would have
triggered it there. The end counts because a slot can run across a clock change in one of the two
places: London and UTC agree at 00:30 on the last Sunday of March and are an hour apart at 01:30.

**[2026-11-27] A slot link's join screen asks "Already joined?" before it asks for a name**
What: On `/join/<token>?next=/slots/<id>` the card "Already joined? On the phone or browser you
used before, open Settings → Add another device." comes directly under the heading. It goes by the
address alone, not by what became of the slot.
Why: An invite link goes to one person who has not joined. A slot link goes into a chat of people
who mostly have, and any of them who opens it in a browser where they are not signed in (a chat
app's own browser, a second phone) is shown a name field. Typing a name there makes a second
person. The guidance was at the bottom of the screen, under the Join button.
