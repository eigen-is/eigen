// The active set counts a card anchored by the mark on text and one anchored by a node's attribute. It reads as not
// ready until the first walk ran, so no card reads deleted before it, and stays the same set while the cards do.
import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { Editor } = await import('@tiptap/react');
const { getDocExtensions } = await import('@workspace/lib/docs/eigendoc');
const { useActiveComments } = await import('../../../../components/docs/hooks/use-active-comments');

const docWithCards = () =>
    new Editor({
        extensions: getDocExtensions(),
        content: {
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'marked', marks: [{ type: 'comment', attrs: { cardId: 'on-text' } }] },
                        { type: 'equation', attrs: { commentCardId: 'on-node' } },
                        { type: 'text', text: ' plain' },
                    ],
                },
            ],
        },
    });

// Each render's result, and a wait past the walk that follows the editor's last change.
async function renderActiveComments(editor: InstanceType<typeof Editor>) {
    const seen: ReturnType<typeof useActiveComments>[] = [];
    function Host() {
        seen.push(useActiveComments(editor));
        return null;
    }
    const { unmount } = await renderInDocument(createElement(Host));
    return { seen, unmount, walk: () => act(() => new Promise((resolve) => setTimeout(resolve, 250))) };
}

test('the first walk finds the cards on marks and on nodes, and then the set is ready', async () => {
    const editor = docWithCards();
    const { seen, walk, unmount } = await renderActiveComments(editor);
    expect(seen).toEqual([{ ids: new Set(), ready: false }]);

    await walk();
    expect(seen.at(-1)).toEqual({ ids: new Set(['on-text', 'on-node']), ready: true });

    await unmount();
    editor.destroy();
});

test('an edit that leaves the cards as they are gives no new set, and a moved or deleted anchor does', async () => {
    const editor = docWithCards();
    const { seen, walk, unmount } = await renderActiveComments(editor);
    await walk();
    const renders = seen.length;

    editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' and more');
    await walk();
    expect(seen).toHaveLength(renders);

    const { tr } = editor.state;
    const equation = tr.doc.slice(7, 8).content;
    editor.view.dispatch(tr.delete(7, 8).insert(1, equation));
    await walk();
    expect([...(seen.at(-1)?.ids ?? [])]).toEqual(['on-node', 'on-text']);

    editor.commands.deleteRange({ from: 2, to: 8 });
    await walk();
    expect(seen.at(-1)?.ids).toEqual(new Set(['on-node']));

    await unmount();
    editor.destroy();
});
