# #53 Add friends by username, as a request the other accepts

## Status

- Table `friend_requests` (migration `0004_friend_requests`): `from_id`, `to_id` (both cascade on
  user delete), `created_at`, `declined_at`, `cancelled_at`; primary key `(from_id, to_id)`, index
  on `to_id`, CHECK `from_id <> to_id`. Read and written by `friends/requests.ts`, and by
  `friends/index.ts`: `addFriendship` clears every request between the two, either way, however
  they connect (a request, an invite link, a shared slot, sign-up through a link), in its own
  `immediate` transaction (a savepoint inside a caller's, which must be `immediate`);
  `removeFriendship` clears them too, only when the two were friends.
- `friends/requests.ts`: `sendRequest(db, fromId, typed, now)` →
  `{ kind: 'sent', toId, notify } | { kind: 'friends', withId }` or a refusal (`no_one`, `self`,
  `already_friends`, `too_many_lookups`, `too_many_pending`); `listRequests(db, userId)` →
  `{ incoming: { fromId, displayName, username }[], outgoing: { username }[] }`;
  `acceptRequest(db, userId, fromId, now)` (through `addFriendship`, the function an invite link
  uses); `declineRequest(db, userId, fromId, now)`; `cancelRequest(db, userId, username, now)`;
  `isRequestShown(db, fromId, toId)`.
- Friends page (`/friends`): "Requests" with Accept / Decline when somebody asks; a "Username"
  field with Add, its line under it, and the person's own requests as "Requested" with Cancel.
  Actions `?/add` (field `username`; answers `{ add: { outcome, message } }` or a refusal
  `{ add: { code, message, typed } }`), `?/accept` and `?/decline` (field `userId`), `?/cancel`
  (field `username`): those three redirect to `/friends`, an Accept that connected to
  `/friends?connected=1`, the only one that says "You're now friends".
- Limits: 10 Adds per person per hour (`friend-lookup:<userId>`, in memory, an empty field not
  counted); 20 waiting requests per sender, declined ones included (counted in the table); a
  recipient is shown the oldest 50 not declined (later ones are stored, unrung, and show once
  room is made).
- Notifications (switch "Activity"): "«Name» wants to connect" to the recipient, tag
  `request-<sender id>`, at most one per sender and recipient per 24 h
  (`push-request:<from>:<to>`), only while the request waits among those shown; "«Name» accepted"
  to the one who asked, tag `request-<accepter id>`, only while the two are friends. Empty body,
  `/friends`, TTL 24 h, topic `requestTopicFor(<the other person's id>)`. Hooks
  `notifyFriendRequest(fromId, toId)` and `notifyRequestAccepted(accepterId, requesterId)`.
- `push/slot-events.ts` exports `targetsFor` and `sendTo` (what `sendAll` did, with the TTL and
  topic given); every slot and chat payload is unchanged (checked by capturing all of them from
  the push specs before and after).

## Decision

- A decline is a `declined_at`, not a deleted row: deleting it would take "Requested" off the
  sender's page, which tells them. The sender keeps seeing "Requested" and can Cancel; asking
  again rings nobody; the one who declined adding them later makes the two friends at once.
- Taking back a request that was declined keeps its row, `cancelled_at` set: gone from both
  lists and from the sender's 20, while asking again restores it as it was (still declined, ringing
  nobody). Deleting it would let Decline, Cancel, Add put it back on the decliner's list and ring
  them. A decliner who later asks the sender makes a new request instead of connecting at once:
  the sender took theirs back.
- A request past the recipient's 50 is stored rather than dropped, so the sender's page looks
  the same whatever the recipient's list holds. Rows stay bounded: 20 per sender.
- The sender's page names the request by the username they typed, never by the other person's
  name or id; Cancel posts that username. The recipient's Accept posts the sender's id, as Remove
  does for a friend.
- The add field is a plain input with `autocomplete="off"`, not `UsernameField`: that one has
  `autocomplete="username"`, and a phone would offer the person's own.
- Follow-up: the Settings switch is labelled "Activity on my slots and claims", which does not
  mention requests; left as it is for now.
