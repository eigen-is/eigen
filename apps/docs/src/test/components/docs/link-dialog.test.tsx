// The Docs link dialog has the sheet's fields and words. Selected text shows in a box it can't change and keeps its
// formatting; at a bare caret Display text is typed and inserted as the link. Apply refuses an address a browser can't
// open, as the sheet's does, and leaves the caret after the link. On a link the dialog edits that link whole, and
// every way out hands the focus back to the editor. A link's right-click rows open, copy, edit and remove it.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { menuRows, renderOpenMenu } from '@workspace/ui/test/menu-rows';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { withBrowserFrames } from '../../fixtures/browser-frames';

installHappyDom();

const { act, createElement, useEffect } = await import('react');
const { Editor } = await import('@tiptap/react');
const { getDocExtensions, openLink } = await import('@workspace/lib/docs/eigendoc');
const { MenuSections } = await import('@workspace/ui/components/context-menu');
const { LinkDialog } = await import('../../../components/docs/link-dialog');
const { linkDialogTarget, useLinkDialog } = await import('../../../components/docs/hooks/use-link-dialog');
const { linkMenuSections } = await import('../../../components/docs/link-menu-sections');
const { keepEditorFocus } = await import('../../../components/docs/editor-toolbar');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    await new Promise((resolve) => setTimeout(resolve));
});

// Mounted in the document, so a test can read whether it holds focus.
const editor = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    extensions: getDocExtensions(),
});

const link = (href: string) => ({ type: 'link', attrs: { href } });
// "see " then "the docs" linked to eigen.is, its "the " bold.
const LINKED = {
    type: 'doc',
    content: [
        {
            type: 'paragraph',
            content: [
                { type: 'text', text: 'see ' },
                { type: 'text', text: 'the ', marks: [{ type: 'bold' }, link('https://eigen.is')] },
                { type: 'text', text: 'docs', marks: [link('https://eigen.is')] },
            ],
        },
    ],
};

const resetDoc = () => {
    editor.commands.setContent({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see the docs' }] }],
    });
    editor.commands.setTextSelection(1);
};

beforeEach(resetDoc);

// Opens on the selection as it mounts.
function LinkHost() {
    const { linkDialog, openLinkDialog } = useLinkDialog(editor);
    useEffect(openLinkDialog, []);
    return linkDialog && createElement(LinkDialog, { ...linkDialog, onCloseAutoFocus: keepEditorFocus(editor) });
}

async function openDialog() {
    ({ unmount } = await renderInDocument(createElement(LinkHost)));
}

const title = () => document.querySelector('[role="dialog"] h2')?.textContent;
const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === label);
const refusal = () => document.querySelector('[role="dialog"] [data-slot="field-error"]')?.textContent ?? null;

async function click(label: string) {
    const target = button(label);
    if (!target) throw new Error(`no ${label} button`);
    await withBrowserFrames(async () => {
        await act(async () => target.click());
    });
}

// The first paragraph's text runs, each with the href of each of its marks, a mark that is no link undefined.
const runs = () => {
    const found: [string | undefined, (string | undefined)[] | undefined][] = [];
    editor.state.doc.firstChild?.forEach((run) => {
        found.push([run.text, run.marks.length ? run.marks.map((mark) => mark.attrs['href']) : undefined]);
    });
    return found;
};

// A change to the doc is what the dialog's submit reaches.
const written = mock(() => {});
editor.on('update', written);

test('the link dialog keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => {
            resetDoc();
            editor.commands.setTextSelection(5);
            return createElement(LinkHost);
        },
        submitLabel: 'Apply',
        firstField: 'Display text',
        onSubmit: written,
        makeChanged: () => type('Link address', 'https://eigen.is'),
        makeInvalid: () => type('Link address', 'dashttps://example.com'),
        invalidField: 'Link address',
        savesAtOnce: true,
    });
});

test('selected text shows in a box it cannot change, and Apply refuses an address a browser cannot open', async () => {
    editor.commands.setTextSelection({ from: 5, to: 13 });
    await openDialog();
    expect(title()).toBe('Insert link');
    expect(field('Display text')).toHaveProperty('value', 'the docs');
    expect(field('Display text')).toHaveProperty('disabled', true);
    expect(document.activeElement).toBe(field('Link address'));
    expect(refusal()).toBeNull();
    await click('Apply');
    expect(refusal()).toBe('Add a link address');
    expect(field('Link address').getAttribute('aria-invalid')).toBe('true');

    await type('Link address', 'dashttps://example.com');
    expect(refusal()).toBe('Please enter a valid link');
    await type('Link address', 'javascript:alert(1)');
    await click('Apply');
    expect(title()).toBe('Insert link');
    expect(runs()).toEqual([['see the docs', undefined]]);

    // An address with no scheme opens as https, so it is stored that way.
    await type('Link address', ' eigen.is/help ');
    expect(refusal()).toBeNull();
    await click('Apply');
    expect(runs()).toEqual([
        ['see ', undefined],
        ['the docs', ['https://eigen.is/help']],
    ]);
    // The next key types after the link instead of replacing it.
    expect([editor.state.selection.empty, editor.state.selection.from]).toEqual([true, 13]);
});

test('at a bare caret Display text goes in as the link, or the address when it is empty', async () => {
    editor.commands.setTextSelection(5);
    await openDialog();
    expect(field('Display text')).toHaveProperty('disabled', false);
    await type('Display text', 'Eigen');
    await type('Link address', 'https://eigen.is');
    await click('Apply');
    expect(runs()?.[1]).toEqual(['Eigen', ['https://eigen.is']]);

    editor.commands.setTextSelection(1);
    await openDialog();
    await type('Link address', 'mailto:hi@eigen.is');
    await click('Apply');
    expect(runs()?.[0]).toEqual(['mailto:hi@eigen.is', ['mailto:hi@eigen.is']]);
});

test('on a link the dialog edits that link whole, and its formatting stays', async () => {
    editor.commands.setContent(LINKED);
    editor.commands.setTextSelection({ from: 10, to: 11 });
    await openDialog();
    // Nothing moves until Apply.
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([10, 11]);
    expect(title()).toBe('Edit link');
    expect(field('Display text')).toHaveProperty('value', 'the docs');
    expect(field('Link address')).toHaveProperty('value', 'https://eigen.is');
    await type('Link address', 'https://eigen.is/docs');
    await click('Apply');
    expect(runs()).toEqual([
        ['see ', undefined],
        ['the ', ['https://eigen.is/docs', undefined]],
        ['docs', ['https://eigen.is/docs']],
    ]);
    expect(editor.getJSON().content?.[0]?.content?.[1]?.marks).toContainEqual({ type: 'bold' });
});

// The address it opens with is its link's, though the selection starts before that link.
test('a link into this Eigen, stored as a path, opens as one, and Apply keeps it', async () => {
    const opened = spyOn(window, 'open').mockReturnValue(null);
    openLink('/drive/file?id=1');
    expect(opened.mock.calls).toEqual([['/drive/file?id=1', '_blank', 'noopener,noreferrer']]);
    opened.mockRestore();
    editor.commands.setContent({
        type: 'doc',
        content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'the file', marks: [link('/drive/file?id=1')] }] },
        ],
    });
    editor.commands.setTextSelection(3);
    await openDialog();
    await click('Apply');
    expect(runs()).toEqual([['the file', ['/drive/file?id=1']]]);
});

test('a selection wider than its link takes the new address on all of it', async () => {
    editor.commands.setContent(LINKED);
    editor.commands.setTextSelection({ from: 1, to: 13 });
    await openDialog();
    await type('Link address', 'https://eigen.is/docs');
    await click('Apply');
    expect(runs().map(([text, hrefs]) => [text, hrefs?.[0]])).toEqual([
        ['see ', 'https://eigen.is/docs'],
        ['the ', 'https://eigen.is/docs'],
        ['docs', 'https://eigen.is/docs'],
    ]);
});

test.each([
    ['start', 5],
    ['end', 13],
])("with the caret at a link's %s the dialog edits that link, its address filled in", async (_edge, at) => {
    editor.commands.setContent(LINKED);
    editor.commands.setTextSelection(at);
    await openDialog();
    expect(title()).toBe('Edit link');
    expect(field('Display text')).toHaveProperty('value', 'the docs');
    expect(field('Link address')).toHaveProperty('value', 'https://eigen.is');
});

test.each(['Apply', 'Cancel'])('the dialog closed with %s gives focus back to the editor', async (label) => {
    editor.commands.setTextSelection({ from: 1, to: 4 });
    await openDialog();
    await type('Link address', 'https://eigen.is');
    await click(label);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement === editor.view.dom).toBe(true);
});

test('Cancel on a link leaves the caret where it was', async () => {
    editor.commands.setContent(LINKED);
    editor.commands.setTextSelection(10);
    await openDialog();
    expect(title()).toBe('Edit link');
    await click('Cancel');
    expect([editor.state.selection.empty, editor.state.selection.from]).toEqual([true, 10]);
});

async function openLinkMenu(href: string, onEdit = () => {}) {
    editor.commands.setContent(LINKED);
    editor.commands.setTextSelection(10);
    const rows = linkMenuSections(editor, href, onEdit);
    ({ unmount } = await renderOpenMenu(createElement(MenuSections, rows)));
}

async function clickRow(label: string) {
    const row = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(
        (item) => item.textContent?.trim() === label,
    );
    if (!row) throw new Error(`no ${label} row`);
    await act(async () => row.click());
}

test('a link opens, copies, edits and removes from its right-click rows; one no browser can open has no Open', async () => {
    await openLinkMenu('https://eigen.is');
    expect(menuRows()).toEqual(['Open link', '—', 'Copy link', '—', 'Edit link', 'Remove link']);
    await unmount();

    await openLinkMenu('#_Toc1');
    expect(menuRows()).toEqual(['Copy link', '—', 'Edit link', 'Remove link']);
});

test('Edit link hands the link to the dialog, and Remove link unlinks it all', async () => {
    const onEdit = mock(() => {});
    await openLinkMenu('https://eigen.is', onEdit);
    await clickRow('Edit link');
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(linkDialogTarget(editor)).toEqual({ from: 5, to: 13, href: 'https://eigen.is' });
    await unmount();

    await openLinkMenu('https://eigen.is');
    await clickRow('Remove link');
    expect(runs()).toEqual([
        ['see ', undefined],
        ['the ', [undefined]],
        ['docs', undefined],
    ]);
});
