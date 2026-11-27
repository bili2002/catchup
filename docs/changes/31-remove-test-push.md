# 31 — The "Send a test notification" button is gone

## Status

`/settings/notifications` no longer has "Send a test notification" or its report line. Everything
else on the screen is as it was: "Turn on notifications", the two switches, the "last delivered"
line, "Turn off on this device", and every "can't" state (not set up, install first, old iOS,
plain http, no push, blocked).

Removed with it, because nothing else used them:

- `POST /api/push/test` and its limit of 5 a minute. The API is now `/api/push/subscribe`,
  `/preferences` and `/unsubscribe`.
- In the browser: `runTest`, `testReport` and their types in `src/lib/push/client.ts`, and
  `onAck` on `PushBrowser`.
- The service worker's message to open pages after a push (`PushAck`, `pushShown`, `pushRefused`,
  `isPushAck` in `src/lib/push/payload.ts`). The worker still shows a notification for every
  push, whatever its tag or payload; a "test" push still in flight is shown like any other.
- `testMessage` and `TEST_TAG`.

This replaces what `9-push.md` says about the test button, the `/test` endpoint and the service
worker telling the open page. Its phone checklist is updated in place.

**To check delivery on a real phone now:** turn notifications on, then post a slot from another
account that is a friend and watch this phone. Back on the notifications screen, "Last delivered
to this device" shows the time the push service accepted it (the screen looks again each time it
is shown). Mind the cap: only a poster's first 2 posts in 6 hours ring their friends. Claiming a
slot is not capped, so a friend claiming yours is the check that always rings.

What a push service answered is no longer on the screen. A refused or unreachable send is in the
server's log: `[push] posted: subscription <id> at <host> failed: <status> <reason>` (or
`claimed`, `released`, `cancelled`).

## Decision

- **Removed at the owner's request**, with no other diagnostic screen in its place.
- **The list of known push services stays** (`PUSH_SERVICE_HOSTS`). The server still makes an
  HTTPS request to whatever address a subscription names; it only no longer tells the browser
  what came back.
- **`Delivery` stays** as what `deliver` returns: the fan-out and the log use it. It no longer
  reaches a browser.
- **A push the device refuses to show** (permission taken back) still ends the service worker's
  work quietly, as before; there is nobody left to tell.
