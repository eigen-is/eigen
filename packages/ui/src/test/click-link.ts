// Clicks a link in a TipTap editor as ProseMirror hands the mouse's release to its plugins. happy-dom lays nothing out, so
// the position under the pointer is given, as a number of letters into the link.
import type { Editor } from '@tiptap/core';

export async function clickLink(editor: Editor, href: string, init: MouseEventInit = {}, letters = 1): Promise<void> {
    const { act } = await import('react');
    const { view } = editor;
    const link = view.dom.querySelector(`a[href="${href}"]`);
    if (!link) throw new Error(`no link to ${href}`);
    const release = new MouseEvent('mouseup', { bubbles: true, ...init });
    link.dispatchEvent(release);
    await act(
        async () =>
            void view.someProp('handleClick', (handle) => handle(view, view.posAtDOM(link, 0) + letters, release)),
    );
}
