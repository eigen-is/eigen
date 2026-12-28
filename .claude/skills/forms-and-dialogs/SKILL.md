---
name: forms-and-dialogs
description: Use when writing or changing a form in Eigen, including a dialog with fields, a picker, a confirm, a settings page, an Admin draft page, a card's add or edit form, or any place a user types or picks something that Eigen then saves. Also when adding a Save, Create, Apply or Cancel button, wiring Enter, Cmd+Enter or Esc on a form, a "Discard changes?" or leave guard, a field's error message, a button's saving spinner, a delete that asks, or a form's test.
---

# Forms and dialogs

The rules live in [docs/FORMS.md](../../../docs/FORMS.md), how a form behaves, and in [LAYOUT.md](../../../docs/LAYOUT.md#a-dialog-is-wide-unless-it-is-small-and-has-nothing-to-type-in) from "A dialog is wide unless it is small" to "A dialog opened by a value keeps it while it closes", how a dialog looks. Read both before you write the form. A form gets its rules by sitting on its shell (`FormDialog` + `FormDialogForm`, `CardForm`, `PageForm`, all on `FormShell`); never rebuild one beside it, and a missing feature goes into the shell.

## Checklist

- **Width**: `lg`, the default, unless the dialog is small and has nothing to type in; then `size="sm"`.
- **Footer**: one row. Tools about the item at the left (`footerStart`), Cancel and the main button at the right. A text tool is a `FooterTool`, which hides its label below `sm`.
- **Label**: Save edits a stored thing, Create makes a new one that stands on its own (an event, a folder, a team, a calendar), Add puts an item into what holds it (a card on a board, a comment on a document, a person on a list), unless the job has its own verb (Send, Import, Rename, Sort, Insert, Move here). An editor's format dialog says Apply; a form that hands its answer back to the form it came from, such as the calendar's Custom recurrence, says Done; the calendar's recurring choice says OK. Never "Save changes" or "Saving...".
- **Enter and Cmd+Enter**: the shell submits on both; a rich-text field passes `submitOnModEnter`. Add no key handler of your own.
- **Esc and Discard**: pass `changed`: hold the fields in `useState` and compare them with what the form loaded, with no form library. A form over a record that changes under it uses `useFollowedFields` and `useHeldEtag` (`packages/lib/src/core/`), whose `typing` is `changed`. Esc, the X and an outside click then ask "Discard changes?"; Cancel never asks. A typed people field ORs `hasText` into `changed` and calls `commitTyped()` first in the submit. A page form's leave guard asks even while it saves, so its own navigation after the save, and Cancel's, pass `ignoreBlocker: true`.
- **Focus**: the first text field takes it by itself; pass `onOpenAutoFocus` only for a special selection, as Rename does.
- **`pending`**: the shells pass it to the button. A dialog you build on `ConfirmDialog` or a picker takes it too, never `disabled` or a label while saving.
- **Fields**: a labelled text field is a `TextField`, which keeps password managers out unless you pass its `autoComplete`; a sign-in field always does ([which value](../../../docs/FORMS.md#a-problem-shows-as-red-text-under-its-field)). A list of choices is an `OptionSelect`. Anything else goes in a `Field`, whose label stands 8px above the box.
- **Errors under the field**: one `problems` object per form. Each `TextField` gets its `problem`, shown once Save was pressed, or an `error`, shown at once, and `onSubmit` returns false while there is a problem. The message and the border are red, the label stays black. Another control shows a `FieldError` with `aria-invalid`, a missing value only after `useFormSubmitted()`. Shared wordings are `FIELD_MESSAGES` (`@workspace/lib/validation`). Save stays clickable; no `canSubmit` except a picker with nothing picked. A server refusal about one field skips its toast in the hook and goes in `error`.
- **Delete**: acts at once when Undo or the Trash brings it back, else a red `ConfirmDialog` that says "Delete **name**? This cannot be undone.", with one more sentence if something else goes, and without the last one if undo brings it back; a comment or a card names its kind first, "Delete the comment **title** and its replies?"; in a dialog a trash icon in `footerStart`.
- **Phone**: the dialog stays a box with a one-row footer; a page form's grid is `grid-cols-1 sm:grid-cols-2`.
- **Test shape**: one file mirroring the component under the workspace's `src/test/`, the real form under `installHappyDom()`, one `expectFormContract({ kind, render, submitLabel, firstField, onSubmit, makeChanged, makeInvalid?, invalidField? })` from `@workspace/ui/test/form-contract`, then only what is special about the form. A probe the form breaks on purpose goes in `except` with its reason; a submit that writes at once passes `savesAtOnce`, a page with nothing to lose `noDraft`. Type with the helper's `type` and find fields with its `field`.

Run the workspace's tests for the form, then follow the source-file skill on each file you touched.
