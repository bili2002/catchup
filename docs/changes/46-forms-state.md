# 46 — Forms: typed text and open sections kept on Settings, Welcome and People

## Status

The leftovers of the "written again from an attribute" trap found in the review of #33 are fixed.
No screen has a new or changed word.

- **Settings, "About you":** the name and the phone number are held in state and bound
  (`bind:value={name.value}`), each a `ServerField` (`src/lib/server-field.svelte.ts`) seeded from
  `form?.typed` or the stored profile. Two things write them again, and neither writes over a
  field being edited:
  - **the answer to `?/profile`**, from the row it carries. The action now answers a save with
    `{ saved: true, profile: { displayName, phone } }` and a refusal with
    `{ typed, errors, profile }`, `profile` being the row as stored after the post (a number as it
    was saved, `''` for none). A field that still holds what was sent takes the refused value (it
    stays as typed) or the stored one; a field changed while the answer was on its way is left as
    typed. The page never reads `data` after awaiting the refresh for this (see the fact below).
  - **a change of the stored value in the page's data** (a refresh after any form here, a rename
    on another device): taken by a field only while it still holds the stored value it last took,
    from the data or from an answer. An `$effect.pre` tells each field the data's value; a field
    being typed in, or holding a refused value, keeps it.

  So text typed and not saved, and a refused number, stay when any other form on the page
  answers (a sign-in link, a colour, a username and password, a changed password, a sign-out with
  no signal), and text typed before the page's scripts start is kept when they do. After a
  double-tapped Save, or a colour tapped while Save is on its way, the fields show what is stored.

- **"About you" is posted with `enhanceInPlace`**, as the page's other forms are, and its Save is
  a `SubmitButton`: one post at a time (a second tap while Save is on its way sends nothing), and
  a Save with no signal keeps the page and what was typed and says "You're offline, so nothing
  was saved. Tap again in a moment." in the form's status line, the words the credentials form
  already used, instead of going to the error page.
- **A correction to `docs/changes/33-accounts-screens.md`.** Its sentence ""About you" reads
  `form` only through derived values, so the answer to one of the page's five forms does not
  redraw another's fields" said more than was true: the two fields were still attributes
  (`value={…}`), written again when the words on "Make a sign-in link" changed, when the scripts
  started, and when another form's answer took a refused number out of `form`. That is what
  this change fixes; the comment in the page's script that said the same is rewritten.
- **The reason under a refused field still follows `form`.** When another form on Settings
  answers, a refused number stays in its field but "Add your country code" and "Not everything
  was saved" go, as they did before (then together with the number). Keeping them would mean a
  state of its own for each of the page's five answers: part of splitting the Settings page, not
  of this.
- **A `<details>` opened before the scripts start stays open**, with what was typed inside:
  - the sign-in code's part on `/welcome` (`<details id="code-part">`) and "Change password" on
    Settings (`<details id="change-password">`): the bound state starts from the server-drawn
    element (`document.querySelector(…)?.open`), read while the component starts. The ids are
    what the page finds its own element by; nothing else uses them.
  - `ConfirmDetails`: nothing is bound to its `<details>` any more. Whether it is open is the
    element's own; "Cancel" and a successful post shut it through `close()`, which does nothing
    when the element has left the page (a removed friend's row is gone by the time its post is
    done). There is no state to seed, so no id per instance was needed.
- **`/welcome`: each form keeps its own reason.** `signInRefusal` and `codeRefusal` are state,
  set from the answer to that form's own post (`result`, not `form`) and seeded from `form` on a
  page drawn without scripts. With both forms on their way, or one refused after the other, each
  reason stays under its own form until that form is answered again.
- **People:** the reset links made in a visit are kept in page state by person id (`links`), set
  from the answer to that row's own post and seeded from `form` on a page drawn without scripts.
  A link for a second person leaves the first row's "Copy link"; a new link for the same person
  takes the place of their earlier one. Still copied and never printed, still gone on reload, and
  not in the load's data.
- **`enhanceInPlace` takes two more things:** an `update` option, handed to `enhance`'s
  `update` (`{ reset: false, refreshAll: true }` for "About you": keep what was typed after a
  save, and reload the data after a refusal too, as the other field may have been saved), and
  `ondone` is given what the post carried (`ondone(result, sent)`, `sent` a `FormData`). Callers
  that pass neither behave as before.
- **Not changed: an aborted post.** SvelteKit's `enhance` returns without calling the submit
  function's callback when the request is aborted (`AbortError`, `forms/client.js:232`), so
  `enhanceInPlace` would stay "on its way" and drop every later post of that form. Nothing in the
  app aborts a post today; a change that does must clear the flag itself.
- **`enhanceInPlace`:** the "post on its way" flag is set after `onsending(true)` and
  `onfailure('')` have run. If either throws, nothing is sent, the page is told
  `onsending(false)` and the error goes on to the caller: the form takes the next post, and a
  button that is `disabled` while sending is not left that way. Nothing else changes for its
  callers.
- **Test helpers:** `holdScripts(page)` in `e2e/hydration.ts` holds back the page's scripts
  until released (call it before `page.goto(…, { waitUntil: 'domcontentloaded' })`), for using a
  page as its HTML arrived. `holdPosts(page, action?)` in `e2e/accounts.ts` takes an action
  (`'?/code'`) to hold one form's posts only, so that a test lets two answers through in the
  order it chooses.
- **Budget of wrong sign-ins: unchanged, two per run.** The two-forms case on `/welcome` is part
  of the test that already typed that file's one wrong password. Every refused sign-in counts
  against the address, whatever was typed, so there is no free one to add.

**To correct in `CLAUDE.md`:**

- "Facts verified on these versions", refreshing: `refreshAll()` (and `update()` of `enhance`,
  which awaits it) can resolve without having applied any data. `_invalidate` in
  `@sveltejs/kit/src/runtime/client/client.js` (3.4.1, lines 573-610) batches the calls made in
  the same tick: the first runs the loads, the others return at once, before anything is
  applied. And a call overtaken by a newer one before its loads finish returns without applying
  them. So after `await refreshAll()`, `data` may still be what it was before.
- "Rules learnt", forms: on a page with several forms, seed what a form shows from its action's
  answer (have the action return the row it stored), never from `data` read after an await.

- "Rules learnt in wave 1", forms: a `bind:open` on a `<details>` writes its state over the
  element when the page's scripts start, shutting one the person had opened. Either bind
  nothing and tell the element (`ConfirmDetails`), or start the state from the server-drawn
  element. `bind:value` needs nothing: it takes over what was typed.
- The same rule: a page with more than one form reads each form's answer from the `result` its
  own post was given (`ondone` of `enhanceInPlace`), never from `form`, which holds whichever
  answer came last.
- Browser tests: Playwright's `click()` waits for a button with `aria-disabled="true"` (a
  `SubmitButton` whose post is on its way) to be enabled, so a second tap in a test times out;
  a double tap is `dblclick()`.
- Browser tests: after a tap whose answer shows the same words as before, wait for the focus the
  answer moves (`toBeFocused`), not for the words.

## Decision

**[2026-11-28] `ConfirmDetails` binds nothing to its `<details>`**
What: The component no longer holds whether it is open. The element does; the two places that
close it set `details.open = false` when the element is still in the page.
Why: The issue asked for the bound state to be seeded from the server-drawn element. A shared
component has no id to find its own element by while it starts, and it never needed the state:
it only ever closes. With nothing bound, nothing is written over the element when the scripts
start, which is the whole fix.

**[2026-11-28] A field changed while "Save" is on its way is left as typed**
What: After `?/profile` answers, the name or the number is written from the answer only if the
field still holds what was sent.
Why: The answer would otherwise be one more thing that writes over typed text, on a slow
connection by seconds. A field that still holds what was sent shows the row the answer carries
(a number as it was saved).

**[2026-11-28] "About you" seeds from the action's answer, and untouched fields follow the data**
What: `?/profile` returns the stored row on success and on a refusal; the page takes the saved
values from there. A field also takes a changed stored value from the page's data, but only while
it still holds the stored value it last took (`ServerField`).
Why: the first version re-seeded from `data.profile` after awaiting `update({ refreshAll: true })`.
In SvelteKit 3.4.1 that refresh can return without applying data when another refresh is batched
with it or replaces it, so after a double-tapped Save, or a colour tapped while Save was on its
way, the fields showed the old name and number while the new ones were stored, and the next Save
wrote the old ones back. Only seeding from the answer would leave an untouched field stuck on a
name changed on another device (on `develop` an untouched field followed `data`): a later Save of
the number alone would then post the old name over the new one. Following the data while
untouched keeps that, and never writes over typing.
