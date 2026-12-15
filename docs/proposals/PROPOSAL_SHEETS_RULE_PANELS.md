# Proposal: conditional formatting and data validation move to a side panel in Sheets

This proposal moves the two rule editors of Sheets, conditional formatting and data validation, out of their modal dialogs and into the right-hand panel, where comments, activity and the chart panel already live. Each panel is a list of the sheet's rules with an editor behind every row, as in Google Sheets.

**Status:** approved on 2026-11-11 with every recommendation below. The panels are not built. Their one prerequisite, rules keyed by id, is the code: both rule kinds are records keyed by id with a fractional `order` (`ConditionalFormatRecord`, `ValidationRecord` in `packages/lib/src/sheets/ops.ts`), so no phase needs a format change. [SHEETS-TODO.md § After 1.0](../SHEETS-TODO.md#after-10) has its row. The owner asked on 2026-11-11 whether Sheets can use the sidebar more, after seeing Google's "Data validation rules" sidebar. What this proposal says about the code was true on 2026-12-12, as far as a read of the repository could tell. Treat every such claim as a pointer and verify it in the code before building on it.

> **TLDR**: Sheets has one right-hand slot. Comments and activity use it, and so does the panel of a selected chart or image. Conditional formatting and data validation are modal dialogs: they cover the grid, they can't show the rules a sheet already has next to the cells, and data validation swaps to a second dialog to pick a range. This proposal gives each a panel: a list of the current sheet's rules with **Add rule** and **Remove all**, and an editor view that reuses the dialogs' fields. The grid stays usable, so a range is picked on it directly. The Sheets editor holds the slot in one app-level hook, so the shared comments hook stays as it is, and the panel draws in the shared `DetailColumn`. Every rule has an id already, so a rule is edited or moved by one `record` op on its id, and either panel can go first. No new API route, database migration or npm package is needed. About 5 to 8 days in four phases.

## Goals

1. A user sees every rule of the current sheet in one list, with its type and range, next to the cells it covers.
2. A rule can be edited after it is made. Today a conditional format can only be deleted and made again.
3. A range is picked on the grid while the editor stays open, with no second dialog.
4. One slot rule for the right-hand side of Sheets, so a new panel is a new kind, not a new boolean.
5. A rule edit is one undo step and one op.

## Non-goals

- Named ranges, protected ranges, alternating colours and pivot tables. Google puts them in sidebars, but Eigen has none of them. The slot in this proposal is where they would go.
- New rule types. The panels edit what the dialogs edit today. The conditions an xlsx import brings that the form can't express are listed, not made editable ([§ The editor view](#the-editor-view)).
- A panel on other hosts of the Workbook. The chart sheets of [PROPOSAL_CHART_SHEETS.md](PROPOSAL_CHART_SHEETS.md) mount the Workbook in a dialog, with no panel slot ([§ Who opens a panel](#who-opens-a-panel)).
- Moving the other sheet dialogs ([§ What moves and what stays](#what-moves-and-what-stays)).

## Current state

**One slot, two tenants.** `SheetEditor` (`apps/sheets/src/components/sheets/editor.tsx`) draws the workbook and hands its `rightSlot` one of two things ([SHEETS.md](../SHEETS.md#a-hosts-pane-sits-in-the-workbooks-right-slot-under-the-menu-bar)). `useCommentsColumn` (`packages/ui/src/components/comments/use-comments-column.ts`) holds the URL's `?panel=` (`DocumentPanel = 'comments' | 'activity'`, `packages/lib/src/types/comments.ts`) and `?chat=`, and answers a `column` with `open`, `close`, the two toggles and `onSearchOpenChange`. `CommentsColumn` draws it in a `DetailColumn` (`packages/ui/src/components/layout/app/detail-column.tsx`), the shared right-hand column with a title, a "‹" back, actions and X ([LAYOUT.md](../LAYOUT.md#a-detail-column-opens-at-the-right-under-the-bar-that-spans-the-screen), [COMMENTS.md](../COMMENTS.md#in-docs-sheets-slides-and-vector-comments-open-in-a-column-the-url-names)). When that column is closed and a chart or image is selected, `FloatingObjectPanel` (`floating-object-panel.tsx`) takes the slot, on desktop only: the editor's comment says "The column takes the floating-object panel's place while it is open." On a phone the slot is empty and `PhoneDetail` gives the comments column the whole screen, the workbook hidden, not unmounted.

**A sheet-owned panel body already exists.** The Workbook reports the selected chart through the `onChartPanelChange` hook (`ChartPanelState` in `packages/sheet/src/state/settings.ts`), and the app mounts `ChartPanelSections`, exported from `@workspace/sheet`, inside its panel. The body writes through the `WorkbookInstance` API (`generateAPIs` in `components/Workbook/api.ts`: `setChartSpec`, `setChartLook`, and `setChartDataRange`, which returns a refusal), not through the Workbook's React context ([SHEETS.md](../SHEETS.md#a-selected-charts-panel-is-a-canvas-charts)).

**Every other sheet dialog is modal.** Each draws its own `FormDialog` and opens through `useDialog` into the one slot `ModalProvider` holds (`packages/sheet/src/hooks/useDialog.tsx`, `context/modal.tsx`). The range picker is the one non-modal shell.

**Conditional formatting is two dialogs and a menu.** Format → Conditional formatting (`components/MenuBar/conditional-formatting-menu.tsx`) lists 13 rule types in two submenus, 12 color scale and 6 data bar presets, **Manage rules** and **Delete rule → Delete sheet rules**. A rule type opens `ConditionRules` (`components/ConditionFormat/ConditionRules.tsx`) through `showDialog`; its Apply checks the draft with `conditionRuleError` and adds one rule over the selection with `addConditionRule` (`state/writers/data.ts`): the dialog has no range field. A preset adds its rule at once (`addPresetRule`). `ManageRules` (`ManageRules.tsx`) lists the current sheet's rules in order (`Sheet.rules('conditionalFormat')` in `engine/book/handle.ts`) with `RuleSwatch`, `describeRule` and the ranges, and deletes one by its id after a confirm (`deleteRules`). It can't edit, add or reorder. **Delete sheet rules** passes every id of the sheet to `deleteRules`.

**Data validation is one dialog and no list.** Data → Data validation (`components/MenuBar/data-menu.tsx`) opens `DataValidation` (`components/DataValidation/index.tsx`) on the focus cell's rule (`draftAtSelection`). It has a range field, eight rule types (`VALIDATION_TYPES`), and a trash icon, **Remove validation**, for the range. Apply checks the draft (`validationRange`, `validationValueProblem`) and writes it with `setValidation`; the trash calls `removeValidation`. Its grid buttons hand the slot to `CellRangeDialog` (`components/CellRangeDialog/index.tsx`, its `validation` variant) in the non-modal shell, whose Select or Cancel opens `DataValidation` again with the draft (`pickRange`, the `reopened` prop). Nothing lists a sheet's validation rules.

**Both rule kinds are records keyed by id.** The book's record store (`BookRecords` in `engine/book/records.ts`) holds a sheet's `conditionalFormat` and `validation` records, each an id to its ranges, a fractional `order` and its rule (`ConditionalFormatRecord`, `ValidationRecord` in `packages/lib/src/sheets/ops.ts`; the sheet JSON shape is `conditionalFormats` and `dataValidations` in `types.ts`). The rules run first to last in `order`, ties broken by id, and the last rule over a cell wins it (`Sheet.rules`, `rulesIn`). A rule is written through the one door ([SHEETS.md](../SHEETS.md#an-edit-goes-through-one-door)): a writer's recipe hands `apply` one batch of `record` ops, a make carrying the whole record (`whole: 1`) or a delete carrying no `set`, and a new rule takes `nextRuleOrder` so it goes last. A conditional format changes only whole (`RecordOp` allows it no field change), so an edit is a whole make under the same id; a validation rule may also change fields, as `ruleCut` sets `ranges` alone. A rule's make or delete is a record op, so it is an ordinary undo step, not one a peer's batch ends ([SHEETS.md](../SHEETS.md#undo-goes-by-value-and-a-line-deletes-undo-inserts-like-its-neighbour)).

**A viewer has no way in.** The Format and Data menus are hidden when `allowEdit` is off (`components/MenuBar/index.tsx`).

## What moves and what stays

Google's own split is the guide: a sidebar for things that are a list the user keeps beside the grid, a dialog for one question that is answered and gone.

| Group | Today | Proposed | Why |
|---|---|---|---|
| Conditional formatting: add a rule, Manage rules | `ConditionRules`, `ManageRules` | Panel | A list of rules that each cover a range. The user wants to see the cells while editing, and comes back to the list |
| Data validation | `DataValidation`, with `CellRangeDialog` for the range | Panel | The same, and the range picker is a workaround for the dialog being modal |
| Custom sort, Split text, Resize row or column | `CustomSort`, `SplitColumn`, `ResizeDialog` | Stay dialogs | One action on the selection: fill in, OK, done. Nothing to list and nothing to come back to |
| Custom number, date and currency formats | `FormatDialogs` | Stay dialogs | A pick from a list for the selected cells. Google keeps these as dialogs too |
| Insert function | `InsertFunctionDialog` | Stays a dialog | A search and a pick that ends in the cell editor |
| Link | `LinkEditDialog`, with `CellRangeDialog` for a cell-range link | Stays a dialog | One link on one cell, opened from its card. It keeps the range picker's `link` variant |
| Yes or no questions | `showConfirm` | Stay dialogs | They block on purpose. A refusal is a toast already |

Find and replace is the find bar already, not a dialog. The chart panel is a panel already.

## Design

### One hook holds the slot

The right-hand side of Sheets has two kinds of tenant. An explicit panel is opened by a click and stays until it is closed: comments, activity, and now conditional formatting and data validation. The object panel is implicit: it follows the selection.

**Recommended: an app-level hook, `useSheetPanels`, beside `use-sheet.ts` in `apps/sheets/src/components/sheets/hooks/`.** It calls `useCommentsColumn` unchanged and adds one state of its own, `rulesPanel: 'conditional-format' | 'validation' | null`. Opening a rules panel calls `column.close()`. The URL never names a rules panel, so it is a tool in LAYOUT.md's sense, and a tool yields its slot while a detail is open ([LAYOUT.md](../LAYOUT.md#a-detail-column-opens-at-the-right-under-the-bar-that-spans-the-screen)): comments or activity opened by a toggle, a link or a reload show over it, and closing them shows the rules panel again. So the hook needs no wiring into the comment toggles. It answers one value the editor switches on, in this order:

| Slot | Shown when |
|---|---|
| `comments`, `activity` | `column.open` |
| `conditional-format`, `validation` | `rulesPanel` is set |
| `object` | None of the above, a chart or image is selected, and the viewport is not a phone |

So `DocumentPanel`, `useCommentsColumn` and `CommentsColumn` stay as every other app uses them, and the sheet-only kinds stay in the Sheets app. On a phone `PhoneDetail`'s `detail` becomes whichever of the comments column and a rules panel shows, so the workbook hides for a rules panel as it does for comments, and the find bar's `onSearchOpenChange` closes a rules panel on a phone as `column.onSearchOpenChange` closes comments.

**A chart selected while a rules panel is open: the rules panel stays.** That is today's rule for comments ("The column takes the floating-object panel's place while it is open", `editor.tsx`), and Google's: its chart editor opens on a double-click, never on a select. The chart still moves, resizes and takes its menu on the grid. Closing the rules panel shows the chart's panel.

**The alternative: make the shared hook generic.** `useCommentsColumn` would hold `'comments' | 'activity' | Extra` in the URL's `?panel=`, and `CommentsColumn` would take a body for the extra kinds. It would put the rules panel in the URL. It costs a type parameter in lib's comments domain and a sheet-shaped branch in a comments component that Docs, Slides, Vector and Stickies also mount. Not recommended while Sheets is the only app with extra kinds.

### The column is `DetailColumn`

A rules panel draws in a `panel`-wide `DetailColumn`, the comments list's width, so it needs no shell of its own: the title ("Conditional formatting", "Data validation"), the "‹" back from the editor to the list (`onBack`), actions such as **Add rule**, the X, Esc, and the phone's "‹" are its props. `FloatingObjectPanel` keeps the properties panel's own frame.

### Who opens a panel

The menu rows live in the Workbook, and the slot lives in the app. So the Workbook asks, as it asks for the image picker: a new hook `onOpenRulesPanel?: (kind) => void` in `Hooks` (`state/settings.ts`). Format → Conditional formatting and Data → Data validation call it. A host that passes no hook gets no rows, as Insert → Image shows none without `onInsertImage` (`insert-menu.tsx`). That covers a Workbook mounted in a dialog.

The Format submenu shrinks to what the panel doesn't do in one click: the color scale and data bar presets stay as rows that add their rule at once, and one **Conditional formatting rules** row opens the panel. The two rule-type submenus, **Manage rules** and **Delete rule** go, since the panel's list, **Add rule** and **Remove all** replace them ([open question 3](#open-questions)).

### How the body reaches the workbook

**Recommended: as the chart panel does.** The bodies live in `packages/sheet` and are exported like `ChartPanelSections`. The Workbook reports what they show through one hook, `onRulesPanelChange`, with the current sheet's id, its rules of both kinds in order with their ids (`Sheet.rules`), and the selection as range text. The record store keeps a record's object while nobody changes it (`BookRecords.wear`), so a report memoized on those objects lets the app's `setState` bail out when nothing changed. The bodies write through new `WorkbookInstance` methods in `components/Workbook/api.ts` that wrap the writers of `state/writers/data.ts`: `addConditionRule` and `addPresetRule`, which take the panel's ranges where they take the selection today, `deleteRules` (a row's delete and **Remove all**), `setValidation` and `removeValidation`, and one new writer that puts a conditional format whole under its id for an edit or a move. A method that can refuse returns the reason, as `setChartDataRange` does, so `conditionRuleError`, `validationRange` and `validationValueProblem` keep running against the live context.

**The alternative: a portal.** The app hands the Workbook an element, and the Workbook renders the body into it, inside its own `WorkbookContext`. The forms then move almost unchanged, with no new API methods. It is a second way for a panel body to reach the workbook, beside the chart panel's, and it puts the Workbook in charge of a subtree the app lays out. Not recommended.

### The list view

Each panel opens on a list of the current sheet's rules, and follows the sheet when the tab changes.

- **A row** is what `ManageRules` draws today: `RuleSwatch`, `describeRule` and the ranges in A1 text for a conditional format; the rule type's label (`VALIDATION_TYPES`) and the ranges for a validation rule, such as "Checkbox, B2:B5". A click opens the editor on the row's id. A delete button on the row removes the rule by its id. Pointing at a row or opening it selects its ranges on the grid, so the user sees what it covers.
- **Add rule** opens the editor on a new rule over the current selection.
- **Remove all** removes every rule of this kind on the sheet: one batch that deletes each id, as **Delete sheet rules** does with `deleteRules` today. It asks nothing, because one undo brings them back.
- **Empty** shows "No rules on this sheet." and **Add rule**.

Both kinds list in `Sheet.rules` order, first to last, so the last row wins a cell both cover. Conditional formats reorder by drag in phase 4: a move puts the rule whole under its id with an `order` between its new neighbours ([§ The keyed store is enough](#the-keyed-store-is-enough)).

### The editor view

The editor takes the list's place in the panel, with a back arrow to the list, **Done** and **Cancel**. It reuses the fields of `ConditionRules` and `DataValidation`. Their `FormDialog` wrappers go, and the bodies are restacked for 256px.

- **Conditional format.** A range field, which the dialog never had because it used the selection. A rule type select over `RULE_COPY`'s 13 types, in place of the two submenus. Then the value fields and the two `ColorChoice` rows as they are.
- **Validation.** The dialog's fields in the dialog's order: range, type, condition, values, the two toggles. **Remove validation** is the row's delete button.
- **Editing an existing conditional format is new.** It needs a function that reads a stored `ConditionalFormatRecord` back into the form's draft (`ConditionRulesProps` in `state/types.ts`), and Done puts the rule whole under its id with its `order` kept. Three kinds don't map back: the conditions only an import writes (`greaterThanOrEqual`, `lessThanOrEqual`, `notEqual`, `notBetween`, which `ManageRules` labels in `RULE_LABELS`), a `formula` rule, which is also what a value typed with `=` is stored as ([SHEETS.md](../SHEETS.md#a-dialog-value-typed-with--is-stored-as-a-formula-rule)), and a color scale or data bar. For these the editor shows the condition as text (`describeRule`) and edits the range and, for the first two, the colors. Making them fully editable is a later row.
- **Editing a validation rule** opens on the record's rule and ranges, and Done writes it through `setValidation`, as the dialog's Apply does.
- **The editor closes back to the list** when the tab changes or a peer deletes the rule it holds: the next `onRulesPanelChange` report no longer lists its id.

### A range is picked on the grid

The panel is not modal, so the grid takes clicks while the editor is open. A range field has the grid button it has today. Pressing it puts the field in pick mode: the field is highlighted and follows the grid's selection, as `CellRangeDialog`'s effect follows `context.selections`, until the button is pressed again or another field takes the focus. The field stays typeable. The same button serves a drop-down list's source range. So `DataValidation`'s `pickRange`, its `reopened` prop and `CellRangeDialog`'s `validation` variant go.

A simpler form is a **Use selection** button that copies the current selection into the field once. It is fewer states, and one more click per pick ([open question 1](#open-questions)).

### No live writes, and one undo step per rule

The chart panel writes every keystroke inside a gesture, and peers see the title as it is typed. A rule can't do that: a half-typed rule is often one the checks refuse, and a half-typed validation rule with **Prohibit input** on would refuse a peer's typing.

**Recommended: the editor holds a local draft, and Done writes it once.** That is what the dialogs do. One write is one batch of `record` ops and one undo step, so no `beginGesture` is needed. The draft is not in the workbook, so ⌘Z in a field is the field's own undo, which is right here, and `PropertyHistoryContext` is not needed for the editor. The list's buttons do write at once, and the focus is then in the panel, whose keys the Workbook's keydown skips ([SHEETS.md](../SHEETS.md#a-hosts-pane-sits-in-the-workbooks-right-slot-under-the-menu-bar)). So the panel hands the undo chord to the workbook's `undo` and `redo` with `undoChord` (`packages/ui/src/lib/undoChord.ts`), as `useHeldGesture` does for the object panel's fields.

**A local preview is a later step.** Google shows a conditional format on the grid while it is edited. Eigen can do the same without a write: the draft rule goes into the local context, never into an op, and `conditionalStyles` (`state/modules/condition-format.ts`) applies it after the sheet's rules. It is a second input beside what the painter keeps per rule record (the counts, and the worker's answers for a formula rule in `RuleAnswers`), so it is its own phase and only for conditional formats.

### On a phone, and for a viewer

**A phone gets the panel as a full-screen column**, as it gets comments ([LAYOUT.md](../LAYOUT.md#on-a-phone-only-the-mobilecolumn-renders), [MOBILE.md](../MOBILE.md#a-phone-shows-one-column-and-the-rest-stays-mounted)). The workbook is hidden, not unmounted. So a range can't be picked on the grid there: a new rule takes the selection the user made before opening the panel, the range field is typed, and the grid button is hidden. The dialogs work on a phone today, so leaving the panel out there would take the feature away.

**A viewer gets nothing, as today.** The Format and Data menus are hidden without `allowEdit`, so there is no way in. A read-only list would need a new entry point for a viewer, and nobody has asked for one. A panel that is open when the user loses write access closes.

## The keyed store is enough

Every part of this proposal names a rule by its id, and every write is a `record` op through the one door:

| Part | The write |
|---|---|
| Add rule | A make of a new id with `whole: 1`, `order` from `nextRuleOrder`, so it goes last, as `addConditionRule` and `setValidation` write today |
| Delete, Remove all | A delete of each id, in one batch, as `deleteRules` writes today |
| Edit a conditional format | A make of the same id with `whole: 1` and its `order` kept. A conditional format changes only whole (`RecordOp`), so the editor sends the full record. A peer's add or remove meanwhile names other ids, so Done can't overwrite another rule |
| Edit a validation rule | `setValidation` on the draft's range, as the dialog writes it |
| Reorder a conditional format | A make of the same id with `whole: 1` and an `order` from `generateKeyBetween` (`packages/lib/src/vector/fractional-index.ts`) over its new neighbours' keys: one op, whatever the list's length |

So the design needs no stored-format change, no op kind, no index path and nothing of the engine's shift or carry: a line edit, a move and a copy already carry rules by id ([SHEETS.md](../SHEETS.md#a-move-replaces-what-it-lands-on-and-charts-follow-it)). A make or delete of a rule is no structural op (`isStructural` in `ops.ts`), so each panel write is an ordinary undo step. Edit and reorder need no prerequisite phase: they are client code in phase 4.

**Nothing needs a Critical Rules yes.** The panels are client code in `packages/sheet`, `apps/sheets` and `packages/ui`. No new API route, no schema version in a `db-config.ts`, no column in `users3.db`, no npm package.

## Phasing and effort

| Phase | What | Effort | Needs |
|---|---|---|---|
| 1 | The slot: `useSheetPanels`, a rules panel in `DetailColumn`, `onOpenRulesPanel` and `onRulesPanelChange` | S (1 day) | Nothing |
| 2 | The validation panel: list, editor, pick mode, Remove all, the phone column. The Data menu row opens it | M (2 to 3 days) | Phase 1 |
| 3 | The conditional-format panel without edit: list, Add rule with a range field and a type select, delete, Remove all. The Format submenu shrinks | M (1 to 2 days) | Phase 1 |
| 4 | Edit and reorder for conditional formats: the stored rule read back into the draft, the whole-record writer, the drag | S to M (1 to 2 days) | Phase 3 |
| 5 | Local preview of a conditional format while it is edited | S | Phase 3. Optional |

Phases 2 and 3 can ship without phase 4, and either can go first. Phase 3 before 4 leaves conditional formats where they are today, delete and make again, but in the panel.

**What goes away:** `ManageRules` as a dialog, `ConditionRules` as a dialog, `DataValidation`'s `FormDialog`, `pickRange` and `reopened` prop, `CellRangeDialog`'s `validation` variant (the pick-only branch and the `variant` prop's second meaning), the two rule-type submenus, **Manage rules** and **Delete rule** in `conditional-formatting-menu.tsx`.

**Docs in the same cycle:**

- Help center: `apps/index/src/data/support/sheets/data-validation.md` (its "Open the data validation dialog" section, every "click **Apply**", the grid-icon paragraph and its **Select**) and `sheets/conditional-formatting.md` (the menu paths, "In the dialog that opens", Manage rules, Delete sheet rules) are rewritten. `sheets/tick-boxes.md` changes its last section, which points at Data → Data validation and its trash icon.
- [SHEETS.md](../SHEETS.md): the dialog paragraph of "`packages/sheet` is a fork we own" (`ManageRules` in the slot), "A dialog value typed with `=` is stored as a formula rule" (its title and "The dialog's Apply"), "A formula rule holds a stored key" (where Manage rules shows the key), the dialog paragraph of "A validation rule is stored once over its ranges", "A host's pane sits in the workbook's right slot", and a new section for the rules panels beside the chart panel's.
- [LAYOUT.md](../LAYOUT.md): a rules panel as a right tool drawn in `DetailColumn`.
- [SHEETS-TODO.md](../SHEETS-TODO.md): the panels' row in After 1.0, and the "one-row Delete rule submenu" row, which the panel closes. `CHANGELOG.md` per phase.

## Risks

- **256px is narrow**, and the panel's width on a window under 1536. `DataValidation`'s between row and the conditional format's two inputs with "and" need restacking, and the color popovers need room to open. Check at the first build before the rest.
- **Focus.** The grid's keydown and the cell editor's refocus (`useCellEditorRefocus`) assume a dialog gives the focus back when it closes. A panel never closes that way: a click on the grid must take the focus from a panel field, and typing in a panel field must not reach the cell editor. The chart panel's fields already live with this, through the slot's keydown skip, and `WorkbookInstance.focusGrid` gives the keys back to the grid where a panel control must.
- **A draft and a peer.** A peer can change or delete the rule an editor holds. The editor holds the id, so it can tell: a delete closes it back to the list, and a peer's change is overwritten by Done, as a dialog's Apply overwrites today.

## Open questions

Two questions the code now answers are gone: whether to approve F9's stored-format change (the keyed store is what the code holds), and whether to build the validation panel before F9 (nothing comes before either panel).

1. ~~**Pick mode or a Use selection button for the range?**~~ Ruled 2026-11-11, as recommended: pick mode, since it is what the grid button does today, without the second dialog.
2. ~~**Local draft with Done, or live writes as the chart panel?**~~ Ruled 2026-11-11, as recommended: the draft, for the reasons in [§ No live writes](#no-live-writes-and-one-undo-step-per-rule), with the local preview as an optional phase 5.
3. ~~**Do the rule types leave the Format menu?**~~ Ruled 2026-11-11, as recommended: yes, with the presets kept as one-click rows. The other answer keeps the 13 rows and has each open the panel's editor on that type.
4. ~~**A read-only list for a viewer?**~~ Ruled 2026-11-11, as recommended: no, as today.
5. **Where does this sit on the roadmap?** Its row is in [SHEETS-TODO.md § After 1.0](../SHEETS-TODO.md#after-10), as a product change nobody is blocked on. No phase waits on a format change, so the owner may want phases 1 and 2 sooner.

## Related

- [SHEETS.md](../SHEETS.md): the dialog slot, the chart panel, how each rule kind is stored
- [SHEETS-TODO.md](../SHEETS-TODO.md#after-10): the panels' row
- [COMMENTS.md](../COMMENTS.md#on-a-phone-the-column-hides-the-editor-never-unmounts-it): the pane on a phone
- [LAYOUT.md](../LAYOUT.md) and [MOBILE.md](../MOBILE.md): `DetailColumn`, `PhoneDetail`, the phone's one column
- [PROPOSAL_CHART_SHEETS.md](PROPOSAL_CHART_SHEETS.md): a Workbook mounted with no panel slot
