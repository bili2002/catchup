# #53 Add friends by username, as a request the other accepts

## Status

- Table `friend_requests` (migration `0004_friend_requests`): `from_id`, `to_id` (both cascade on
  user delete), `created_at`, `declined_at`; primary key `(from_id, to_id)`, index on `to_id`,
  CHECK `from_id <> to_id`. Read and written only by `friends/requests.ts`, and by
  `removeFriendship`, which clears any request between the two, either way.
- `friends/requests.ts`: `sendRequest(db, fromId, typed, now)` →
  `{ kind: 'sent', toId, notify } | { kind: 'friends', withId }` or a refusal (`no_one`, `self`,
  `already_friends`, `too_many_lookups`, `too_many_pending`); `listRequests(db, userId)` →
  `{ incoming: { fromId, displayName, username }[], outgoing: { username }[] }`;
  `acceptRequest(db, userId, fromId, now)` (through `addFriendship`, the function an invite link
  uses); `declineRequest(db, userId, fromId, now)`; `cancelRequest(db, userId, username)`;
  `isRequestShown(db, fromId, toId)`.
- Friends page (`/friends`): "Requests" with Accept / Decline when somebody asks; a "Username"
  field with Add, its line under it, and the person's own requests as "Requested" with Cancel.
  Actions `?/add` (field `username`; answers `{ add: { outcome, message } }` or a refusal
  `{ add: { code, message, typed } }`), `?/accept` and `?/decline` (field `userId`), `?/cancel`
  (field `username`): those three redirect to `/friends`.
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
- `push/slot-events.ts` exports `targetsFor`, `sendTo` (what `sendAll` did, with the TTL and topic
  given) and the types `Kind` and `Target`; every slot and chat payload is unchanged (checked by
  capturing all of them from the push specs before and after).

## Decision

- A decline is a `declined_at`, not a deleted row: deleting it would take "Requested" off the
  sender's page, which tells them. The sender keeps seeing "Requested" and can Cancel; asking
  again rings nobody; the one who declined adding them later makes the two friends at once.
- A request past the recipient's 50 is stored rather than dropped, so the sender's page looks
  the same whatever the recipient's list holds. Rows stay bounded: 20 per sender.
- The sender's page names the request by the username they typed, never by the other person's
  name or id; Cancel posts that username. The recipient's Accept posts the sender's id, as Remove
  does for a friend.
- The add field is a plain input with `autocomplete="off"`, not `UsernameField`: that one has
  `autocomplete="username"`, and a phone would offer the person's own.
- Follow-up: the Settings switch is labelled "Activity on my slots and claims", which does not
  mention requests; left as it is for now.
