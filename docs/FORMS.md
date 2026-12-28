# Forms

> **TLDR:** A form is any place where a user types or picks something Eigen then stores, and every form that holds a typed draft sits on one of three shells: a dialog, a card or a page. The shell owns the rules every form shares (its keys, what happens on a close with changes, the first focus, where an error shows, the pending button), so a form gets them by using its shell and a fix to a shell reaches every form of its kind. The shells live in `packages/ui/src/components/`, on one base, `FormShell`.

A form is New event, Rename, a card's edit, Personal info, Admin's Server settings or a cell's number format. The truth is always the stored thing, on the server or in the document; a form only holds a draft of it until it commits. A typed draft waits for a button, so a half-typed name never reaches anyone. A single pick writes at once, because a Save button for one click is noise.

The rules follow Google Workspace where Google has a counterpart ([CODE-STANDARDS.md § Dates and labels](CODE-STANDARDS.md#dates-and-labels)). How a dialog looks (its two widths, its one footer, the confirm dialog, focus return) is [LAYOUT.md § A dialog is wide unless it is small and has nothing to type in](LAYOUT.md#a-dialog-is-wide-unless-it-is-small-and-has-nothing-to-type-in) and the sections after it; who raises a toast is [NOTIFICATIONS.md](NOTIFICATIONS.md). FORMS.md owns how a form behaves.

Four words recur. A form is **changed** when its fields differ from what it opened with; the shells ask before a close drops a changed form. A **refused** submit is one the form's own check stopped, such as an empty title, so the form stays and points at the field. **Pending** is the state of a submit that runs, during which the form waits. A **probe** is one rule that `expectFormContract`, the shared test, checks on a rendered form.

What surprises people: in a dialog Esc asks before it drops a change, but Cancel doesn't, outside Drive's text editor ([§ Discard](#a-changed-form-asks-discard-changes-before-it-closes)); Save is never disabled to say a field is wrong ([§ Errors](#a-problem-shows-as-red-text-under-its-field)); Esc in a card's edit goes back to the card, not out of it; and Back with a changed dialog open over a clean page leaves without asking ([§ Leave guard](#a-page-form-with-unsaved-edits-asks-before-you-leave)).

## Every form is one of eight kinds, and four have a shell

| Kind | Shell | Examples | What the shell owns |
|---|---|---|---|
| Dialog form | `FormDialog` + `FormDialogForm`, which `DriveLocationPicker` is built on | New event, Rename, Create user, every Docs and Sheets format dialog, Move, Copy, Import | Footer, Enter and Cmd+Enter, "Discard changes?", focus, the error focus, pending |
| Card | `CardForm` in `CardFormDialog`, or in `CardDialogFrame` for an existing card | Add card, a card's edit, Add comment in the editors | The same, plus edit in place: Esc and Cancel go back to the card's view |
| Page form | `PageForm` with `submitLabel` and an optional `onCancel` | Team settings, Personal info, Create contact, Mail's signature and away reply | The same as a dialog, plus the leave guard; Save is always there, and Cancel where the page passes one |
| Draft page | `PageForm` with `onReset` | Admin's Server settings, Onboarding, Guest access | A Reset and Save footer that is always there, as on every page, plus the leave guard; a Save with nothing changed does nothing |
| Autosave control | none: the control calls its hook | Space preferences, calendar visibility, Theme, Assign label | Nothing to own: the control writes on each pick, and its new state is the feedback |
| Side panel | the rows in `properties-panel/` | The image, text box, chart and canvas panels | Writes straight into the document; undo is the way back. A field that writes as you type, such as a shape's width, shows the stored value after Enter, Esc or leaving, and Esc keeps what was typed, as Google's does. One that waits for Enter, such as a picture's width in Docs, drops it on Esc |
| Inline field | none: each field | Sheet tab rename, formula bar, font size box | Enter or blur commits, Esc puts the old value back |
| Composer | `ChatMessageInput`, `EmailDraft` | Chat and card threads, Mail | Their own send keys and drafts ([§ Composers](#a-composer-sends-and-keeps-its-own-draft)) |

`FormDialog`, `CardForm` and `PageForm` are drawn on `FormShell` (`packages/ui/src/components/form-shell.tsx`), the `<form>` that carries the keys and the error focus once, so a dialog, a card and a page can't drift apart on them. Three dialogs draw `FormShell` themselves: `DriveFilePicker`, whose body is a file browser rather than a list of fields, New chat, whose two steps are a form each, and Sheets' range picker, which floats over the grid. So does the rule editor in Sheets' rules panel (`RuleForm`), a side panel that holds a draft until Done, because a half-typed rule could refuse a peer's typing ([SHEETS.md](SHEETS.md#a-rule-is-edited-as-a-draft-and-what-nobody-touched-is-stored-as-it-was)). A form that is none of the kinds, such as the sign-in page, first-run setup or the row that generates an app password, uses `FormShell` directly. A section with its own Save inside a larger page, such as Space's Mail signature, is a `PageForm` of its own, whose Save ends the section, and the sections that save themselves come first. It passes `autoFocus={false}`, so the page opens at its top. `FormShell` is no barrel export: apps reach it by its sub-path, mostly for `useFormSubmitted`. A form that needs something no shell offers gets it in its shell, not beside it.

## A typed field waits for Save, a single control saves at once

Text a user types waits for the form's button. A switch, a select, a colour or a panel control that stands alone writes on each pick. One section never mixes the two, with one exception, Space's away reply: a switch inside a form with a Save button is part of the draft and waits too, and a control that writes at once sits outside any form with a button. One look tells the user whether a section saves itself. The role in Admin's user detail waits for the Save of the form Edit opens, since a role grants or takes away admin rights and a slip in the select must not do that; Reactivate, Remove 2FA and Allow SSO in that form are actions, each asking first and acting at once ([LAYOUT.md § In a detail's body, an action sits on the row it changes](LAYOUT.md#in-a-details-body-an-action-sits-on-the-row-it-changes)).

Space's Mail page shows both, in sections with their own headings: the keyboard settings save themselves, and the signature, last on the page, waits for its Save. The away reply mixes them: its switch stands above a form that shows only while it is on. Turning it on opens the form and waits for Save, since a reply needs a message; turning it off leaves no Save to wait for, so it acts at once. An action inside a draft page that acts at once, such as Send test mail in Server settings, is a button that says what it does, never a field, and Enter on it does that action. Slides' background panel paints the current slide live, and its Apply to following slides and Apply to all slides buttons copy that paint on, so a color drag never repaints the whole deck.

## Enter submits, and Cmd or Ctrl+Enter submits from any field

Enter in a one-line field submits the form, as the browser does. On a draft page with nothing changed it does nothing. `FormShell` adds two keys the browser lacks. Cmd+Enter (Ctrl+Enter off a Mac) submits from any field, a multi-line one included. Enter on a radio or a checkbox submits too, because Radix swallows it there and a dialog whose first control is a radio, such as the calendar's "This event / following / all", would otherwise not answer Enter at all. A toggle group's item, such as a color swatch in Sheets' rule editor, is the exception: Radix gives it a radio's role, but the arrows there only move the focus, so Enter picks the item.

`FormShell` acts only on a key whose target is inside its own form (`form.contains(event.target)`) and stops Cmd+Enter from going further, so a form needs no check for an open dialog: a dialog's own form is the one that gets the key. It submits one task after the key, so a field that commits on Enter, such as a time field, has set its value first. A document-wide hotkey is different: it fires wherever the focus is, so Mail's Cmd+Enter send stands down while a dialog is open ([LAYOUT.md § Document keymaps stand down while a dialog is open](LAYOUT.md#document-keymaps-stand-down-while-a-dialog-is-open)) and a form dialog over a draft doesn't send it.

A rich-text field inside a form passes `submitOnModEnter` to `LightEditor`, which takes Cmd+Enter from its line-break shortcut so the form gets it, and Shift+Enter is the line break. A guest field's Enter adds the address and an open suggestion list picks its row. Plain Enter in a one-line field does not submit in two more places. A sent email can't be taken back, so the Subject of Email collaborators waits for Cmd+Enter or Send, and a drop-down's options in Sheets' rule editor are a list, so Enter there adds the next option. Outside the shells an editor keeps its own Cmd+Enter: a Docs page break, the equation panel's commit, Mail's and Chat's send.

The Enter that finishes a Japanese, Chinese or Korean word belongs to the input method. A browser submits no form on it, but a field where that Enter would also pick, step or close something, such as the guest field's list or a sheet tab's rename, asks `isImeKey` first (`packages/ui/src/hooks/is-ime-key.ts`). ProseMirror and cmdk do this themselves, so the chat box and the command palette need nothing.

A double Enter submits once. `useDialogPending` (`packages/ui/src/hooks/use-dialog-pending.ts`), the one submit lifecycle of every shell, ignores a second submit while one runs, and any submit once its dialog is closing, so an Enter while it fades out doesn't copy twice. A form that navigates after its save awaits the navigation in its submit, so its button stays pending through it, or a second Enter in the gap would create a second contact.

## A changed form asks "Discard changes?" before it closes

A form with nothing changed closes at once on Esc, an outside click or the corner X. A changed one asks first, because Esc and a stray click are easy to press by accident. Cancel asks nothing in a dialog, a card or a page: it is a button that says it discards, and a page's Cancel leaves with `ignoreBlocker`. The one exception is the Cancel of Drive's text editor (`use-editor-save.ts`), which asks "Discard changes?", because leaving edit mode there can drop a long text with one click. It stays live while a save runs and asks then too, since the save is a toolbar's and may still fail ([INLINE-EDITING.md](INLINE-EDITING.md#saving-is-explicit)). The question is one `ConfirmDialog` with one wording, `DISCARD_CHANGES_QUESTION`: "Discard changes?", "What you changed is not saved.", Keep editing and a red Discard. `useDiscardChanges` (`packages/ui/src/hooks/use-discard-changes.tsx`) takes the dialog's `open`, `changed` and `pending` and hands Radix its `onOpenChange`, so the shells route those three closes through it; while a save runs a close does nothing, since the save decides whether the form closes.

`FormDialogForm` and `PageForm` both require `changed`. A dialog form with a field passes what differs; one that is a single choice, such as the calendar's recurring choice, passes false, since it loses nothing by closing. A form holds its fields in `useState`, with no form library, and compares them with what it loaded. A form over a record that changes under it, such as a contact's card, keeps only what the user typed and lays it over the record with `useFollowedFields` (`packages/lib/src/core/use-followed-fields.ts`): an untouched field follows the record, one typed back to what the record holds counts as unchanged, and its `typing` is the form's `changed` ([CONTACTS.md](CONTACTS.md#the-web-app-writes-with-the-etag-its-form-holds)). `CardForm` owns its fields in `useState`, so it computes `changed` itself and reports it up through `onChangedChange`. `DriveLocationPicker` counts only its name field, in New doc or New folder: a picked folder is not typed input, and leaving it loses nothing typed. A colour swatch, a staged share and an address typed but not yet added count like typed text.

A typed address is the one change a form can lose silently, since it is not in the list yet. A people field from `useContactInput` (`packages/ui/src/components/contacts/use-contact-input.ts`) says `hasText`, which its form ORs into `changed`, and the form's submit calls `commitTyped()` first. That returns `{ added }` with the person added, so the save includes them, or `{ refused }` with the reason the field shows, and the submit then returns false and the dialog stays. Every host refuses a person already in the list the same way, and a host refuses the user's own address.

A card in edit mode goes back to its view instead of closing. Esc with changes asks first and then does what Cancel does; the X and an outside click ask too, then close the card. A stacked dialog asks for itself only: a New folder opened from a picker asks about its name, and Esc on the question keeps editing.

## A page form with unsaved edits asks before you leave

`PageForm` renders `LeaveGuard` (`packages/ui/src/components/layout/app/leave-guard.tsx`) while its draft differs from what it loaded. A click on another page or the browser's Back meets the same "Discard changes?" a dialog asks, through the router's `useBlocker`; a reload or a closed tab gets the browser's own prompt through `beforeunload`, since a page can't word that one. The guard asks while a save runs too, since the save may fail and the draft would go with the page; the save's own navigation, such as Create contact opening the new contact, passes `ignoreBlocker`, as Cancel's does. A guard that goes inactive while it asks lets the waiting navigation proceed. Leaving for another app and coming back with Back can show the page as the browser kept it, dropped draft and all, so a `PageForm` with a change loads its page anew then (`pageshow` with `persisted`). Text files and offline edits don't: there the kept page still holds work a user may want back.

A dialog has no leave guard. It is modal, so the sidebar and the page behind it take no click, and its own close already asks. Back is not a click: Back with a changed dialog open over a clean page navigates without asking, and a reload drops the dialog's draft. That is accepted, since a dialog's draft is short and the user can open it again; a page's draft can be long. A comment card's edit form is the exception: its card is the URL's `?chat=`, so Back or another card's link would close or switch it under the form. `CardDialog` and the comments column's edit dialog each render a `LeaveGuard` while the form changed, mounted outside the form, so a navigation it held while the edit ended, such as the frame's own close after Discard, goes on without a second question. The guard hides its question once nothing is at risk.

Sign-in, the two-factor step and invite sign-up have no guard: nothing stored is lost by leaving them, and a password manager refills them. The Drive text editor and offline collab edits use the same guard, the latter with its own question ([COLLAB.md](COLLAB.md)). Mail's composer has its own blocker (`useBlocker` with `enableBeforeUnload`), which asks only before a tab unloads, since an in-app navigation runs its closing save ([MAIL.md](MAIL.md)).

## A form opens on its first field and gives the focus back

A dialog or card focuses its first text field as it opens, else its first control, never a colour swatch, a tab or Cancel (`focusFirstField` in `form-shell.tsx`). When the form holds one text field with a value in it, such as a rename or a number to restart a list at, the text is selected, so typing replaces it. `DriveItemNameDialog`, which selects the name without its extension, passes `onOpenAutoFocus`. An existing rule in Sheets' rules panel opens on the control after its range, because a range field with the focus takes a click on the grid as its new range. A page form focuses its first field as it mounts, and a view-first form, such as Team settings or a contact, mounts it when Edit opens it.

After a save or a close the focus goes back to what opened the form ([LAYOUT.md § A closing dialog gives the focus back](LAYOUT.md#a-closing-dialog-gives-the-focus-back)).

## A problem shows as red text under its field

A field the form can't take shows its reason under it in red and gets a red border (`aria-invalid`). Its label stays black, in every form (the owner's ruling).

A form names what is wrong in one place, a `problems` object it works out from its fields on each render, or one `problem` for a single field: the fields show it and the submit refuses on it. A labelled text field is one `TextField` (`packages/ui/src/components/text-field.tsx`). Its `problem` shows once Save was pressed, so a fresh form isn't red; its `error` shows at once, for a value typed wrong or one the server refused. A field with neither is optional. A number is a `NumberField` (`number-field.tsx`): one out of range says so at once, and an emptied box waits for Save, as a missing value does. Its range checks are `wholeNumberProblem` and `quotaProblem` (`@workspace/lib/validation`). Any other control sits in a `Field` with a `FieldError` and asks `useFormSubmitted()` itself. A `Field`'s label stands 8px above its box. A choice from a list is an `OptionSelect` (`option-select.tsx`), which hands back the option's own value and won't compile without a name for a screen reader; one with groups or a separator is built on `Select`.

The words every form shares, such as "Add a name" or "Enter a valid email address", are `FIELD_MESSAGES` in `@workspace/lib/validation`. Save stays clickable. Pressing it with a problem shows every message and focuses the first bad field, which `FormShell` finds by `aria-invalid` once the messages have rendered.

`TextField` keeps password managers out with `autoComplete="off"` and the ignore attributes of 1Password, LastPass and Bitwarden, since 1Password offers an identity on a field labelled Title. A caller that names its own `autoComplete` gets that and no ignore attributes, so a manager fills a sign-in without guessing. A username is `username`, a password the user has `current-password`, one being made `new-password`, a guest's or work email `email`, a code from an email or the authenticator app `one-time-code`, and a person's own name `name`, or `given-name` and `family-name`. An email address takes `EMAIL_INPUT` (`text-field.tsx`), a text field with the email keyboard and no autocorrect, since Chrome refuses `zoë@example.com` in a `type="email"` field. A recovery code names none, and a secret that is no one's password, such as an SSO provider's, is `new-password`, so a manager doesn't offer the Eigen password there.

A name, a subject, a note or an address takes its route's limit as `maxLength`, from the constant the route's schema uses, so nobody types past what the server takes and no form needs a "too long" message. A pasted secret takes none, since a cut one looks right. `maxLength` doesn't cut a value the field starts with, so a value seeded from something longer, such as a mail's subject from a file's name, goes through `truncateText` (`@workspace/lib/validation`) first.

A form's `onSubmit` returns false to stay open when it has a problem, and the shell takes it from there. A form still loading what it edits shows no fields, or a read-only Close. Only a picker keeps its button disabled until something is picked (`canSubmit`), since there is no field to point at. There are no browser bubbles (`FormShell` sets `noValidate`), no banners above a form and no alert dialogs.

Two failures have no field: one that comes back from a redirect, such as an SSO sign-in or confirm that returns with `?error=`, and a refusal of the account itself after what was typed checked out, such as a deactivated account's sign-in. Each shows as a destructive `Alert` above the form until the next try or the next letter typed, as on the login page (`packages/ui/src/components/layout/pages/login-page.tsx`), so a deactivated person reads the same words whichever way they signed in.

A server answer about one field shows under that field too. Its hook skips the toast for that status and the form passes the reason as the field's `error`, as `useCreateChatRoom` (`packages/lib/src/core/chat/hooks/use-chat.ts`) does for a chat name that is taken (409), `DriveLocationPicker` for a name its folder has already, and Change password for a wrong one. The reason is the mutation's own `error`, which typing clears with `reset()`, and only once there is one: a `reset()` while the request runs would lose its answer. Every other server error is a toast from `onMutationError` ([NOTIFICATIONS.md § Error toasts come from the mutation hook](NOTIFICATIONS.md#error-toasts-come-from-the-mutation-hook)).

## A running save shows a spinner in its button

While a save runs, its button keeps its label and ignores a click, and shows a spinner before the label once the save takes longer than 300 ms ([LAYOUT.md](LAYOUT.md#a-loader-waits-300-ms-before-it-shows)); Cancel and the footer's tools wait too. `Button`'s `pending` prop draws it with `aria-disabled` and `aria-busy` rather than `disabled`, so the focus stays on the button instead of falling to the page. Every shell, `ConfirmDialog` and the pickers pass it, so no form writes "Saving...".

The shells get `pending` from `useDialogPending`, and `useDiscardChanges` takes it, so one value says a save runs everywhere it matters. A dialog's every close path waits for the save, and a failure keeps the form open with what was typed, so the user can try again. Only a yes/no confirm closes on a refusal ([NOTIFICATIONS.md § Apps never catch a mutation error to toast it](NOTIFICATIONS.md#apps-never-catch-a-mutation-error-to-toast-it)). An error no toast has shown is rethrown by `useDialogPending`, so it reaches the console instead of leaving a button that does nothing.

## A success toast is for a result the user can't see

A dialog that closes onto what it changed toasts nothing; the change is the feedback. A form toasts when the result is out of sight: it navigated away (Personal info, Change password), the change shows nowhere (Share's "Sharing updated"), or the page stays and only its footer goes (Mail signature, the away reply, Admin's draft pages, Team settings). An autosave control never toasts, since its new state is right under the pointer. The toast lives in the hook's `onSuccess` ([NOTIFICATIONS.md § A success toast is for a result the user can't see](NOTIFICATIONS.md#a-success-toast-is-for-a-result-the-user-cant-see)).

A Save that spans several writes toasts once, from one hook that runs them all in order: `useSaveServerSettingsPage` runs the name and settings writes and says "Settings saved", and `useSaveTeamSettings` runs the name, calendar and settings writes and says "Team settings saved". A failed write stops the rest, toasts once and leaves the draft on the page, and a retry sends the writes again. `useUpdateServerSettings` keeps its own toast for Guest access, Onboarding, Backups and Landing page, which save only that.

## The button says what it does

One verb per job lets a user predict what a button will do before pressing it.

| Job | Label |
|---|---|
| Edit a stored thing | Save |
| Make a new thing that stands on its own, such as an event, a folder, a team or a calendar | Create |
| Put an item into something that holds it, such as a card on a board, a comment on a document, a column on a board or a person on a list | Add |
| A job with its own verb | Send, Import, Rename, Sort, Insert, Select, Reset password, Move here, Copy here, Save here |
| A format dialog in an editor, such as Page setup, a link or a chart's data | Apply |
| A rule in Sheets' rules panel, which goes back to the list | Done |
| The calendar's Custom recurrence, which goes back to the event form | Done |
| The calendar's recurring choice | OK |

One word per job, so a label never says "Save changes", "Save settings" or "Let's chat". Import events and Import contacts say Import, Edit calendar says Save where New calendar says Create, and a form whose create and edit share one component switches the label with its mode. Add is not a softer Create: a card, a comment or a column lives inside its board or document, so its dialog says Add card, Add comment or Add column, while the dialogs that make an event, a folder or a team say Create.

## Delete asks unless it can be undone

Asking costs a click; a lost item costs more.

A delete that Undo or the Trash can bring back acts at once: Move to trash, a Docs table, a sheet's row, a rule in Sheets' rules panel. One that can't asks with a red `ConfirmDialog` first: a calendar, a label, an app password, a member removed from a team. A few that undo or a version restore brings back ask too: a board's column, a card and a comment. In a dialog the delete is a trash icon at the footer's left (`footerStart`). The question's words are in [LAYOUT.md § Every yes or no is one ConfirmDialog](LAYOUT.md#every-yes-or-no-is-one-confirmdialog).

## On a phone a form keeps its desktop shell

A dialog stays a centred box at every width and its footer stays one row: a footer tool with a text label, such as the Share dialog's Share with team, shows only its icon below the `sm` breakpoint ([LAYOUT.md § A dialog is wide unless it is small and has nothing to type in](LAYOUT.md#a-dialog-is-wide-unless-it-is-small-and-has-nothing-to-type-in)). A page form's fields stack in one column below `sm`. Big forms don't open full screen on a phone, and a long page's Save doesn't stay in view ([ROADMAP.md](ROADMAP.md#p2-finish-whats-already-started)). Side panels don't exist on a phone ([MOBILE.md § Docs panels need 769px](MOBILE.md#docs-panels-need-769px)), except Sheets' rules panel, which covers the workbook there, as nothing else lists or edits a sheet's rules.

## A composer sends and keeps its own draft

Chat sends on Enter, takes Shift+Enter as a line break and clears at once; Esc in its suggestion list closes the list and keeps the text. Mail never sends on Enter: Cmd+Enter sends, the draft saves itself 2.5 seconds after the last edit, and a missing recipient or subject shows under its field like any form's error. A send is not a submit, so they have no shell.

## Each rule is tested at its shell, and every form proves it uses it

`expectFormContract` (`packages/ui/src/test/form-contract.ts`, imported as `@workspace/ui/test/form-contract`) runs the probes for a form's kind on any rendered form: focus on open, one submit for Enter and for a double Enter, Cmd+Enter, Esc, the X and an outside click with and without changes (a card's Esc goes to its view), the leave guard on a page form, an invalid submit's message and focus, the pending button, and a close while the save runs. The shell's own test proves each probe against a sample form that breaks it (`form-contract.test.tsx`).

Every form then has a test of one shape. Its file mirrors the component's path under its workspace's `src/test/`, renders the real form under `installHappyDom()`, and calls `expectFormContract` once with its kind, its submit label, its first field and how to change or break it. It adds tests only for what is special about that form, such as its mutation's arguments. A form that breaks a probe on purpose names it in `except` with its reason, as Email collaborators does for plain Enter. A form whose submit writes at once, such as a Sheets dialog, passes `savesAtOnce`, and a page with no draft to lose, such as sign-in, passes `noDraft`. A layout rule, a reload's prompt or a real focus quirk can't be seen in happy-dom, so the browser pass covers those ([TESTING.md](TESTING.md)).

## See also

- [LAYOUT.md](LAYOUT.md): dialog widths, the footer, `ConfirmDialog`, focus return, keymaps that stand down under a dialog
- The [forms-and-dialogs skill](../.claude/skills/forms-and-dialogs/SKILL.md): the checklist for writing one
- [NOTIFICATIONS.md](NOTIFICATIONS.md): error and success toasts
- [MOBILE.md](MOBILE.md): phone layouts
- [SHARED-PRIMITIVES.md](SHARED-PRIMITIVES.md): `TextField`, `OptionSelect`, `Button` and the other parts a form is built from
