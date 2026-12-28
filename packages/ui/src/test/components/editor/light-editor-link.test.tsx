// A click on a link in the light editor puts the caret in it and shows the link card, which opens, copies, edits or
// removes the link, and Cmd or Ctrl and a click opens it at once. The card goes when the caret leaves the link, the
// editor loses the focus or Escape is pressed, and inside a dialog Escape closes the card alone. Its pencil opens the
// toolbar's link field on the whole link. A read-only editor leaves the click to the browser.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import { clickLink } from '../../click-link';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { nextTask, pressKeyAtFocus } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();
// A Mac, where control and a click is the right-click, on every machine the tests run on.
Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });

const { act, createElement } = await import('react');
const { MOD_KEY } = await import('@workspace/lib/docs/eigendoc');
const { Dialog, DialogContent, DialogTitle } = await import('../../../components/dialog');
const { LightEditor } = await import('../../../components/editor/light-editor');
const { LIGHT_EDITOR_BUBBLE_MENU: MENU } = await import('../../../components/editor/light-editor-toolbar');

const ONE = 'https://eigen.is/one';
const TWO = 'https://eigen.is/two';
const CONTENT = `<p>see <a href="${ONE}">the <strong>first</strong></a> and <a href="${TWO}">second</a></p>`;

const onOpenChange = mock((_open: boolean) => {});
let opened = spyOn(window, 'open');
let unmount = async () => {};
beforeEach(() => {
    opened = spyOn(window, 'open').mockReturnValue(null);
});
afterEach(async () => {
    await unmount();
    opened.mockRestore();
    onOpenChange.mockClear();
});

async function open({ content = CONTENT, editable = true, inDialog = false } = {}): Promise<Editor> {
    let ready: Editor | undefined;
    const onReady = ({ editor }: { editor: Editor }) => {
        ready = editor;
    };
    const field = createElement(LightEditor, { content, editable, onReady });
    ({ unmount } = await renderInDocument(
        inDialog
            ? createElement(
                  Dialog,
                  { open: true, onOpenChange },
                  createElement(DialogContent, null, createElement(DialogTitle, null, 'Card'), field),
              )
            : field,
    ));
    await nextTask();
    const editor = ready;
    if (!editor) throw new Error('the editor never got ready');
    await act(async () => editor.view.focus());
    return editor;
}

const card = () => document.querySelector('[data-slot="popover-content"][role="toolbar"]');
const cardButtons = () => [...(card()?.querySelectorAll('button') ?? [])];
const labelOf = (button: Element) => button.getAttribute('aria-label') ?? button.textContent;
// Empty while no card shows.
const cardLabels = () => cardButtons().map(labelOf);
const cardButton = (label: string) => {
    const button = cardButtons().find((b) => labelOf(b) === label);
    if (!button) throw new Error(`no ${label} on the card`);
    return button;
};
const pressCard = (label: string) => act(async () => cardButton(label).click());
const linkField = () => document.querySelector<HTMLInputElement>('input[aria-label="Link URL"]');
const hrefs = (editor: Editor) => [...editor.view.dom.querySelectorAll('a')].map((a) => a.getAttribute('href'));

test('a click on a link puts the caret in it and shows the card, and opens nothing', async () => {
    const editor = await open();
    expect(cardLabels()).toEqual([]);
    await clickLink(editor, ONE);
    expect(opened).not.toHaveBeenCalled();
    expect(editor.state.selection.empty && editor.state.selection.from).toBe(6);
    expect(cardLabels()).toEqual(['Open link', 'Copy link', 'Edit link', 'Remove link']);
    expect(editor.view.hasFocus()).toBe(true);
});

test('Cmd or Ctrl and a click opens the link, with no card', async () => {
    const editor = await open();
    await clickLink(editor, ONE, { [MOD_KEY]: true });
    expect(opened.mock.calls).toEqual([[ONE, '_blank', 'noopener,noreferrer']]);
    expect(cardLabels()).toEqual([]);
});

test.each([
    ['a right-click', { button: 2 }],
    ['control and a click on a Mac, the right-click', { ctrlKey: true }],
])('%s keeps the selection and shows no card', async (_, init) => {
    const editor = await open();
    await act(async () => void editor.commands.setTextSelection({ from: 2, to: 14 }));
    await clickLink(editor, ONE, init);
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([2, 14]);
    expect(cardLabels()).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
});

test('Open link opens the link in a new tab and closes the card', async () => {
    const editor = await open();
    await clickLink(editor, TWO);
    await pressCard('Open link');
    expect(opened.mock.calls).toEqual([[TWO, '_blank', 'noopener,noreferrer']]);
    expect(cardLabels()).toEqual([]);
});

// A mail or a peer can write any address, and only one a browser opens as a page or a mail is opened.
test('a link to a phone number has a card without Open link, and Cmd or Ctrl and a click opens nothing', async () => {
    const editor = await open({ content: '<p><a href="tel:+31301234567">call us</a></p>' });
    await clickLink(editor, 'tel:+31301234567');
    expect(cardLabels()).toEqual(['Copy link', 'Edit link', 'Remove link']);
    await clickLink(editor, 'tel:+31301234567', { [MOD_KEY]: true });
    expect(opened).not.toHaveBeenCalled();
});

test('the card moves on to the next link clicked and goes once the caret leaves the link', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    await clickLink(editor, TWO);
    await pressCard('Open link');
    expect(opened.mock.calls[0]?.[0]).toBe(TWO);
    await clickLink(editor, TWO);
    await act(async () => void editor.commands.setTextSelection(2));
    expect(cardLabels()).toEqual([]);
    // Moving back with the keyboard shows no card: only a click asks for it.
    await act(async () => void editor.commands.setTextSelection(6));
    expect(cardLabels()).toEqual([]);
});

// The name takes the first Escape, as in every panel.
test('a mouse on an icon shows its name, and Escape hides the name first and the card next', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    await act(async () => {
        cardButton('Remove link').dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
        );
        await nextTask();
    });
    const name = () => document.querySelector('[role="tooltip"]')?.textContent;
    expect(name()).toBe('Remove link');
    await pressKeyAtFocus('Escape');
    expect([name(), cardLabels().length]).toEqual([undefined, 4]);
    await pressKeyAtFocus('Escape');
    expect(cardLabels()).toEqual([]);
    expect(editor.view.hasFocus()).toBe(true);
});

test('the card goes when a selection starts, where the toolbar shows, and when the editor loses the focus', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    await act(async () => void editor.commands.setTextSelection({ from: 5, to: 8 }));
    expect(cardLabels()).toEqual([]);
    await clickLink(editor, ONE);
    expect(cardLabels()).not.toEqual([]);
    await act(async () => editor.view.dom.blur());
    expect(cardLabels()).toEqual([]);
});

test('a press on the card keeps the focus in the text', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => void card()?.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
});

test('Escape in a dialog closes the card and leaves the dialog, and the next Escape closes the dialog', async () => {
    const editor = await open({ inDialog: true });
    await clickLink(editor, ONE);
    await pressKeyAtFocus('Escape');
    expect(cardLabels()).toEqual([]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(editor.view.hasFocus()).toBe(true);
    await pressKeyAtFocus('Escape');
    expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('Remove link takes the whole link and keeps its text, its bold and the caret', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    await pressCard('Remove link');
    expect(hrefs(editor)).toEqual([TWO]);
    expect(editor.getHTML()).toContain('see the <strong>first</strong> and');
    expect(editor.state.selection.empty && editor.state.selection.from).toBe(6);
    expect(cardLabels()).toEqual([]);
});

test('the pencil opens the link field on the whole link with its address, and Enter there changes the link', async () => {
    const editor = await open({ inDialog: true });
    await clickLink(editor, ONE);
    await pressCard('Edit link');
    expect(cardLabels()).toEqual([]);
    expect(linkField()?.value).toBe(ONE);
    expect(document.activeElement === linkField()).toBe(true);
    await type('Link URL', 'eigen.is/new');
    await pressKeyAtFocus('Enter');
    expect(hrefs(editor)).toEqual(['https://eigen.is/new', TWO]);
    expect(linkField()?.value).toBeUndefined();
    expect(editor.state.selection.empty && editor.state.selection.from).toBe(14);
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('Escape in the pencil link field leaves the link as it was, and the caret after it', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    await pressCard('Edit link');
    await type('Link URL', 'eigen.is/new');
    await pressKeyAtFocus('Escape');
    expect(hrefs(editor)).toEqual([ONE, TWO]);
    expect(editor.state.selection.empty && editor.state.selection.from).toBe(14);
});

test('a click at the end of a link that touches another is about the link clicked', async () => {
    const editor = await open({ content: `<p><a href="${ONE}">[1]</a><a href="${TWO}">[2]</a></p>` });
    await clickLink(editor, ONE, { [MOD_KEY]: true }, 3);
    expect(opened.mock.calls).toEqual([[ONE, '_blank', 'noopener,noreferrer']]);
    await clickLink(editor, ONE, {}, 3);
    await pressCard('Remove link');
    expect(hrefs(editor)).toEqual([TWO]);
});

test('a read-only editor shows no card and leaves the click to the browser', async () => {
    const editor = await open({ editable: false });
    await clickLink(editor, ONE);
    expect(cardLabels()).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
});

test('the text taking the focus back drops the address, so the next selection is not offered it', async () => {
    const editor = await open();
    await clickLink(editor, ONE);
    await pressCard('Edit link');
    expect(linkField()?.value).toBe(ONE);
    await act(async () => editor.view.focus());
    expect(linkField()?.value).toBeUndefined();
});

test('a second press on Link keeps the address typed so far', async () => {
    const editor = await open();
    await act(async () => void editor.chain().setTextSelection({ from: 1, to: 4 }).setMeta(MENU, 'show').run());
    const pressLink = () => act(async () => document.querySelector<HTMLElement>('button[aria-label="Link"]')?.click());
    await pressLink();
    await type('Link URL', 'eigen.is/new');
    await pressLink();
    expect(linkField()?.value).toBe('eigen.is/new');
});
