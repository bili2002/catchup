# #63 Time picker and length chips on the post form

## Status

- `/new`'s custom row: the start is the phone's own time picker (`<input type="time" step="900">`,
  label "Start"), the length is one row of chips "30m", "1h", "1½h", "2h", "3h" (radios in a
  `radiogroup` labelled "For"; default 1h as before). Each radio's `aria-label` is the spoken
  length ("1 and a half hours"), so a screen reader does not read "30m" as metres. Day, presets and
  the audience control are unchanged. Day and Start now share a line; the chips have a line of their own.
- The form has `novalidate`: the server is the only judge of the start, so a time off the quarter
  or out of range still posts and gets the server's answer.
- `min` on the start field (the next quarter hour, today only) is set with scripts only; before
  them it could not follow the day field.
- The start shown: set on the screen (also before hydration, which the binding takes up), then a
  refused post's, then the address's (`/new?day=…&start=HH:MM`), else the next quarter hour,
  moving on with the clock until the person sets one. With scripts, leaving the field snaps it to
  the start that will be posted (18:10 shows 18:00). Not on each input: a keyboard enters "45" as
  18:04 first, and snapping then made 18:45 impossible to type.
- `#lib/presets.ts`: `quarterStart(value)` rounds "HH:MM" (or with seconds) down to the quarter
  hour; `postedStart(value, day, now, tz)` → `{ ok: true, start } | { ok: false, passed }`.
  `chosenStart` is gone (unused). `LENGTHS` is 30, 60, 90, 120, 180 minutes.

## Decision

- **Round down, then the offered list.** The posted time is rounded down to its quarter hour and
  must then be a start the old dropdown offered on that day (`offeredStart`). Phones' pickers
  ignore `step`, so a time still ahead today whose quarter has begun (17:44 at 17:40) takes the
  next start on offer (17:45) rather than being called passed. A start that has passed (before
  the current minute today, or a day before the first on offer) is refused with the slot rules' "That time has already passed"; anything else with "Pick a day, a
  start time and a length" (was "… from the lists", which no longer fit). Before, a started slot
  posted without scripts was accepted; now it is refused, as the dropdown with scripts never
  offered it.
- **Lengths:** 45 minutes is dropped; 3 hours is new (within the 6-hour limit).
- The native picker's look (wheel on iPhone, clock on Android, 12/24-hour by the phone's locale) is
  the browser's and was not seen on a phone yet.
