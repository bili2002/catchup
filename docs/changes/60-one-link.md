# #60 Friends: offer only the short link

## Status

- **With a username**, Friends offers one link card, "Your link": the short link (`/@<username>`)
  with one Share (primary once there are friends, as the invite Share was) and a quiet
  `ConfirmDetails` "Stop old slot links" ("Slot links you already shared will stop connecting
  people." / "Yes, stop them"), which posts the same `?/rotate` and then says "Old slot links have
  stopped working." The "Your invite link" card is gone for them. Their empty state is "Nobody here
  yet. Only your friends see the times you post, and you see only theirs." with "Share your link"
  (the short link), and Remove's warning is only "Remove <name>? You'll stop seeing each other's
  free slots."
- **Without a username**, Friends is as before: the invite card, "Get a new link", the long
  empty-state sentence and Remove's second sentence.
- Feed and Week empty states, for everyone: "…so start by sending a friend your link." and the
  button "Share your link" (to Friends).
- Unchanged: invite tokens, shared slot links (`?via=<invite token>`, still connecting at once),
  `/join/[token]`, the short-link page, and the Friends load (`inviteUrl` is still in its data).

## Decision

**[2026-11-28] Friends offers one link: the short link, when there is one**
What: People with a username share only `/@<username>` from Friends; the invite token lives on
only inside shared slot links, and replacing it is worded as stopping those.
Why: The owner wants one link to send. The short link carries no secret and leads to a request;
slot links still need the token to connect at once, so the rotate control stays.
