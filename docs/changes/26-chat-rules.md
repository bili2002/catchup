# 26 — Chat, rules: private messages for the people on a catch-up

## Status

The people on a call can write each other a few words. The data model and the tested server
rules are on `develop`; **no screen calls them yet** (the chat block and its notifications are
issue #28), so nothing a person can do in the app has changed.

- **Model** (migration `0003_chat`, one `CREATE TABLE` and one index, no change to any existing
  table): `slot_messages(id, slot_id, author_id, body, created_at)`, indexed by
  `(slot_id, created_at)`, going with its slot and with its author.
- **Rules** (`src/lib/server/chat/index.ts`): `postMessage(db, slotId, authorId, body, now)` and
  `listMessages(db, slotId, viewerId, now)`. `src/lib/server/chat/store.ts` holds the writes and
  the three erasures. Nothing outside `chat/` touches `slot_messages`.
- **Erasing:** `vacateClaim` (when the slot goes back to `open`), `cancelSlot` and the hourly
  `cleanUp` (every slot that has ended) erase a chat, each inside its own transaction.
- **Fixtures:** `insertMessage` in `db/fixtures.ts`, `seedMessage` in `e2e/seed.ts`.

What the screen issue (#28) must know:

- **The chat ends when the slot ends, even if the call is still going.** From `ends_at` on,
  nobody can read or write it, exactly as the slot's page is gone from then on. Two people still
  talking at 19:00 on an 18:00–19:00 slot have no chat any more. The screen's line "Messages
  disappear when the call ends" is about the slot's end time.
- **`listMessages` returns one ordered list**, `items`, of two kinds: `message` and `joined`. The
  `joined` lines are already in their place: render the list top to bottom and do no comparing of
  times on the screen. Put `chat` in the load data only when `listMessages` is not `null`.
- **Render `body` as text.** It is stored as written and can hold anything: angle brackets, line
  breaks, control characters, right-to-left overrides. Give each message its own element with
  `dir="auto"` (or `unicode-bidi: isolate`) so one message cannot reorder the line after it.
- **Call `postMessage` at top level or inside an `immediate` transaction**, never inside a
  deferred one that has already read (the same rule as the group rules, for the same reason).
- **Pass the text as a string:** `String(form.get('body') ?? '')`. A body that is missing or not
  a string throws for someone on the call (someone off it gets `not_on_call` first).
- **Take `Date.now()` after the last `await`**, right before calling a rule, as the slot page's
  actions do today. Who reads what is decided by comparing times: a join whose time was taken
  before an `await` can be stamped earlier than a message that was written first, and that
  message would then be shown to the person who joined.
- **`not_on_call` is not an error to show:** answer it with the bare redirect every other action
  gives. Every other refusal (`empty`, `too_long`, `too_fast`, `chat_full`) is given only to
  people on the call and has a `message` to show beside the kept text.
- **Notification recipients:** the candidates are `peopleOnCall(db, slotId)` without the author;
  send to a candidate only if `listMessages(db, slotId, candidateId, now)` contains the item with
  the id `postMessage` returned, and take the text from that item. That is the push rule already
  in force (recipients chosen through the view at send time), and it keeps the reading rule in
  one place.
- **Never browser-test the limits** (20 a minute, 200 a chat): the limiter is in memory and shared
  by every test.

Known and accepted:

- **The 200 is counted over the whole chat**, not over what one person can read. `chat_full`
  therefore tells a late joiner that messages from before they joined exist, and someone who
  filled the chat on purpose (in front of everyone, at 20 a minute) could work out how many. What
  those messages say never leaks. The screen's own "joined and sees messages from here" line
  already says earlier messages may exist.
- **Rows outlive the slot by up to an hour.** Nobody can read a chat from `ends_at` on, but its
  rows stay in the file until the next hourly cleanup (which also runs when the server starts).
- **The clock is trusted.** Who reads what is decided by comparing a message's time with the time
  a person came on the call, both from the server's clock. If that clock is set BACK by some
  amount while a call is on, a person who joins just afterwards could read messages written in
  that amount of time before they joined. Not fixable without a counter on both tables.
- **A lone UTF-16 surrogate** (half a character, which no form can send: a request is decoded as
  UTF-8 first) is stored as U+FFFD. Every other text is stored exactly as written.
- **A claimer whose account is gone** (account deletion is not built) leaves the slot `claimed`
  with nobody in that seat: then nobody has its chat, and what is left of it goes at the cleanup
  after the end.

## Decision

**[2026-11-27] A catch-up has a chat, for the people on its call and nobody else**
What: While a slot is claimed and has not ended, its owner, its claimer and its joiners can write
and read short messages. Who that is comes from `peopleOnCall` in `slots/seats.ts` and from
nowhere else, under the same friendship tests the slot views make: the call has a claimer who is
the owner's friend, and a joiner is the owner's friend. So the chat exists exactly where the
slot's page shows a call (`mine-claimed`, `claimed-by-me`, `joined`). Anyone else, whatever they
are to the slot (a friend who could join, a friend who sees it as taken, someone who was on it
and left, a stranger), gets from both functions exactly what a made-up slot id gets: `null`, or
`not_on_call`, whatever they send. No function returns a message, a count or a sign that a chat
exists to them, and `listFeed` and `getSlotForViewer` do not know the chat is there.
Why: "Calling in 5" should not need another app, and a chat is only safe to offer if it can
never show a word to someone who was not part of the call when it was written.

**[2026-11-27] Each person reads from when they came on the call, strictly after**
What: The owner reads every message of the chat. The claimer reads the messages stamped after
`claimed_at`, a joiner those after their `joined_at`: strictly after, so a message stamped in the
very millisecond someone came on counts as written before they did, and they never get it (their
own message of that millisecond included). A joiner promoted to claimer keeps `joined_at` as
`claimed_at`, so they read exactly what they read before. Someone who leaves and joins again
starts over at the new join and does not get back what they could read before.
Why: A tie has to fall one way. Falling toward hiding costs, at worst, one message somebody
wrote in the same millisecond as a join, to a list of readers their page had not yet shown them.
Falling the other way would show a newcomer a message written before they arrived.

**[2026-11-27] A chat is erased by whatever ends its call, in the same transaction**
What: A slot has messages only while it is `claimed`.

- The claimer gives the slot back, or the owner and the claimer stop being friends, with nobody
  else on it: the slot is open again and its chat is erased (`vacateClaim`). The next claimer
  starts a new one, and would read nothing older even if a row had survived: two guards.
- The same with joiners on it: the earliest joiner takes the claimer's place and the call, and
  its chat, go on. The person who left reads nothing from that moment.
- The owner cancels: erased (`cancelSlot`), joiners or not.
- The slot ends: nobody can read it from then on; the hourly `cleanUp` erases the chat of every
  ended slot (ended claimed slots are kept for good, so nothing would cascade).
- A slot or an author that is deleted takes its messages with it.

`postMessage` checks the seat and writes under one write lock, so a message cannot land on a
slot in the moment it is being given back or cancelled.
Why: A chat that outlived its call would be read by the next people to hold the slot. Erasing in
the same transaction as the event leaves no moment in which that could happen, and a test walks
hundreds of random rule calls to show that no slot outside `claimed` ever has a message.

**[2026-11-27] What a person wrote stays when they leave**
What: Leaving a call, or being taken off it, takes away what a person can read, at once. What
they wrote stays, under their name, for the people who could already read it, until the chat is
erased. Nobody can edit or delete a message.
Why: The others had already read it, and a conversation with holes in it is harder to follow
than one with a person who has gone. Every reader of a message was on the call with its author,
so the name tells them nothing new.

**[2026-11-27] The chat's answer puts the "joined" lines in place**
What: `listMessages` gives `{ items, readers }`. `items` are the newest 50 messages the viewer
may read, oldest first, and among them one `joined` line for each other person who came on the
call at or after the first of those messages, placed so that the messages below it are exactly
the ones that person can read (last, when nothing was written since). `readers` are the other
people who have the chat now. There is no author id, no total, and nothing that says more
messages exist than were given. (The issue asked for the lines as a separate list.)
Why: Where the line goes is the reading rule again. Deciding it on the server keeps that rule in
one module; a screen that placed the line one message off would tell people the wrong thing
about who can read what.

**[2026-11-27] Limits, and text kept as written**
What: A message is trimmed and otherwise stored as written: 1 to 500 characters counted in code
points (as the slot note is), at least one of them something a person would see (text that is
only spaces, control or format characters, characters drawn as nothing, or marks with no letter
to sit on is refused as empty).
Text over 2000 UTF-16 units is refused before anything is done with it. One person can send 20
messages a minute over all their catch-ups (the in-memory limiter: a fixed window from their
first message in it, forgotten on a restart), and one chat holds 200 (counted in the database
inside the write transaction). Whether the person is on the call is decided first; only a
message that was written counts toward the 20, not a refused one and not one whose write failed.
Why: It is a note pad for a call, not a messenger. Nothing is escaped or cleaned on the way in
because the screen renders text as text; cleaning in two places is how text gets mangled.

**[2026-11-27] One module touches `slot_messages`**
What: `chat/store.ts` writes and erases; `chat/index.ts` holds every read and every rule.
`store.ts` imports only the schema and the id maker, so `slots/seats.ts` (which the friends
module uses) can call it without a cycle.
Why: The same reason only `seats.ts` touches `slot_participants`: one place for the rules of a
table whose whole point is who may see it.
