# 28 — Chat, screen: the chat block on a catch-up, with its notification

## Status

The people on a call can now write each other a few words on the catch-up's page, and are told
when someone does. The rules are issue #26's (`chat/index.ts`); this is their screen.

- **Where:** under the call's card on `/slots/[id]`, above "Cancel" / "Can't make it", on the
  three views of people on a call (`MineClaimed`, `ClaimedByMe`, `Joined`). The block is
  `src/routes/slots/[id]/Chat.svelte`. The page declares it once as a snippet and hands it to
  whichever of the three views is shown.
- **What is on screen:** the messages, oldest first (other people's under their name on the
  left, the viewer's own on the right), each with the time it was written (`HH:MM` in the
  viewer's zone, small and muted); a line "«Name» joined" at the point from which that person
  reads; a one-line field with the placeholder "Message" and a "Send" button. Nothing else: no
  heading, no list of readers, no standing sentence. An empty chat is the field and the button.
- **Only when broken:** the rules' own sentence under the field ("Type a message", "Keep it to
  500 characters or fewer", "Too many messages at once. Try again in a minute", "This chat is
  full. Say the rest on the call"), or, when the post never reached the server, "You're offline,
  so it wasn't sent. Tap again in a moment." / "Catchup didn't answer, so it wasn't sent. …".
- **For a screen reader:** the list is a `log` named "Chat" (a new line is read out when it
  arrives), the field has a real label "Message", and the viewer's own lines begin with "You".
- **Messages are text:** no markup is read from them and no links are made; line breaks are
  kept; each has its own text direction.
- **Size:** the list is at most 11rem tall and scrolls inside itself. With scripts it starts at
  the newest line and follows new ones while the person is at the bottom; scrolled up, it stays
  where they put it; their own message takes them back to the end. **Without scripts the list
  starts at its oldest line** and is scrolled by hand.
- **Load data:** `chat: { items }` on the three on-call views and on no other (absent, not
  `null`; the chat rules are not even asked elsewhere). `items` are `listMessages`' as they are.
  Who else can read the chat (`readers`) is not sent: the card names the people on the call.
- **Action `?/say`** (field `body`): written → the redirect to the page every action gives;
  not on the call → the same redirect, whatever was sent; refused →
  `fail(400, { say: { body, message } })`, where `body` is what was typed, cut to its first
  2,000 characters (`keptText`). A missing field or a file is an empty message.
- **Freshness:** still one `autoRefresh`, now started from an `$effect`: every 5 seconds while
  the page has a `chat`, every 15 otherwise, the earlier timer stopped when the interval changes
  (an owner's open slot becomes a chat page through a refresh, without being opened again).
  `autoRefresh` itself is unchanged: a turn is skipped while the page is not visible, so a
  hidden tab or a locked phone asks nothing at either interval.
- **Notification** (`notifyChatMessage(slotId, authorId, messageId)` → `announceChatMessage` in
  `push/slot-events.ts`): to the other people on the call who can read that very message, on
  devices with "Activity" on, never to its author. Title "«Name» · 18:00–19:00" (the reader's
  zone, with the day when it is not today, "UTC" when their zone is not known); body the message
  on one line, at most 120 characters ("…" as the 120th of a longer one). No note, no number.
  Tag `chat-<slot id>` and a push-service topic of the chat's own (`chatTopicFor`). At most one
  per person and call in 60 seconds (`push-chat:<slotId>:<personId>`, in memory like the other
  counts, spent only when that person would be rung).
- **Every earlier notification is byte for byte what it was.** `sendAll` gained a last argument
  (the topic, by default the slot's); nothing else that existed was touched. A test fires every
  earlier event and holds each send to the slot's tag, address and topic and to the four fields.
- **Privacy tests:** both matrices in `share.e2e.ts` have two more states (a call with a chat
  between its two people, and one a friend joined after the first line): someone who is not the
  owner's friend, and a friend of the owner alone, get the same page and data to the byte with
  and without a chat, with none of its words, `authorName`, `joinedName` or a `chat` key in
  either, and `?/say` from them answers like a slot that was never there and writes nothing.

Known and accepted:

- **Someone with the page open is still notified** (at most once a minute). The service worker
  must show something for every push (an iPhone takes the subscription away otherwise), and the
  server does not know who is looking.
- **When a joiner is given the claimer's place** (the claimer gave the slot back), their view
  changes and the chat block is made anew: the half-typed line stays (the page holds it), but
  the field loses the focus and the list goes back to its newest line.
- **A notification's text is cleaned, the page's is not.** Format characters are dropped from
  the name and the message in a notification, which also takes apart emoji that are joined from
  several (a family, a flag with a skin tone) and the joiners some scripts use. The page shows
  the message as written.
- **Text typed while a message is on its way is kept** only if it follows what was sent; a field
  rewritten meanwhile is left as it is, so the sent words may still stand in it.

For later issues:

- **`enhanceInPlace` could take an option "stay where you are".** `Chat.svelte` wraps the
  callback it returns and replaces SvelteKit's `update()` for a redirect to this same page with
  `goto(…, { reset: false, refreshAll: true, replace: true })`, and for a refusal with
  `update({ navigate: false })`, because the default puts the focus on the page and scrolls to
  its top after every message (closing a phone's keyboard). That wrapper belongs in
  `#lib/enhance-in-place.ts`, which was outside this change's files.
- **`lockScreenText` in `push/messages.ts`** (whitespace runs to one space, control and format
  characters dropped) is used for the chat's notification only. The titles of every other
  notification still carry display names as stored (issue #42): pass them through it.

## Decision

**[2026-11-28] The chat sits inside the call's views; the page keeps what is typed**
What: The block is rendered by the view of the person's place on the call, between the card and
the confirm, and not once by the page (which would put it under "Can't make it" in the page's
order, or in another place on screen than in the page). The text in the field is page state,
bound into the block, and is cleared only when the page shows another slot.
Why: The one change of view a person on a call can go through (joiner to claimer) must not eat a
half-typed line, and where a thing is read by a screen reader should be where it is seen.

**[2026-11-28] Less on screen than the issue asked for**
What: No heading, no "You, Ana and Bob" line, no "…and sees messages from here", no permanent
line about notifications and messages disappearing. The joined marker is "«Name» joined". A time
stands beside each message; the joined marker has none.
Why: The owner's rule from first use: labels and buttons, and a rule only when it is broken. The
card above already lists who is on the call. The time earns its place: "calling in 5" means
nothing without when it was said.

**[2026-11-28] Sending keeps the page still**
What: With scripts, a sent message leaves the focus in the field and the page where it is
scrolled; the field is emptied when the server has the message, not when Send is tapped. Send
is never disabled (a second tap while one is under way is dropped), and tapping it puts the
focus back in the field. Tapping into the field scrolls it and Send clear of the bottom bar and
the floating "I'm free" button.
Why: On a phone, focus leaving the field closes the keyboard, and a chat that closes the
keyboard after every line is not usable. A control that is disabled while it has the focus
drops the focus onto the page.

**[2026-11-28] A chat notification has a tag and a topic of its own, and rings once a minute**
What: `chat-<slot id>` and `chatTopicFor(slotId)`, never the slot's. One push per person and
call per 60 seconds, counted from the message that rang them; the messages in between are on
the page, which asks every 5 seconds.
Why: News about a call replaces older news about it ("Mira is joining" in the place of "Bob will
call you"), and a chat line must not take the place of either. Being rung for every line of a
quick exchange is what makes people turn notifications off.

**[2026-11-28] A notification is one line, whatever was typed**
What: In the notification only, every run of whitespace in the message and in its author's name
is one space, and control and format characters are dropped, before the message is cut at 120.
Why: A message with line breaks in it could draw what looks like a second notification under
its own ("Ana · 18:00–19:00 / That call is off."), on a locked screen where nothing else says
who wrote it.

**[2026-11-28] A refused message comes back cut at 2,000 characters**
What: The text of a refused send is returned to the field whole up to 2,000 characters, four
times the longest message, and cut there.
Why: Enough to shorten anything a person typed; a pasted file should not travel back in the
page.
