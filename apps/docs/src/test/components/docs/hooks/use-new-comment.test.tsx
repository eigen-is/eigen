import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { Editor } = await import('@tiptap/react');
const { getDocExtensions } = await import('@workspace/lib/docs/eigendoc');
const { useNewComment } = await import('../../../../components/docs/hooks/use-new-comment');

const cells = '<table><tr><td>A</td><td></td></tr><tr><td>C</td><td>D</td></tr></table>';

test.each<[string, string, (editor: InstanceType<typeof Editor>) => void, string]>([
    ['a lone space', '<p>two words</p>', (editor) => editor.commands.setTextSelection({ from: 4, to: 5 }), ''],
    [
        'cells selected up to the last',
        cells,
        (editor) => editor.commands.setCellSelection({ anchorCell: 2, headCell: 18 }),
        'A C D',
    ],
    [
        'more text than a title takes',
        `<table><tr><td>${'a'.repeat(80)}</td><td>${'b'.repeat(80)}</td></tr></table>`,
        (editor) => editor.commands.setCellSelection({ anchorCell: 2, headCell: 86 }),
        `${'a'.repeat(80)} ${'b'.repeat(19)}`,
    ],
])('Add comment on %s opens the dialog with its text as the title', async (_, content, select, title) => {
    const editor = new Editor({ extensions: getDocExtensions(), content });
    let newComment: ReturnType<typeof useNewComment> | undefined;
    function Host() {
        newComment = useNewComment(editor, async () => undefined);
        return null;
    }
    const { unmount } = await renderInDocument(createElement(Host));
    expect(newComment?.quote).toBeNull();

    select(editor);
    await act(async () => newComment?.start());
    expect(newComment?.quote).toBe(title);

    await unmount();
    editor.destroy();
});
