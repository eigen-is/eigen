// A picture that uploads slowly, seen from every tab that has the doc open: the one that uploads it, a colleague's, and
// one that opens the doc halfway. Only the tab that inserted it writes it to the doc, once, and the others draw it when
// their listing of the media folder holds it. A failed upload takes the picture out of the doc again.
import { afterAll, afterEach, expect, jest, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { answerUploads } from '@workspace/ui/test/answered-upload';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { useQueryClient } = await import('@tanstack/react-query');
const { EditorContent } = await import('@tiptap/react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { handleDriveSSEvent, MediaResolverProvider } = await import('@workspace/lib/drive');
const { DRIVE_MIME_DOC } = await import('@workspace/lib/types/drive');
const { SSEventType } = await import('@workspace/lib/types/sse');
const { newMediaName } = await import('@workspace/lib/validation');
const { drivePath } = await import('@workspace/ui/test/drive-path');
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { useDocEditor } = await import('../../../components/docs/doc-editor');
const { useDocMedia } = await import('../../../components/docs/doc-media');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { linkedDocs } = await import('../../fixtures/doc-editor');

type QueryClient = import('@tanstack/react-query').QueryClient;
type YDoc = ReturnType<typeof linkedDocs>['mine'];
type Editor = ReturnType<typeof useDocEditor>;

const path = drivePath({ name: 'Letter', mimeType: DRIVE_MIME_DOC });
const picture = new File(['png'], 'photo.png', { type: 'image/png' });

const uploads = answerUploads(path);
// The media folder lists what has landed.
let listings = 0;
const fetched = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
        async (url: unknown) => {
            if (!String(url instanceof Request ? url.url : url).includes('/folder/media')) return Response.json(null);
            listings++;
            return Response.json(uploads.stored);
        },
        { preconnect: fetch.preconnect },
    ),
);
afterAll(() => fetched.mockRestore());
afterEach(() => {
    jest.useRealTimers();
});

// The doc's page in a tab of its own, with the editor and the media paths it uploads through.
async function openTab(yDoc: YDoc) {
    const undoManager = createDocUndoManager(yDoc);
    const target = { undoManager, cardIds: () => new Set<string>() };
    const shown: { editor?: Editor; media?: ReturnType<typeof useDocMedia>; queryClient?: QueryClient } = {};
    function Page() {
        const media = useDocMedia(path);
        const editor = useDocEditor({ media, yDoc, provider: null, editable: true, target });
        Object.assign(shown, { editor, media, queryClient: useQueryClient() });
        return createElement(EditorContent, { editor });
    }
    const { container } = await renderInDocument(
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
    const { editor, media, queryClient } = shown;
    if (!editor || !media || !queryClient) throw new Error('no page');
    // What each picture on the page draws, in order: its URL, a loader, or that it is missing.
    const drawn = () =>
        [...container.querySelectorAll('.figure')].map((figure) => {
            const src = figure.querySelector('img')?.getAttribute('src');
            return src ?? (figure.querySelector('[aria-label="Image not found"]') ? 'missing' : 'loader');
        });
    return { editor, media, queryClient, drawn };
}

const GONE = { type: 'paragraph', content: [{ type: 'figure', attrs: { mediaName: 'gone.png' } }] };

// The event the server sends everyone with the doc's media folder when a file lands in it. A burst is per viewer, so
// each tab is another's.
const tellLanded = ({ queryClient }: Awaited<ReturnType<typeof openTab>>) =>
    handleDriveSSEvent(
        {
            type: SSEventType.DRIVE_FILE_UPLOADED,
            path: {
                ownerId: path.ownerId,
                mountId: path.mountId,
                id: 'landed',
                parentId: 'media',
                mimeType: 'image/png',
            },
        },
        queryClient,
        crypto.randomUUID(),
    );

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

test('a picture on its way draws a loader in the other tabs, and itself once it lands, with no write after the insert', async () => {
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const colleague = await openTab(theirs);
    // A name that never was a picture's, which reads as missing from the same listing the new one is looked up in.
    await act(async () => {
        void uploader.media.uploadImage(() => uploader.editor, picture);
        uploader.editor.commands.insertContentAt(0, GONE);
    });
    const lateOpener = await openTab(theirs);
    const others = [colleague, lateOpener];
    await waitUntil(() => others.every((tab) => tab.drawn().includes('missing')), 'the missing look of the other name');
    expect(others.map((tab) => tab.drawn())).toEqual([
        ['missing', 'loader'],
        ['missing', 'loader'],
    ]);
    expect(uploader.drawn()).toEqual(['missing', expect.stringMatching(/^blob:/)]);

    const writes = [countWrites(mine), countWrites(theirs)];
    await act(async () => uploads.land());
    for (const tab of others) tellLanded(tab);
    const preview = expect.stringContaining('/preview');
    await waitUntil(() => others.every((tab) => !tab.drawn().includes('loader')), 'the picture');
    expect([uploader, ...others].map((tab) => tab.drawn())).toEqual([
        ['missing', preview],
        ['missing', preview],
        ['missing', preview],
    ]);
    expect(writes.map((count) => count())).toEqual([0, 0]);
});

// Lets time pass on the fake clock, and then what it started, such as a refetch, come in.
const nextTurn = setImmediate;
async function pass(ms: number) {
    await act(async () => void jest.advanceTimersByTime(ms));
    for (let turn = 0; turn < 5; turn++)
        await act(async () => {
            await new Promise((resolve) => nextTurn(resolve));
            jest.advanceTimersByTime(1);
        });
}

// As a visitor's, which has no event stream. The other picture on the page never comes, and nobody waits for it.
test('a tab that hears of no upload asks every half minute until the picture is there, and then no more', async () => {
    jest.useFakeTimers();
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const visitor = await openTab(theirs);
    await act(async () => {
        void uploader.media.uploadImage(() => uploader.editor, picture);
        uploader.editor.commands.insertContentAt(0, GONE);
    });
    await pass(0);
    await act(async () => uploads.land());
    await pass(0);
    expect(visitor.drawn()).toEqual(['missing', 'loader']);

    await pass(30_000);
    expect(visitor.drawn()).toEqual(['missing', expect.stringContaining('/preview')]);
    const asked = listings;
    await pass(5 * 60_000);
    expect(listings).toBe(asked);
});

test('a picture that landed before the doc told of it takes one look, and no more', async () => {
    jest.useFakeTimers();
    const visitor = await openTab(linkedDocs().theirs);
    await pass(0);
    const name = newMediaName('photo.png');
    uploads.stored.push({ ...path, id: 'early', name, parentId: 'media', mimeType: 'image/png' });
    await act(
        async () => void visitor.editor.commands.insertContentAt(0, { type: 'figure', attrs: { mediaName: name } }),
    );
    await pass(0);
    expect(visitor.drawn()).toEqual([expect.stringContaining('/preview')]);
    const asked = listings;
    await pass(5 * 60_000);
    expect(listings).toBe(asked);
});

test('a picture whose tab closed during the upload is missing after an hour, and no tab asks for it any more', async () => {
    jest.useFakeTimers();
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const colleague = await openTab(theirs);
    await act(async () => void uploader.media.uploadImage(() => uploader.editor, picture));
    await pass(59 * 60_000);
    expect(colleague.drawn()).toEqual(['loader']);
    await pass(60_000);
    const asked = listings;
    await pass(5 * 60_000);
    expect(listings).toBe(asked);
    const lateOpener = await openTab(theirs);
    await pass(0);
    expect(lateOpener.drawn()).toEqual(['missing']);
});

test('a failed upload takes the picture and its copy out of both docs', async () => {
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const colleague = await openTab(theirs);
    await act(async () => void uploader.media.uploadImage(() => uploader.editor, picture));
    const [name] = figureNames(uploader.editor);
    const copy = { type: 'paragraph', content: [{ type: 'figure', attrs: { mediaName: name } }] };
    await act(async () => void colleague.editor.commands.insertContentAt(0, [GONE, copy]));
    expect(figureNames(uploader.editor)).toEqual(['gone.png', name, name]);

    await act(async () => uploads.fail());
    await waitUntil(() => figureNames(uploader.editor).length < 3, 'the picture to go');
    expect([uploader, colleague].map(({ editor }) => figureNames(editor))).toEqual([['gone.png'], ['gone.png']]);
});
