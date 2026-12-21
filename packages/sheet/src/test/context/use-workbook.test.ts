// A part of the grid reads one field of the workbook through useWorkbook: it renders again when a step replaces that
// field, and not when a step replaces another.

import { beforeEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, Fragment } = await import('react');
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { useWorkbook } = await import('../../context');
const { defaultContext } = await import('../../state');
const { WorkbookStore, workbookRefs, workbookStore } = await import('../components/workbook-store');

// How often each reader rendered since the test began.
const renders = { selections: 0, allowEdit: 0 };
beforeEach(() => {
    renders.selections = 0;
    renders.allowEdit = 0;
});

function SelectionsReader() {
    renders.selections += 1;
    const selections = useWorkbook((c) => c.selections);
    return createElement('output', { id: 'focus' }, String(selections?.[0]?.row_focus));
}

function AllowEditReader() {
    renders.allowEdit += 1;
    return createElement('output', { id: 'edit' }, String(useWorkbook((c) => c.allowEdit)));
}

async function mount() {
    const store = workbookStore(defaultContext(workbookRefs()));
    const { container } = await renderInDocument(
        createElement(
            WorkbookStore,
            { store },
            createElement(Fragment, null, createElement(SelectionsReader), createElement(AllowEditReader)),
        ),
    );
    const text = (id: string) => container.querySelector(`#${id}`)?.textContent;
    return { store, text };
}

test('a reader renders the field a step replaced', async () => {
    const { store, text } = await mount();
    await act(async () =>
        store.setContext((ctx) => {
            ctx.selections = [{ row: [3, 3], column: [0, 0], row_focus: 3, column_focus: 0 }];
        }),
    );
    expect(text('focus')).toBe('3');
    await act(async () =>
        store.setContext((ctx) => {
            ctx.allowEdit = false;
        }),
    );
    expect(text('edit')).toBe('false');
});

// Fails while the provider still hands out the whole context, which renders every reader on every step.
test.failing('a step that replaces another field leaves the reader unrendered', async () => {
    const { store } = await mount();
    const before = renders.selections;
    await act(async () =>
        store.setContext((ctx) => {
            ctx.allowEdit = false;
        }),
    );
    expect(renders.allowEdit).toBe(2);
    expect(renders.selections).toBe(before);
});
