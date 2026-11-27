# 35 — Polish from the owner's first use

## Status

**Less text.** Gone from the screens:

- `/new`: the line under the title, the note's "Up to 80 characters…" hint and "(optional)". The
  note's placeholder is "playing gta". The limit still applies and is said only when it is passed.
- Settings: the lines under "Install Catchup" and "Notifications" (each card keeps its heading
  and its link), and everything about a reach note.
- Slot page and Friends: the printed link and "Anyone who opens this link can connect with you."
- A slot's note is in italics without quotation marks, on the feed card and on the slot page. The
  chat preview (`og:description`) still quotes it: plain text has no italics.

**The phone number is the only contact detail, and it is optional.**

- The first-post step on `/new` is gone: the `contact` action, `needsContact` in the load,
  `hasContact`, `CONTACT_FIELD_FOR`, `ContactField` and the `needs-contact` outcome of
  `postSlot`. Anyone signed in can post.
- Settings has name and phone number. Under the phone field: "Your friends can quickly call you
  on WhatsApp." The `profile` action ignores a posted `reachNote`.
- A claimer or an owner whose counterpart gave no number sees "Message «Name» the way you usually
  do" (the owner did not see it before). `ContactLinks` lost its `fallback` prop.
- The `reach_note` column stays, unused, with no migration. `updateProfile` still accepts a reach
  note (fixtures use it), but `contactOf` in `slots/views.ts` always returns `reachNote: null`:
  the `Contact` shape is unchanged and no stored note leaves the server.

**Tidier controls.** Every `select` draws its own arrow, set in from the right edge (`app.css`).
The Claim button on a feed card is as wide as its word, 44 px tall, with space above it.

**Colour.** Settings → Colour is a row of eight swatches (two rows of four on a phone): Teal (the
default, the colour the app had), Blue, Indigo, Purple, Pink, Orange, Gold, Slate.

- `src/lib/accent.ts` holds the presets: accent, soft accent and text-on-accent, for light and
  dark. `accent.spec.ts` computes WCAG contrast for every preset in both schemes (button text on
  the button, a link on a card and on the page, text and links on the soft panel: all at least
  4.5:1) and holds the default to the values in `app.css`.
- The choice is the `accent` cookie (a preset's id, one year, HttpOnly), set by the `?/colour`
  action on `/settings` (field `accent`; an unknown value is refused with 400 and changes
  nothing). The action answers a pick with a 303 back to `/settings`. Without scripts the
  browser follows it; with scripts the page reloads its data where it stands instead.
- The layout's load returns `accent`: the id of a preset, never the cookie's own text; a missing
  or unknown cookie is the default. `app.css` holds the default preset's six values
  (`--accent-light` … `--on-accent-dark`) on `:root` and works `--color-accent`,
  `--color-accent-soft` and `--color-on-accent` out from them. The layout puts the picked
  preset's six on its `.app` wrapper, over the defaults. It is in the server's HTML, so there is
  no flash, and signed-out pages are in the device's colour too. The manifest and `theme-color`
  do not follow.
- The spec also holds every accent, in both schemes, at least 22 (CIE76) from `--color-danger`.
- In forced-colours mode the selects get the browser's own arrow back, and the swatches keep
  their colours and an outline ring.
- The notification to an owner whose slot was claimed now ends "Tap to open it.".

**Week on a wide screen.** From 56rem on `/week` the "I'm free" button sits inside the bottom
bar, right of the tabs and in line with the grid's right edge, instead of floating over the
days. Phones and every other page are as before.

**Tests.** The contact step's tests are gone; the post screen's tests now run as someone with no
phone number. New: the colour setting (with scripts, without, dark, unknown cookie, signed out),
the Claim button's size, italic notes, and the Week button at 1280 px and 896 px at every scroll
step.

## Decision

**[2026-11-27] Minimal: less text on screen** (for `CLAUDE.md`'s house rules)
What: A screen has labels and buttons. A rule or a limit is shown only when it is broken. No
explanatory sentence unless it prevents a real mistake (the confirm warnings, the sign-in-link
warning, "Connect with … to see it" and the empty-state cards stay for that reason).
Why: The owner's first use of the live app: it read wordier than it needed to.

**[2026-11-27] Nobody is asked how to be reached; the phone number is optional**
What: Supersedes "ask a first-time poster how to reach them" and "Has the poster been asked how
to be reached is read from the profile" in `4-post-slot.md`. The reach note is no longer shown,
asked for or sent anywhere.
Why: The owner's call. Friends already have each other's numbers or a chat; the step stood
between a new person and their first post.
Accepted knowingly: the new phone line says "Your friends", although the number reaches only a
friend who is on the same call.

**[2026-11-27] Links are shared with the button, not printed**
What: The slot page and Friends no longer print the link. This reverses the review decision in
`7-share.md` that printed it as the fallback for a page without scripts.
Why: The owner asked for the links to go.
Accepted knowingly: before the page's scripts have loaded (or if they fail) Share does nothing
on those two screens. `ShareButton` still falls back to copying, and then to a read-only field,
where the share sheet is missing.

**[2026-11-27] The colour is a cookie applied by the layout, from a fixed table**
What: Eight presets, picked per device, no database change. The page gets a preset's id and the
colours come from the table in `accent.ts`.
Why: A cookie lets the server draw the first byte in the right colour. A fixed table keeps
anything a person sent out of the page's styles and lets a unit test prove every choice is
readable. No red preset, and a Pink that leans to magenta: either would read as the colour of a
warning.
Accepted knowingly: the colour is per device. On an iPhone it does not carry from Safari into
the app on the Home Screen, which starts with storage of its own: someone who picks a colour and
then installs picks it again.

**[2026-11-27] On a wide Week screen the "I'm free" button is in the bar**
What: See Status. Not anchored to the screen's right edge.
Why: At 1280 px the grid leaves 80 px each side and the button is about 146 px wide, so anything
floating over the scrolling grid covers a day. The bar is already in front of the page.
