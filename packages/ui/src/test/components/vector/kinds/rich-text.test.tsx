// The in-place editor fills the whole shape, but the text in it may fill only part. A press on the rest must keep the
// session: the caret stays in the text, so typing, Escape and the editor's keymap keep working. Its toolbar is drawn
// outside the canvas, at its own size at every zoom, and still belongs to the session.
import { afterEach, expect, mock, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import type { VectorTextualElement } from '@workspace/lib/vector';
import { DEFAULT_ELEMENT_PROPS, ELEMENT_KINDS, VECTOR_STYLE_DEFAULTS } from '@workspace/lib/vector';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { RichTextInPlaceEditor } = await import('../../../../components/vector/kinds/rich-text');
const { LIGHT_EDITOR_BUBBLE_MENU } = await import('../../../../components/editor/light-editor-toolbar');

const shape: VectorTextualElement = {
    ...DEFAULT_ELEMENT_PROPS,
    ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
    id: 'r1',
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 400,
    height: 200,
    angle: 0,
    index: 'a0',
    html: '<p>Label</p>',
};

const onExit = mock(() => {});
const onCanvasPress = mock(() => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    onExit.mockClear();
    onCanvasPress.mockClear();
});

async function render() {
    const rendered = await renderInDocument(
        createElement(
            'div',
            { onPointerDown: onCanvasPress },
            createElement(RichTextInPlaceEditor, { element: shape, onChange: () => {}, onExit }),
        ),
    );
    unmount = rendered.unmount;
    const box = rendered.container.firstElementChild?.firstElementChild;
    const text: (HTMLElement & { editor?: Editor }) | null = rendered.container.querySelector('.ProseMirror');
    if (!(box instanceof HTMLElement) || !text?.editor) throw new Error('the editor did not mount');
    return { box, text, editor: text.editor, canvas: rendered.container };
}

const button = (name: string) => document.querySelector<HTMLElement>(`button[aria-label="${name}"]`);

async function renderWithToolbar() {
    const rendered = await render();
    // The menu waits a quarter second to show a selection; its own message shows it now.
    await act(async () => {
        rendered.editor.chain().focus().selectAll().setMeta(LIGHT_EDITOR_BUBBLE_MENU, 'show').run();
    });
    return rendered;
}

async function press(target: Element): Promise<boolean> {
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => {
        target.dispatchEvent(event);
    });
    return event.defaultPrevented;
}

test('a press in the shape away from its text keeps the focus in the text', async () => {
    const { box, text } = await render();
    text.blur();
    expect(await press(box)).toBe(true);
    expect(document.activeElement).toBe(text);
    const caret = document.getSelection();
    expect([caret?.anchorNode?.textContent, caret?.anchorOffset, caret?.isCollapsed]).toEqual(['Label', 5, true]);
});

// The scene around it takes none, so without this a click in the text would reach the canvas.
test('the editor takes the pointer', async () => {
    const { box } = await render();
    expect(box.classList.contains('pointer-events-auto')).toBe(true);
});

test('a press on the text itself is left to the editor, which places the caret there', async () => {
    const { text } = await render();
    expect(await press(text)).toBe(false);
});

test('the toolbar is drawn outside the canvas, whose zoom would shrink it, and a press on it keeps the session', async () => {
    const { canvas, editor } = await renderWithToolbar();
    const bold = button('Bold');
    if (!bold) throw new Error('the toolbar did not show');
    expect(canvas.contains(bold)).toBe(false);
    await press(bold);
    await act(async () => {
        bold.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
        bold.click();
    });
    expect(editor.getHTML()).toBe('<p><strong>Label</strong></p>');
    expect(onCanvasPress).not.toHaveBeenCalled();
});

test('the toolbar goes when the focus leaves the text, such as to a field of the panel, also after a press on it', async () => {
    await renderWithToolbar();
    await act(async () => {
        button('Bold')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        button('Bold')?.click();
    });
    expect(button('Bold')).not.toBeNull();
    const field = document.body.appendChild(document.createElement('input'));
    await act(async () => field.focus());
    field.remove();
    expect(button('Bold')).toBeNull();
});

test('Escape in the link field closes only that field, and Escape in the text ends the session', async () => {
    const { text } = await renderWithToolbar();
    await act(async () => button('Link')?.click());
    const pressEscape = (target: Element | null) =>
        act(async () => {
            target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
    await pressEscape(document.querySelector('input[aria-label="Link URL"]'));
    expect(document.querySelector('input[aria-label="Link URL"]')).toBeNull();
    expect(onExit).not.toHaveBeenCalled();
    await pressEscape(text);
    expect(onExit).toHaveBeenCalledTimes(1);
});
