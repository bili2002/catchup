# 46 — Forms: typed text and open sections kept on Settings, Welcome and People

## Status

The leftovers of the "written again from an attribute" trap found in the review of #33 are fixed.
No screen has a new or changed word.

- **Settings, "About you":** the name and the phone number are held in state and bound
  (`bind:value`), seeded once from `form?.typed` or the stored profile. Only the answer to
  `?/profile` writes them again (`saveProfile` in `src/routes/settings/+page.svelte`): a refused
  field shows what was sent, the others what is stored now (a number as it was saved). A field
  changed while that answer was on its way is left as typed. So text typed and not saved, and a
  refused number, stay when any other form on the page answers (a sign-in link, a colour, a
  username and password, a changed password, a sign-out with no signal), and text typed before
  the page's scripts start is kept when they do.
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

- "Rules learnt in wave 1", forms: a `bind:open` on a `<details>` writes its state over the
  element when the page's scripts start, shutting one the person had opened. Either bind
  nothing and tell the element (`ConfirmDetails`), or start the state from the server-drawn
  element. `bind:value` needs nothing: it takes over what was typed.
- The same rule: a page with more than one form reads each form's answer from the `result` its
  own post was given (`ondone` of `enhanceInPlace`), never from `form`, which holds whichever
  answer came last.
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
connection by seconds. The field that was sent as it stands still shows what was saved.
