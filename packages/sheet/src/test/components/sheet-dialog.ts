// Mounts a sheet dialog the way the app opens one: under the workbook's context and the modal host, opened through
// useDialog by the test's `open`. A part the grid draws itself, such as the link card, goes in `grid`, beside it.
// Import it after installHappyDom. The test reads the workbook back after a submit, and finds the dialog, its fields
// and its buttons in the document. sheetDialogForm hands expectFormContract the same mount as an element.

import { mock } from 'bun:test';
import type { SheetConfig } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import { field as namedField, type } from '@workspace/ui/test/form-contract';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ReactNode } from 'react';
import { act, createElement, useEffect, useMemo, useSyncExternalStore } from 'react';
import { workbookRefs } from '../../context';
import { ModalProvider } from '../../context/modal';
import type { Intent } from '../../engine/book/derive';
import { useDialog } from '../../hooks/useDialog';
import type { RefValues } from '../../state';
import type { Apply } from '../../state/session';
import type { SheetsContext } from '../state/factories/context';
import { workbookContextFactory } from '../state/factories/context';
import { bookOf } from '../state/factories/old-book';
import type { Store } from './workbook-store';
import { WorkbookStore, workbookStore } from './workbook-store';

type Dialogs = ReturnType<typeof useDialog>;
type Recipe = (ctx: SheetsContext, apply: (ops: Op[]) => boolean, derive: (intent: Intent) => boolean) => void;

// What the test reads back: the workbook as the last write left it, and the opener the host handed out. `grid` draws
// what the workbook draws under the host from its context. A mount for the contract opens its dialog as it mounts, and
// its dialog writes through `write`.
type Harness = {
    store: Store<SheetsContext>;
    // Every batch a write applied, and every intent it handed the worker, in order.
    applied: Op[][];
    derived: Intent[];
    refs: RefValues;
    setContext: (recipe: Recipe) => void;
    dialogs?: Dialogs;
    grid?: (context: SheetsContext) => ReactNode;
    opensOnMount?: (dialogs: Dialogs) => void;
    write?: (recipe: Recipe) => void;
};

type Params = Partial<SheetsContext> & { config?: SheetConfig };

type HarnessParts = Pick<Harness, 'grid' | 'opensOnMount' | 'write'> & { apply?: Apply };

// A workbook over the context `params` describe. A test that describes its cells as old sheets reads them through
// the book again after it writes them; one built on a book holds no old sheets, and keeps its book.
function harnessOf(params: Params, { apply, ...extra }: HarnessParts = {}): Harness {
    const refs = workbookRefs();
    const applied: Op[][] = [];
    const derived: Intent[] = [];
    const store = workbookStore(workbookContextFactory({ getRefs: () => refs, ...params }), {
        apply: apply ?? ((ops) => applied.push(ops) > 0),
        derive: (intent) => derived.push(intent) > 0,
    });
    const setContext = (recipe: Recipe) =>
        store.setContext((ctx, apply, derive) => {
            recipe(ctx, apply, derive);
            if (ctx.sheets.length > 0) ctx.book = bookOf(ctx.sheets);
        });
    return { store, applied, derived, refs, setContext, ...extra };
}

function Opener({ harness }: { harness: Harness }) {
    const { showDialog, showConfirm, showNonModalDialog } = useDialog();
    // One object while its functions stay, so a write that draws the workbook again opens no second dialog.
    const dialogs = useMemo(
        () => ({ showDialog, showConfirm, showNonModalDialog }),
        [showDialog, showConfirm, showNonModalDialog],
    );
    harness.dialogs = dialogs;
    const { opensOnMount } = harness;
    useEffect(() => opensOnMount?.(dialogs), [opensOnMount, dialogs]);
    return null;
}

function Workbook({ harness }: { harness: Harness }) {
    const { store } = harness;
    const rendered = useSyncExternalStore(store.subscribe, store.getContext);
    return createElement(
        WorkbookStore,
        { store, setContext: harness.write ?? harness.setContext },
        createElement(
            ModalProvider,
            null,
            createElement(Opener, { harness }),
            // The in-cell editor, which the grid always mounts. A format or a function is applied through it, and it
            // takes the grid's keys.
            createElement('div', { ref: harness.refs.cellInput, id: 'sheet-rich-text-editor', contentEditable: true }),
            harness.grid?.(rendered),
        ),
    );
}

// The dialog `open` opens, as an element expectFormContract renders afresh for each probe. Its writes reach `write`, the
// submit the contract counts; a dialog that a refused batch keeps open counts `apply`, which its batches reach.
export function sheetDialogForm(open: (dialogs: Dialogs) => void, params: Params = {}) {
    let harness: Harness | undefined;
    const write = mock((recipe: Recipe) => harness?.setContext(recipe));
    const apply = mock(() => true);
    const render = () => {
        harness = harnessOf(params, { opensOnMount: open, write, apply });
        return createElement(Workbook, { harness });
    };
    return { render, write, apply, context: () => harness?.store.getContext() };
}

export async function renderSheetDialog(
    open: (dialogs: Dialogs) => void,
    params: Params = {},
    grid?: (context: SheetsContext) => ReactNode,
) {
    const harness = harnessOf(params, { grid });
    await renderInDocument(createElement(Workbook, { harness }));
    // Opens a dialog in the slot the way the app does, such as a confirm over the one open.
    const show = (open: (dialogs: Dialogs) => void) =>
        act(async () => {
            if (!harness.dialogs) throw new Error('the host did not render');
            open(harness.dialogs);
        });
    await show(open);

    // A button by its text, or an icon button by its name.
    const name = (b: Element) => b.textContent || b.getAttribute('aria-label');
    const button = (label: string) =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => name(b) === label);
    const { cellInput } = harness.refs;
    const setContext = (recipe: Recipe) =>
        act(async () => {
            harness.setContext(recipe);
        });

    return {
        context: () => harness.store.getContext(),
        applied: () => harness.applied,
        derived: () => harness.derived,
        // A write to the workbook from outside the dialog, such as a switch to another sheet.
        setContext,
        show,
        // The text in the in-cell editor, where Insert function writes its pick.
        editorText: () => cellInput.current?.textContent,
        setEditorText: (text: string) => {
            if (cellInput.current) cellInput.current.textContent = text;
        },
        // Every dialog in the document: one, unless a shell wraps another.
        dialogs: () => [...document.querySelectorAll('[role="dialog"]')],
        title: () => document.querySelector('[role="dialog"] h2')?.textContent,
        // The names of the footer's buttons, which leaves out the corner X.
        footer: () => [...document.querySelectorAll('[role="dialog"] [data-slot="dialog-footer"] button')].map(name),
        button,
        field,
        click: (label: string) =>
            act(async () => {
                const target = button(label);
                if (!target) throw new Error(`no ${label} button`);
                target.click();
            }),
        type,
    };
}

// The input a field's name finds, which a test reads the value of.
function field(label: string) {
    const input = namedField(label);
    if (!(input instanceof HTMLInputElement)) throw new Error(`no field ${label}`);
    return input;
}

// A format dialog's row by its first text. A browser clicks a focused button on Enter or Space, and type="button" keeps
// that click from submitting the form, so a row that is such a button can be picked from the keyboard.
export const presetRow = (text: string) =>
    [...document.querySelectorAll('[role="dialog"] .eigen-list-item')].find(
        (row) => row.firstChild?.textContent === text,
    );
export const pickableByKeyboard = (row: Element | undefined) =>
    row instanceof HTMLButtonElement && row.type === 'button';
