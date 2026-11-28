# 52 — A limit on "taken" answers through invite links

## Status

Invite tokens are in every shared slot link, and the invite join used to answer "That one is
taken" to anyone holding one, as often as they liked. Now:

- **`joinByInvite(db, inviter, input, clientAddress, now)`**: `inviter` is
  `Pick<User, 'id' | 'inviteToken'> | null` (was `inviterId`; null is still the setup link), and
  the visitor's address is new. The one caller is `/join/[token]`'s `join` action, which passes
  `found.inviter` and `clientAddress(event)`.
- **Order** (the same as `signUp`, through shared private helpers in `friends/invites.ts`): the
  setup link once somebody exists (`invite_invalid`); the name, username and password rules,
  from the typed text alone and never counted; the limits; whether the username is taken; the
  hash; the transaction. Visible change: a post with a taken username AND a broken password rule
  now gets the password reason (as `/join` does); before, it got "taken".
- **Limits** (in memory, like the others), on "taken" answers only:
  `invite-taken:<addressBlock(address)>` 5 an hour (`INVITE_TAKEN_ADDRESS_LIMIT`), and, for a
  person's link, `invite-taken-link:<token>` 10 in 24 hours (`INVITE_TAKEN_LINK_LIMIT`). The setup
  link has no link count, only the address one. Once either is used up, every post through that
  link or from that visitor that passed the typed rules gets `busy()` ("Catchup is busy right now.
  Try again in a moment.", 503, about no field) before the username is looked up or anything is
  hashed, whether its username is taken or free. Looking, looking up and counting happen with
  nothing awaited between them, so posts arriving together are counted one by one.
- **A new invite link starts a fresh count**: if somebody uses up a link's day, the owner of the
  link makes a new one in Friends and their friends can join at once.
- **Browser tests** spend 1 "taken" answer per run (budget in `e2e/accounts.ts`).

## Decision

- **Only "taken" answers are counted, not every try** (unlike `signUp`, which counts every try
  past the typed rules). The browser tests join through invite links about 13 times from their one
  address, and real people joining together from one home network would meet a count of every
  try. Counting answers that say "taken" caps what the limit is about, finding out who has a
  username: at most 5 per visitor an hour and 10 per link a day. The trade-off: a join with a free
  username is not counted, so the hashing of successful joins is bounded by the hash gate (two at
  a time, eight waiting) and not by this limit. Each one also creates an account that is a
  friend of the link's owner, who sees it.
- **The limit answer is `busy()`**, the refusal the invite page already shows when the server is
  hashing too much. The sign-up page's "Too many new accounts right now" is never shown on the
  invite page. Reusing `busy()` means a limit answer looks exactly like a busy server and says
  nothing about the username.
- **Keyed on the link's token, not the inviter**, so a new link frees a link somebody used up.
  The key lives only in this process's memory and is never logged.
- A username taken by somebody else while the password was being hashed (the unique index
  decides) is not counted: the visitor learns nothing they could not learn by joining.
