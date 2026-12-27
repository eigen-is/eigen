import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { Editor } = await import('@tiptap/react');
const { getDocExtensions } = await import('@workspace/lib/docs/eigendoc');
const { useNewComment } = await import('../../../../components/docs/hooks/use-new-comment');

test('Add comment on a lone space opens the dialog, with no title yet', async () => {
    const editor = new Editor({ extensions: getDocExtensions(), content: '<p>two words</p>' });
    let newComment: ReturnType<typeof useNewComment> | undefined;
    function Host() {
        newComment = useNewComment(editor, async () => undefined);
        return null;
    }
    const { unmount } = await renderInDocument(createElement(Host));
    expect(newComment?.quote).toBeNull();

    editor.commands.setTextSelection({ from: 4, to: 5 });
    await act(async () => newComment?.start());
    expect(newComment?.quote).toBe('');

    await unmount();
    editor.destroy();
});
