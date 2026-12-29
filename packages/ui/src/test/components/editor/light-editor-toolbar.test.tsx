// The light editor's toolbar, inside a form such as the card form or Email collaborators. A button shows what the
// selection has, and works by mouse and by keyboard. Enter in the link field sets the link and leaves the form alone.
// Escape closes the field, drops what was typed in it and gives the focus back to the editor, and inside a dialog
// closes only the field: Radix hears Escape on the document before the field does. Opening the field places the toolbar
// again, and the focus does not scroll the dialog.
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { Dialog, DialogContent, DialogTitle } = await import('../../../components/dialog');
const { LightEditor } = await import('../../../components/editor/light-editor');
const { LIGHT_EDITOR_BUBBLE_MENU, LightEditorToolbar } = await import(
    '../../../components/editor/light-editor-toolbar'
);

const onSubmit = mock((_event: unknown) => {});
const onOpenChange = mock((_open: boolean) => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    onSubmit.mockClear();
    onOpenChange.mockClear();
});

async function open({ inDialog = false, content = '<p>Read this</p>' } = {}) {
    const form = createElement(
        'form',
        {
            noValidate: true,
            onSubmit: (event: { preventDefault: () => void }) => {
                event.preventDefault();
                onSubmit(event);
            },
        },
        createElement(LightEditor, { content }),
    );
    ({ unmount } = await renderInDocument(
        inDialog
            ? createElement(
                  Dialog,
                  { open: true, onOpenChange },
                  createElement(DialogContent, null, createElement(DialogTitle, null, 'Card'), form),
              )
            : form,
    ));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const editor = (): Editor => {
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    if (!editable?.editor) throw new Error('no editor');
    return editable.editor;
};
const linkField = () => document.querySelector<HTMLInputElement>('input[aria-label="Link URL"]');

const toolbarButton = (name: string) => {
    const button = document.querySelector<HTMLElement>(`button[aria-label="${name}"]`);
    if (!button) throw new Error(`no ${name} button`);
    return button;
};

// The menu waits a quarter second to show a selection; its own message shows it now.
const showToolbar = () =>
    act(async () => {
        const { view } = editor();
        view.dispatch(view.state.tr.setMeta(LIGHT_EDITOR_BUBBLE_MENU, 'show'));
    });

async function openLinkField() {
    await act(async () => {
        editor().chain().focus().selectAll().run();
    });
    await showToolbar();
    await act(async () => toolbarButton('Link').click());
    expect(document.activeElement).toBe(linkField());
}

// A browser's Enter in a text field submits its form unless the keydown is prevented.
const pressKey = (key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        const field = linkField();
        if (!field) throw new Error('no link field');
        const form = field.form;
        const keydown = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        if (field.dispatchEvent(keydown) && key === 'Enter') form?.requestSubmit();
    });

test('a button lights up while the selection has its formatting', async () => {
    await open({ content: '<p>plain <strong>bold</strong></p>' });
    const lit = async (from: number, to: number) => {
        await act(async () => void editor().chain().focus().setTextSelection({ from, to }).run());
        await showToolbar();
        return ['Bold', 'Italic'].map((name) => toolbarButton(name).dataset.variant === 'secondary');
    };
    expect(await lit(1, 6)).toEqual([false, false]);
    expect(await lit(7, 11)).toEqual([true, false]);
    expect(await lit(1, 6)).toEqual([false, false]);
});

// React can pause between an editor that loads late and its toolbar, and Tiptap destroys an editor not shown by then.
test('the toolbar of an editor destroyed before it was shown still draws', async () => {
    await open();
    const late = editor();
    await unmount();
    late.destroy();
    ({ unmount } = await renderInDocument(createElement(LightEditorToolbar, { editor: late, taskList: true })));
    expect(toolbarButton('Checklist').dataset.variant).toBe('ghost');
});

test('Enter or Space on a button does what a mouse click on it does', async () => {
    await open();
    await act(async () => void editor().chain().focus().selectAll().run());
    await showToolbar();
    // A key on a focused button reaches it as a click with no press before it.
    await act(async () => toolbarButton('Bold').click());
    expect(editor().getHTML()).toBe('<p><strong>Read this</strong></p>');
});

test('a mouse click on a button acts once and leaves the focus and the selection in the text', async () => {
    await open();
    await act(async () => void editor().chain().focus().selectAll().run());
    await showToolbar();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => {
        toolbarButton('Bold').dispatchEvent(press);
        toolbarButton('Bold').click();
    });
    expect(press.defaultPrevented).toBe(true);
    expect(editor().getHTML()).toBe('<p><strong>Read this</strong></p>');
    expect(editor().state.selection.empty).toBe(false);
});

test('an Enter that finishes a composed word keeps the link field open', async () => {
    await open();
    await openLinkField();
    await pressKey('Enter', { keyCode: 229 });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Link URL');
});

test('Enter in the link field sets the link and does not submit the form around it', async () => {
    await open();
    await openLinkField();
    await type('Link URL', 'example.com');
    await pressKey('Enter');
    expect(editor().getHTML()).toContain('href="https://example.com"');
    expect(linkField()).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
});

test.each([
    ['a mail address with its scheme', 'mailto:hi@eigen.is', 'href="mailto:hi@eigen.is"'],
    ['an address with no scheme', 'eigen.is/docs', 'href="https://eigen.is/docs"'],
])('%s in the link field makes a working link', async (_case, address, href) => {
    await open();
    await openLinkField();
    await type('Link URL', address);
    await pressKey('Enter');
    expect(editor().getHTML()).toContain(href);
});

test('an address a browser cannot open stays in the link field and sets no link', async () => {
    await open();
    await openLinkField();
    await type('Link URL', 'javascript:alert(1)');
    await pressKey('Enter');
    expect(linkField()?.value).toBe('javascript:alert(1)');
    expect(editor().getHTML()).not.toContain('href');
});

test('Escape closes the link field, sets no link, and gives the focus back to the editor', async () => {
    await open();
    await openLinkField();
    await type('Link URL', 'example.com');
    await pressKey('Escape');
    expect(linkField()).toBeNull();
    expect(editor().getHTML()).not.toContain('href');
    expect(document.activeElement === document.querySelector('.ProseMirror')).toBe(true);
});

test('the link field opens empty after an Escape, so the next link is only what is typed then', async () => {
    await open();
    await openLinkField();
    await type('Link URL', 'example.com/run');
    await pressKey('Escape');
    await openLinkField();
    expect(linkField()?.value).toBe('');
});

test('Escape in the link field inside a dialog closes the field and leaves the dialog open', async () => {
    await open({ inDialog: true });
    await openLinkField();
    await type('Link URL', 'example.com');
    await pressKey('Escape');
    expect(linkField()).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('Escape in the editor inside a dialog still closes the dialog', async () => {
    await open({ inDialog: true });
    await act(async () => {
        document
            .querySelector('.ProseMirror')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('the toolbar places itself again for the link field, and the focus does not scroll the dialog', async () => {
    await open({ inDialog: true });
    const focus = spyOn(HTMLInputElement.prototype, 'focus');
    try {
        // The menu shows a quarter second after the selection settles.
        await act(async () => {
            editor().chain().focus().selectAll().run();
        });
        await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
        // The menu as it was placed when it showed, moved off so a new placement shows.
        const menu = document.querySelector('button[aria-label="Link"]')?.closest<HTMLElement>('[style*="position"]');
        if (!menu) throw new Error('the toolbar did not show');
        menu.style.left = '999px';

        await openLinkField();
        await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(menu.style.left).not.toBe('999px');
        expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    } finally {
        focus.mockRestore();
    }
});
