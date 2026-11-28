# 52 — A limit on "taken" answers through invite links

## Status

Invite tokens are in every shared slot link, and the invite join used to answer "That one is
taken" to anyone holding one, as often as they liked. Now:

- **`joinByInvite(db, inviterId, input, clientAddress, now)`**: the visitor's address is new
  (null `inviterId` is still the setup link). The one caller is `/join/[token]`'s `join` action,
  which passes `clientAddress(event)`.
- **Order** (the same as `signUp`, through shared private helpers in `friends/invites.ts`): the
  setup link once somebody exists (`invite_invalid`); the name, username and password rules,
  from the typed text alone and never counted; the limit; whether the username is taken; the
  hash; the transaction. Two visible changes:
  - a post with a taken username AND a broken password rule now gets the password reason (as
    `/join` does); before, it got "taken";
  - the setup link once somebody exists says `invite_invalid` before looking at the name (a blank
    name used to get `name_empty`). Through the route this happens only in a race, as
    `lookUpInvite` answers 404 first.
- **The limit** (in memory, like the others), on "taken" answers only:
  `invite-taken:<addressBlock(address)>` 5 an hour (`INVITE_TAKEN_ADDRESS_LIMIT`), the setup
  link included. Once it is used up, every post from that visitor that passed the typed rules
  gets `busy()` ("Catchup is busy right now. Try again in a moment.", 503, about no field) before
  the username is looked up or anything is hashed, whether its username is taken or free.
  Looking, looking up and counting happen with nothing awaited between them, so posts arriving
  together are counted one by one. Its key is separate from sign-up's (`sign-up:<block>`):
  neither spends the other's count.
- **Address unknown** (`UNKNOWN_ADDRESS`: the proxy did not send the address header): no limit,
  and one line in the log per process, naming no request.
- **Browser tests** spend 1 "taken" answer per run (budget in `e2e/accounts.ts`).

## Decision

- **Only "taken" answers are counted, not every try** (unlike `signUp`, which counts every try
  past the typed rules). The browser tests join through invite links about 13 times from their one
  address, and real people joining together from one home network would meet a count of every
  try. Counting answers that say "taken" caps what the limit is about, finding out who has a
  username: at most 5 per visitor an hour. The trade-off: a join with a free username is not
  counted, so the hashing of successful joins is bounded by the hash gate (two at a time, eight
  waiting) and not by this limit. Each one also creates an account that is a friend of the link's
  owner, who sees it.
- **No limit per link.** A first version also allowed 10 "taken" answers per invite link a day.
  Invite tokens ride in every shared slot link, so anyone holding one could, with 10 posts from
  two addresses, make that person's link answer "busy" to every real friend for a day. That
  lockout is worse than the probing it prevents, so it was dropped. What remains has the same
  weakness on a smaller scale, accepted: 5 "taken" answers from a shared network (a home, an
  office) block invite joins from that network for an hour.
- **No limit when the address is unknown**, rather than one count shared by everyone: then 5
  "taken" answers to anybody would stop every invite join for an hour. (Sign-up fails closed
  there instead, because what it blocks is new accounts without an invite.) The log line says
  the limit is off until the proxy sends the address.
- **The limit answer is `busy()`**, the refusal the invite page already shows when the server is
  hashing too much. The sign-up page's "Too many new accounts right now" is never shown on the
  invite page. Reusing `busy()` means a limit answer looks exactly like a busy server and says
  nothing about the username.
- A username taken by somebody else while the password was being hashed (the unique index
  decides) is not counted: the visitor learns nothing they could not learn by joining.
