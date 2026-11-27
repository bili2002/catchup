# 9 — Opt-in push notifications

## Status

A device can turn notifications on, and slot changes are pushed to the people who may see them.

- **`/settings/notifications`** (linked from a new card on `/settings`). What it shows, in this
  order of precedence: "not set up on this server" when the VAPID variables are unset; why this
  device cannot have notifications (an iPhone or iPad in a browser tab → install first, with a link
  to `/settings/install`; iOS older than 16.4; plain http; a browser without push); how to allow
  them again after a refusal (per platform, no button); a "Turn on notifications" button; or, when
  on: the switches "A friend is free" and "Activity on my slots and claims", a "last delivered"
  line, "Send a test notification" and "Turn off on this device". The browser's permission question
  is put only by the tap on the button, never on a page load.
- **The test button reports what the push service answered**: its host and HTTP status in every
  outcome ("The push service (fcm.googleapis.com) accepted it: 201"), its own reason for a
  refusal, the network error if it was never reached, and then whether the notification arrived
  and was shown on the device (the service worker tells the open page), or that nothing arrived
  within 15 seconds. This is the tool for checking a deploy: nobody building this could see a real
  notification.
- **"Last delivered"** is `last_success_at`: the last time a push service _accepted_ a message for
  that device, in the viewer's zone. A device nothing reaches any more shows an old time, or
  "Nothing delivered to this device yet."
- **API** `POST /api/push/subscribe`, `/preferences`, `/unsubscribe`, `/test` (JSON). Each checks
  for itself that the caller is signed in, that the `Origin` header is this site's, that the
  content type is exactly `application/json`, and that the body is at most 4 KB. A subscription is
  tied to the caller's person and session; another person's is never changed, deleted or sent to.
  A session has one subscription. Endpoints are never sent back to a browser or written to a log.
  The messages about a wrong VAPID variable name the variable and never print a value.
- **Sending** is `src/lib/server/push/`; `src/lib/server/notify.ts` holds the four hooks (each
  returns at once and does its work after the caller has gone on; nothing they do can fail the
  action) and `pushSetup()`, the one place that reads the VAPID variables.
- **Who is told** (decided when the message is sent, never to the person who did it):
  - posted → each friend of the owner who can see the slot as open, on devices with "A friend is
    free" on: "«Name» is free 18:00–19:00", body the slot's note or "Tap to claim it.";
  - claimed → the owner: "«Name» will call you 18:00–19:00";
  - released → the owner: "«Name» can't make it" / "Your slot 18:00–19:00 is open again.";
  - cancelled → the friend who had claimed it: "«Name» had to cancel 18:00–19:00";
  - the last three on devices with "Activity" on. Times are in the recipient's stored zone, with
    the day when it is not today ("tomorrow 18:00–19:00", "Friday 18:00–19:00"). A recipient whose
    zone was never stored gets UTC times that say so ("18:00–19:00 UTC").
- **The service worker** (`src/service-worker/index.ts`) shows one notification per push (one per
  slot on a device: a later one replaces the earlier and still buzzes) and, on a tap, focuses or
  opens the slot's page. No `fetch` handler, no cache. It is type-checked by `npm run check`
  (`tsc -p src/service-worker`), with its own `tsconfig.json`.
- **A nudge on the slot's page**, for its owner and for the friend who claimed it: one quiet line
  under the slot, "Want to hear about this straight away? Turn on notifications", linking to
  `/settings/notifications`. It appears once the page's scripts have looked, and only where this
  device could have notifications and has none and they were not refused (an iPhone in a browser
  tab counts: the screen it leads to says to install first). It never asks for permission itself.
  Someone who chose "Turn off on this device" is not offered it again there: the choice is kept
  on the device, per person, until they turn notifications on again; the notifications screen
  itself takes no notice of it.
  The page's data has `pushReady` only for those two viewers, on a server with keys; everybody
  else's data is unchanged.
- **Every time the app opens** (`src/hooks.client.ts`), a browser with notifications on sends its
  subscription to the server again.
- `npm run vapid` prints a fresh key pair. The three `VAPID_*` variables stay optional.
- Browser tests run against a server that has keys: `playwright.config.ts` makes a pair per run.
  The rules that keep any test from reaching a push service, and the helpers that play the
  browser's part (`fakePush`, `person`), are in `e2e/push.ts`.

**What to check on a real phone after a deploy** (none of it could be checked while building):

1. Android: Settings → Notifications → Turn on → allow. A refusal that names a host "not on
   Catchup's list" means that browser's push service must be added to `PUSH_SERVICE_HOSTS`. Then
   post a slot from another account that is a friend: expect the "«Name» is free" notification
   on this phone and, back on the notifications screen, "Last delivered to this device" with
   that time. (The test button is gone: see `31-remove-test-push.md`.)
2. Tap the notification with the app closed and with it open: it should land on the page it names.
3. Have a friend claim and then give back a slot: the second notification should replace the first
   and still make a sound.
4. iPhone, from the Home Screen: the same check. In Safari, not installed: the screen should say
   to install first and show no button.
5. Post a slot, let one friend claim it, and look at another friend's phone: their "«Name» is
   free" notification is still there, and tapping it opens "Taken". That is how web push works
   (see below); decide whether it reads as acceptable.

Not verified without devices: whether Apple's, Google's and Mozilla's services accept our signed
requests; on an iPhone, that the question appears from the tap, that a lost subscription can be
remade without a tap, what a tap on a notification does when the app is closed, and whether a
replaced notification alerts again.

## Decision

- **Recipients come from the slot rules, one person at a time.** For each candidate the slot is
  read with `getSlotForViewer` as that person, and the text is written from what came back. So a
  notification cannot reach someone who may not see the slot, and cannot say more than the slot's
  page would. `slots/index.ts` still has no "slot regardless of viewer" export: the push module
  reads `slots` only to learn whom to ask about.
- **A cap on "A friend is free": at most 2 posts per poster push their friends in 6 hours**
  (`POSTED_PUSH_LIMIT`, `POSTED_PUSH_WINDOW_MS` in `push/slot-events.ts`). Nothing limits how often
  somebody posts, and too many buzzes is how people come to switch notifications off for good. A
  post over the cap is in the feed like any other; it rings nobody, and the poster is not told. A
  slot cancelled and posted again is a new slot and counts. A post that would ring nobody (no
  friend has the switch on) is not counted. **Known limits:** the count is `allow()` from
  `rate-limit.ts`, so the window is fixed (it starts at the poster's first counted post; it does
  not roll), and it lives in memory (a restart forgets it, which errs toward sending). Activity
  notifications are not capped. The owner is to decide after trying it whether the numbers stay.
- **Endpoints are restricted to known push services** (`PUSH_SERVICE_HOSTS` in
  `push/subscriptions.ts`: Google's, Mozilla's, Apple's, Microsoft's). The server makes an HTTPS
  request to whatever address a subscription names, and the test button reports the answer:
  without the list, a signed-in person could aim requests at anything on the home network and read
  what came back. A browser whose push service is not listed is refused with the host named, on
  the screen and in the log; adding it is one line.
- **A re-send never signs anybody up.** The app sends its subscription by itself on every open,
  marked as a re-send with the id of the person the browser remembers turning notifications on
  (kept in `localStorage`, with the switches). The server refreshes the caller's own row, or
  restores it for that same person; for anyone else it answers "not subscribed", and the browser
  then drops the subscription. The same happens when the server says the subscription is another
  person's, or that nobody is signed in. So a browser one person left subscribed does not ring for
  the next, and signing out turns notifications off on that device until they are turned on again.
- **"Turn off" unsubscribes in the browser first**, then tells the server: it works with no
  connection, and the app cannot turn itself back on at the next open.
- **CSRF.** SvelteKit 3.4.1 checks the origin of posts with a form content type or none, and lets
  `application/json` through (a browser must ask the server before sending that across sites,
  and this server never agrees). The endpoints refuse every other content type and compare
  `Origin` with the site's own themselves; the session cookie is SameSite=Lax besides.
- **One spelling per endpoint.** An endpoint is stored and looked up as a URL parser writes it
  back, so upper case, a `:443` or stray white space cannot make a second row for the same
  subscription or get round "this one is another person's". A subscription's public key must be
  a point on the P-256 curve, or every send to it would fail.
- **What the push service is told about a slot** is a `Topic`, so that only the latest news about
  a slot waits for a phone that is off. It is a hash of the slot's id, not the id: the header
  travels in clear to Google, Apple or Mozilla, and the id is also the slot's address.
- **One thing at a time in the browser.** A refresh, a turn-on, a turn-off and a switch all read
  and write the browser's subscription, the marker and the server's row. They run in turn
  (`inTurn` in `src/lib/push/client.ts`), on the one browser object `thisBrowser()` returns, so a
  slow answer to an old question cannot undo what the person did since.
- **On the notifications screen nothing is `disabled`** while a tap is being dealt with
  (`aria-disabled`, and further taps are ignored), and focus moves to what replaced the tapped
  control: disabling the control just used drops keyboard and screen-reader focus.
- **Known limits of sending:**
  - _A restart drops what was in flight._ Sends are started after the response and tracked
    nowhere: a deploy or a crash in the middle of a fan-out loses the messages that had not left,
    with no `failure_count` and no retry. The slot is in the feed all the same.
  - _An "is free" notification is never withdrawn._ Once a slot is claimed, cancelled or over, the
    notification stays in the other friends' trays until they tap or clear it; the tap opens the
    slot's page, which says "Taken" or "That one's gone". Web push cannot remove a notification
    without sending another message to show one. Given "an unclaimed slot must never look like
    rejection", this is on the phone checklist above.
  - _The timeout is per silence, not per send_ (10 seconds without a byte), and a fan-out opens one
    connection per device with no limit. Bounded in practice by the cap and by activity
    notifications having one recipient.
- **Left out, on purpose:**
  - _Declarative Web Push_ (a payload with `"web_push": 8030`, shown by iOS 18.4+ without the
    service worker). Other browsers would simply hand such a payload to the service worker, so it
    degrades safely elsewhere; but WebKit's explainer says a declarative payload that fails its
    validation is dropped, not passed to the worker, and the documentation does not say whether
    its required `navigate` address may be relative (the notify hooks have no origin to build an
    absolute one). With no iPhone to test on, a slip would lose notifications silently on the one
    platform nobody here can see. Worth revisiting with a device.
  - _A `pushsubscriptionchange` handler_: the re-send on every app open covers what it would do.
  - _Changing the VAPID keys_: existing subscriptions then fail with 401 or 403 (the test button
    says so and suggests the cure); everyone has to turn notifications off and on again.
  - _Acting on `failure_count`_: it is counted (and reset by a success), and nothing prunes on it.
    Only a 404 or 410 from the push service deletes a subscription.
  - _A line on the feed_ and any prompt outside the settings screen and the slot page's one line.
