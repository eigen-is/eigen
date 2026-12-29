# Polish right after 0.6.0

What the audits of 28 December 2026 found and could wait until 0.6.0 was out: rebuilds of places we patched too often, small things to see, clean-ups without a visible effect, and slow or weak tests.

**One round is one subject**: a branch of its own, all reviews of the [orchestrate skill](../.claude/skills/orchestrate/SKILL.md), and the owner's yes before it lands, so `develop` can ship at any moment. A finished row goes in the commit that finishes it, and the file goes when it is empty.

**How sure a row is** stands in it. *Run* means it was reproduced against the real code, *read* means nobody ran it, so reproduce it first. A fix named here is a hint, not a spec. Line counts are estimates. Effort is XS / S / M / L.

## Rebuild where patches pile up

Each row says why the patches keep coming, so the next bug there is a reason to take the row and not to patch again.

| Where | Fixes since 0.5.2 | Why they keep coming | The cleaner design | Lines, risk |
|---|---|---|---|---|
| Tables in Docs that repair themselves | 5 | Two tabs each insert the missing cell, and in Yjs those are two cells | Widen the row's last cell, on which two tabs can agree | +25, medium |
| The open text in Sheets | about 20 | It is only in the page, and each of about 20 menu rows must remember to save it first (`saveEditThen`) | One door for menus, dialogs and tabs that saves it and then runs; keys and presses keep their own | 0 to +55, medium |
| Typing a formula in Sheets | 10 | The place of a picked cell is found by walking colored pieces of the page | Work on the text and one place in it | -200, high |
| What a repeat rule may cost | 11 | Each limit predicts the cost from the rule's text | Count steps in our rrule patch and stop at a limit | -10, medium |
| Preview versions | 5 | Someone must remember to raise a number | The build's commit is the version | -10, low |
| The open comment thread | 8 | Three fields describe one thread, each reset by hand | Two records, the thread on screen and the one asked for, with the next bug there. One record loses the text of a changed edit form when you choose Keep editing | 0, low |
| Deleted dates of a series | 5 | Each deleted date is stored as an event | A list on the series' own row, a *migration* | not worked out |

- **Tables**: One person adds a row, another a column, both type a letter at the same moment, six times, and a table of three columns has nine or ten (run). It is rare, stops when one pauses, and lost no text. Plain widening still grows a table with cells merged over rows, and Delete column on a widened cell takes a real column's text. The guard, not tried yet: widen only at the row's end, beside the row's own last cell. [DOCS-TODO.md](DOCS-TODO.md) has a row on the same bug with another fix: choose one design and keep one row.
- **The open text**: Two designs made apart from each other came to this door, and neither is less code: it is one rule less to remember, for about 40 call sites. The losses from a menu that we know of are fixed without it. Saving inside `Session.step` was chosen by neither, as keys, a press that picks a cell for a formula and the style of a few letters must not save. Decide first what Undo, Auto SUM and Insert function do: Undo would take back the save it just made, and the other two replace the open text on purpose.
- **A formula being typed**: It works today, and a rewrite can break it. Take it with the next real bug there.
- **Repeat rules**: Two readers disagree on whether it is settled. 278 random rules read in at most 40 ms; the worst save took 0.4 s, on a plain daily rule (run).
- **Preview versions**: Leave the collab state's number and the picture previews out, or a large server draws every thumbnail again after each update, and never fall back on a constant when the build has no commit.
- **SCIM and the Share dialog** also needed many fixes. SCIM now finds a person by their SSO id ([SSO.md](SSO.md#scim-finds-a-person-by-their-sub-and-else-by-address)), and neither has a better design yet for the rest. SCIM breaks on what another login system concludes from an answer, and on an address or admin change between two syncs. Share breaks on a save at the same time, a folder above, and an expired date. Test those cases first with any change there.

## Sign-in

- [ ] **A login system without a domain, then Connect instead of "Allow SSO"** (S, then M, about 200 to 250 lines more and then about 260 fewer): the rule that an address's domain says who is a member goes, and the DNS record and member domains with it. It is a feature, so it is planned in [ROADMAP.md](ROADMAP.md#security-pack). Start with the five questions for the owner in [the proposal](proposals/PROPOSAL_SIGN_IN.md#questions-for-the-owner).

## Small things to see

- [ ] **New films for the About pages** (S each): cropping a picture, following someone, a chart with columns and a line, and the list of rules in Sheets.
- [ ] **On a phone, only Drive, the file apps and Admin have a + in the bar** (M, the owner's choice): Mail, Calendar, Contacts and Chat don't.

## Clean-ups

- [ ] **Admin's waitlist has no arrow keys** (XS), as the only list beside a detail.
- [ ] **`elysia-rate-limit` does what our `WindowLimiter` does** (S, the owner's choice): one package less, but it guards sign-in.

Looks double and should stay two: the row and the column header; the upload and the index queue; undo in Docs, canvas and Sheets; `nextCell` in the formula engine and in the grid; the Box, Frame, Gap and Rect types; the CalDAV and CardDAV routers; the XML escape inside `packages/math`.

## Tests

**Pass though they should fail** (S together, mostly proven by breaking the code): `import/sheets/xlsx/import-law` with every insert refused; `collab/collab-restore-race` with every restore failing; `collab/collab-state-route`, which never makes the snapshot it promises; two in `import/doc/docx/limits` that can't tell which guard refused, delete them; "copies are charged" in the same file; the random law of `import/doc/docx/round-trip`, which never counts what it skips; `calendar/calendar-inbound-request`, "another organizer", which passes because the mail is old; `webdav/locks`, "LOCK refresh"; `drive/drive-is-inside-container`, which tests a function written in the test.

**Rules without a test**: a mail folder's rename and delete reach the disk (`mail/mail-durability`, 25 lines); an upload that timed out and then fails or never answers (`storage/upload-queue-failure-injection`, 50 lines); the owner check of "Shared by me" and "Shared with me" (`acl/foreign-routes`, 2 lines, no leak); pictures in the element budget of an Excel import (`import/sheets/xlsx/drawing`, 10 lines); two tests that only run as root, which no workflow does (`cli/configure`, `cli/restore`).

**Slow, or by the clock**

| Test | In CI | Why | Fix |
|---|---|---|---|
| `export/doc-export` | 86 s | starts Python about 46 times | one Python that stays up |
| `import/doc/docx/limits` | 84 s | two tests that prove nothing | delete them, -14 s |
| `drive/empty-trash` | 29 s | six tests with 1,001 loose files | one trashed folder of 1,000 |
| `contacts/contacts-bulk` | 20 s | repeats what two others prove | fold them |
| `drive/zip-download` | 30 s | waits for a timeout of 10 s | 1 s, then 4 s in all |
| `ical/recurrence-limits` | 15 s | walks each old series five times | walk once |
| `scripts/docx-audit`, `scripts/xlsx-audit` | | time a computation by the clock | a ratio |

**For the whole suite**

- [ ] **A walk over the routes that proves each one uses its access check** (S, about 40 lines): `team-mailbox-routes.test.ts` does it for mail. `auth/scim.test.ts` does it for SCIM. The same for Drive's content routes would have caught three findings. `shared-drive-gating.test.ts` calls every method as a stranger; a second pass as a reader proves the write checks.
- [ ] **Share `present()`** (S), which only the API's helpers have, then a ratchet on `if (!x) throw` in tests: about 900, slowly going down, with 159 new ones since 0.5.2.
- [ ] **A ratchet on casts and `!` in tests** (XS): about 350 and 115 by a rough count, hardly any new. Count with the patterns of `check-standards.ts`.
- [ ] **One line in the write-tests skill** (XS): a test for a refusal must be able to tell which guard refused, and a mock records who and which, not only what.
- [ ] **101 test helpers stand in more than one file** (M): such as `bookOf` in 9 and `appPasswordOf` in 5.

## A habit to keep

Literal copies are 0.18% of the code, so a tool finds little. What a reader found is two pieces of code that do one job, where one got a fix or a guard and the other did not. Once per minor release, read the areas that changed most with one question: **which sibling got a fix that this one did not?** Then list the places that got five fixes or more, and look for the cause.

These audits did not read: most of the Office import and export, charts and equations, the grid's painting, search ranking, WebDAV, the admin screens, `packages/math`, `apps/index`, and most of `caldav/`. Start there next time.
