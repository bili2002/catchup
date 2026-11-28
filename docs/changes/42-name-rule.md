# #42 Display names on one line, with something visible

## Status

- `checkName` (`src/lib/server/users/index.ts`) stores a name as `lockScreenText` gives it, then
  refuses one with nothing visible ("Type a name") or over 40 characters. Typed text over 256
  UTF-16 units is refused before any cleaning, with the same "40 characters" message.
- Cleaned silently: runs of whitespace (line breaks, U+2028/2029, NEL, U+001C–U+001F, tabs, NBSP
  and the characters drawn as blank, U+1D159 included) become one space; half a surrogate pair,
  control characters, direction controls, zero-width spaces and the other invisible characters
  are dropped; so is every enclosing mark except the keycap after a digit, `#` or `*`; a letter
  keeps at most four non-spacing marks (spacing marks, as in Burmese, are not counted). Kept: the
  zero-width joiner and non-joiner, tag characters (flags), variation selectors (❤️), and the
  Mongolian variation selectors and vowel separator. The review's 134 ordinary names
  (`users/ordinary-names.ts`) are all stored byte for byte.
- The same cleaning applies to chat message bodies in their notification: they now also lose
  enclosing marks other than the keycap, the combining grapheme joiner and marks past the fourth.
- `lockScreenText` and `hasVisible` live in `src/lib/text.ts` (moved from `push/messages.ts` and
  `chat/index.ts`). A stored name gives itself back unchanged from `lockScreenText`.
- Every notification that carries a name passes it through `pushName` (`push/messages.ts`): one
  line, or "Someone" in a sentence when nothing visible is left. The chat's title drops such a
  name and is the time alone.
- No migration: the live database had no stored name the rule would change (counted 2026-11-28).
  A name is cleaned the next time its owner saves it.

## Decision

- Clean rather than refuse what is invisible or exotic: the person sees the stored name straight
  away, and a refusal would need a new message about characters nobody types on purpose.
- Pages do not clean names when they read them. Sentences built in code (`stateLine` in
  `SlotCard.svelte`, `headingFor` in `slot-page.ts`, aria-labels) rely on names having been cleaned
  at write time: a name with a direction override that reached them would reverse the words
  around it, the time included. The link preview's title (`slots/share.ts`, the owner's name)
  relies on it too. A future read path that shows a name that did not come through
  `checkName` (an import, a name from another service) must clean or isolate it itself.
- No `<bdi>` was added: on the feed card, the week block, the slot page's people, Friends and the
  admin People page, each name is a flex item or a paragraph of its own, so an ordinary
  right-to-left name cannot move a neighbouring time (a browser test holds this on the feed). One
  built heading can still show an ordinary right-to-left name's time before it: the `taken` view's
  `«name» · 18:00–19:00 tomorrow` in `headingFor`.
