// A picture that uploads slowly, seen from every tab that has the doc open: the one that uploads it, a colleague's, and
// one that opens the doc halfway. Only the tab that inserted it writes it to the doc.
import { afterAll, afterEach, expect, jest, spyOn, test } from 'bun:test';
import { answerUploads } from '@workspace/ui/test/answered-upload';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { EditorContent } = await import('@tiptap/react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { MediaResolverProvider } = await import('@workspace/lib/drive');
const { DRIVE_MIME_DOC } = await import('@workspace/lib/types/drive');
const { drivePath } = await import('@workspace/ui/test/drive-path');
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { useDocEditor } = await import('../../../components/docs/doc-editor');
const { useDocMedia } = await import('../../../components/docs/doc-media');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { linkedDocs } = await import('../../fixtures/doc-editor');

type YDoc = ReturnType<typeof linkedDocs>['mine'];
type Editor = ReturnType<typeof useDocEditor>;

const path = drivePath({ name: 'Letter', mimeType: DRIVE_MIME_DOC });
const picture = new File(['png'], 'photo.png', { type: 'image/png' });

answerUploads(path);
const fetched = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: fetch.preconnect }),
);
afterAll(() => fetched.mockRestore());
afterEach(() => {
    jest.useRealTimers();
});

// The doc's page in a tab of its own, with the editor and the media paths it uploads through.
async function openTab(yDoc: YDoc) {
    const undoManager = createDocUndoManager(yDoc);
    const target = { undoManager, cardIds: () => new Set<string>() };
    const shown: { editor?: Editor; media?: ReturnType<typeof useDocMedia> } = {};
    function Page() {
        const media = useDocMedia(path);
        const editor = useDocEditor({ media, yDoc, provider: null, editable: true, target });
        Object.assign(shown, { editor, media });
        return createElement(EditorContent, { editor });
    }
    await renderInDocument(
        createElement(
            AuthProvider,
            null,
            createElement(MediaResolverProvider, {
                ownerId: path.ownerId,
                mountId: path.mountId,
                mediaFolderId: 'media',
                chatFolderId: null,
                children: createElement(Page),
            }),
        ),
    );
    const { editor, media } = shown;
    if (!editor || !media) throw new Error('no page');
    return { editor, media };
}

function figureNames(editor: Editor): unknown[] {
    const names: unknown[] = [];
    editor.state.doc.descendants((node) => {
        if (node.type.name === 'figure') names.push(node.attrs.mediaName);
    });
    return names;
}

// Counts the updates a doc makes itself from here on, not those that come from the other one.
function countWrites(yDoc: YDoc): () => number {
    let writes = 0;
    yDoc.on('update', (_update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') writes++;
    });
    return () => writes;
}

test('a picture that uploads for over an hour stays in every tab, and only its own tab writes it', async () => {
    jest.useFakeTimers();
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const colleague = await openTab(theirs);
    const othersWrote = countWrites(theirs);
    await act(async () => void uploader.media.uploadImage(() => uploader.editor, picture));
    const lateOpener = await openTab(theirs);
    const uploaderWrote = countWrites(mine);
    const [name] = figureNames(uploader.editor);

    for (const wait of [61_000, 60 * 60_000]) {
        await act(async () => void jest.advanceTimersByTime(wait));
        expect([uploader, colleague, lateOpener].map(({ editor }) => figureNames(editor))).toEqual([
            [name],
            [name],
            [name],
        ]);
        expect([uploaderWrote(), othersWrote()]).toEqual([0, 0]);
    }
});
