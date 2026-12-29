// A picture that uploads slowly, seen from every tab that has the doc open: the one that uploads it, a colleague's, and
// one that opens the doc halfway. Only the tab that inserted it writes it to the doc, once, and the others draw it when
// their listing of the media folder holds it. A failed upload takes the picture out of the doc again.
import { afterAll, afterEach, expect, jest, test } from 'bun:test';
import { answerUploads } from '@workspace/lib/test/answered-upload';
import { countWrites } from '@workspace/lib/test/count-writes';
import { linkedDocs } from '@workspace/lib/test/linked-docs';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { useQueryClient } = await import('@tanstack/react-query');
const { EditorContent } = await import('@tiptap/react');
const { AuthProvider } = await import('@workspace/lib/auth');
const { writeEigenClipboard } = await import('@workspace/lib/clipboard');
const { handleDriveSSEvent, MediaResolverProvider } = await import('@workspace/lib/drive');
const { DRIVE_MIME_DOC } = await import('@workspace/lib/types/drive');
const { SSEventType } = await import('@workspace/lib/types/sse');
const { newMediaName } = await import('@workspace/lib/validation');
const { eigenMediaHref } = await import('@workspace/lib/vector');
const { drivePath } = await import('@workspace/ui/test/drive-path');
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { useDocEditor } = await import('../../../components/docs/doc-editor');
const { useDocMedia } = await import('../../../components/docs/doc-media');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { destroyDocEditors, figureNames, mountDocEditor } = await import('../../fixtures/doc-editor');

type QueryClient = import('@tanstack/react-query').QueryClient;
type YDoc = ReturnType<typeof linkedDocs>['mine'];
type Editor = ReturnType<typeof useDocEditor>;

const path = drivePath({ name: 'Letter', mimeType: DRIVE_MIME_DOC });
const picture = new File(['png'], 'photo.png', { type: 'image/png' });

const uploads = answerUploads(path);
// Any other request is a pasted picture's download.
const fetched = uploads.answerFetch(async () => new Response(picture));
afterAll(() => fetched.mockRestore());
afterEach(() => {
    jest.useRealTimers();
    uploads.listing.fails = false;
    destroyDocEditors();
});

// The doc's page in a tab of its own, with the editor and the media paths it uploads through.
async function openTab(yDoc: YDoc) {
    const undoManager = createDocUndoManager(yDoc);
    const target = { undoManager, cardIds: () => new Set<string>() };
    const shown: { editor?: Editor; media?: ReturnType<typeof useDocMedia>; queryClient?: QueryClient } = {};
    function Page() {
        const media = useDocMedia(path, yDoc);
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
test.each([
    ['at once is there within seconds', 0, 3_000],
    ['after minutes is there within half a minute', 2 * 60_000, 30_000],
])(
    'in a tab that hears of no upload, a picture that lands %s, and then the tab asks no more',
    async (_, takes, wait) => {
        jest.useFakeTimers();
        const { mine, theirs } = linkedDocs();
        const uploader = await openTab(mine);
        const visitor = await openTab(theirs);
        await act(async () => {
            uploader.media.uploadImage(() => uploader.editor, picture);
            uploader.editor.commands.insertContentAt(0, GONE);
        });
        await pass(takes);
        await act(async () => uploads.land());
        await pass(0);
        expect(visitor.drawn()).toEqual(['missing', 'loader']);

        await pass(wait);
        expect(visitor.drawn()).toEqual(['missing', expect.stringContaining('/preview')]);
        const { asked } = uploads.listing;
        await pass(5 * 60_000);
        expect(uploads.listing.asked).toBe(asked);
    },
);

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
    const { asked } = uploads.listing;
    await pass(5 * 60_000);
    expect(uploads.listing.asked).toBe(asked);
});

test('a tab whose first look at the media folder failed draws the picture once a look succeeds', async () => {
    jest.useFakeTimers();
    uploads.listing.fails = true;
    const visitor = await openTab(linkedDocs().theirs);
    const name = newMediaName('photo.png');
    uploads.stored.push({ ...path, id: 'first', name, parentId: 'media', mimeType: 'image/png' });
    await act(
        async () => void visitor.editor.commands.insertContentAt(0, { type: 'figure', attrs: { mediaName: name } }),
    );
    // Every look asks twice, a second apart.
    for (let second = 0; second < 5; second++) await pass(1_000);
    expect(visitor.drawn()).toEqual(['loader']);

    uploads.listing.fails = false;
    await pass(3_000);
    expect(visitor.drawn()).toEqual([expect.stringContaining('/preview')]);
});

test('a picture whose tab closed during the upload stays in every tab, unwritten, is missing after an hour, and then no tab asks for it', async () => {
    jest.useFakeTimers();
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const colleague = await openTab(theirs);
    await act(async () => void uploader.media.uploadImage(() => uploader.editor, picture));
    const halfway = await openTab(theirs);
    const names = figureNames(uploader.editor.state.doc);
    expect(names).toHaveLength(1);
    const writes = [countWrites(mine), countWrites(theirs)];
    const expectUntouched = () => {
        for (const { editor } of [uploader, colleague, halfway]) expect(figureNames(editor.state.doc)).toEqual(names);
        expect(writes.map((count) => count())).toEqual([0, 0]);
    };

    await pass(61_000);
    expectUntouched();
    // After its first minute the two other tabs ask once in half a minute, not every three seconds.
    const { asked: askedBefore } = uploads.listing;
    for (let second = 0; second < 15; second += 3) await pass(3_000);
    expect(uploads.listing.asked - askedBefore).toBeLessThanOrEqual(2);
    await pass(58 * 60_000);
    expect([colleague, halfway].map((tab) => tab.drawn())).toEqual([['loader'], ['loader']]);
    await pass(60_000);
    const { asked } = uploads.listing;
    await pass(5 * 60_000);
    expect(uploads.listing.asked).toBe(asked);
    const lateOpener = await openTab(theirs);
    await pass(0);
    expect(lateOpener.drawn()).toEqual(['missing']);
    expectUntouched();
});

test('a failed upload takes the picture and its copies, one in a header too, out of both docs', async () => {
    const { mine, theirs } = linkedDocs();
    const uploader = await openTab(mine);
    const colleague = await openTab(theirs);
    await act(async () => void uploader.media.uploadImage(() => uploader.editor, picture));
    const [name] = figureNames(uploader.editor.state.doc);
    const copy = { type: 'paragraph', content: [{ type: 'figure', attrs: { mediaName: name } }] };
    await act(async () => void colleague.editor.commands.insertContentAt(0, [GONE, copy]));
    expect(figureNames(uploader.editor.state.doc)).toEqual(['gone.png', name, name]);
    const header = mountDocEditor(theirs, { field: 'header', onLeave: () => {} });
    header.commands.insertContent(copy);
    expect(figureNames(header.state.doc)).toEqual([name]);

    await act(async () => uploads.fail());
    await waitUntil(() => figureNames(uploader.editor.state.doc).length < 3, 'the picture to go');
    expect([uploader, colleague].map(({ editor }) => figureNames(editor.state.doc))).toEqual([
        ['gone.png'],
        ['gone.png'],
    ]);
    expect(figureNames(header.state.doc)).toEqual([]);
});

type Tab = Awaited<ReturnType<typeof openTab>>;

const ELSEWHERE = { sourcePathId: 'p', sourceParentId: 'elsewhere', sourceOwnerId: 'o', sourceMountId: 'm' };

function pastePicture({ editor }: Tab, sourceParentId = ELSEWHERE.sourceParentId) {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true });
    const source = { ...ELSEWHERE, sourceParentId };
    writeEigenClipboard(event, {
        version: 1,
        items: [{ type: 'image', mediaName: 'photo.png', ...source, width: 120, height: 40 }],
    });
    editor.view.dom.dispatchEvent(event);
}

const PUTS: [string, (tab: Tab) => void][] = [
    ['new', ({ media, editor }) => void media.uploadImage(() => editor, picture)],
    [
        'swapped-in',
        ({ media, editor }) => {
            editor.commands.setContent({ type: 'doc', content: [GONE] });
            editor.commands.setNodeSelection(1);
            void media.replaceImage(() => editor, picture);
        },
    ],
    ['pasted', pastePicture],
];

test.each(PUTS)(
    'a %s picture whose file is stored stays, copies too, when only the answer is lost',
    async (_how, put) => {
        const { mine, theirs } = linkedDocs();
        const uploader = await openTab(mine);
        const colleague = await openTab(theirs);
        await act(async () => put(uploader));
        const [name] = figureNames(uploader.editor.state.doc);
        const copy = { type: 'paragraph', content: [{ type: 'figure', attrs: { mediaName: name } }] };
        await act(async () => void colleague.editor.commands.insertContentAt(0, copy));

        await waitUntil(() => {
            uploads.lose();
            return uploads.stored.some((file) => file.name === name);
        }, 'the file to be stored');
        // Both draw the stored picture once the uploading tab knows what became of the file.
        await waitUntil(() => uploader.drawn().every((src) => src.includes('/preview')), 'the stored picture');
        expect(uploader.drawn()).toHaveLength(2);
        for (const { editor } of [uploader, colleague]) expect(figureNames(editor.state.doc)).toEqual([name, name]);
    },
);

test.each<[string, 'lose' | 'fail', string[]]>([
    ['is stored shows', 'lose', [expect.stringContaining('/preview')]],
    ['is not stored goes', 'fail', []],
])(
    'a picture whose upload failed stays while no listing can be read, and one that %s once a listing says so',
    async (_, answer, after) => {
        jest.useFakeTimers();
        const { mine, theirs } = linkedDocs();
        const tabs = [await openTab(mine), await openTab(theirs)];
        await pass(0);
        uploads.listing.fails = true;
        await act(async () => tabs[0].media.uploadImage(() => tabs[0].editor, picture));
        const names = figureNames(tabs[0].editor.state.doc);
        const { asked } = uploads.listing;
        await act(async () => uploads[answer]());
        // Two looks five seconds apart, and each asks twice, a second apart.
        for (const wait of [1_000, 1_000, 5_000, 1_000]) await pass(wait);
        expect(uploads.listing.asked).toBeGreaterThanOrEqual(asked + 4);
        expect(tabs.map((tab) => tab.drawn())).toEqual([[expect.stringMatching(/^blob:/)], ['loader']]);
        for (const { editor } of tabs) expect(figureNames(editor.state.doc)).toEqual(names);

        uploads.listing.fails = false;
        await pass(5_000);
        expect(tabs.map((tab) => tab.drawn())).toEqual([after, after]);
    },
);

test('a picture whose upload failed stays when no listing can be read for an hour, and then its tab asks no more', async () => {
    jest.useFakeTimers();
    const { editor, media } = await openTab(linkedDocs().mine);
    await pass(0);
    uploads.listing.fails = true;
    await act(async () => media.uploadImage(() => editor, picture));
    const names = figureNames(editor.state.doc);
    await act(async () => uploads.fail());
    // The first look and the last, which each ask twice, a second apart.
    for (const wait of [1_000, 60 * 60_000, 1_000, 1_000]) await pass(wait);
    const { asked } = uploads.listing;
    for (let look = 0; look < 3; look++) await pass(60_000);
    expect(uploads.listing.asked).toBe(asked);
    expect(names).toHaveLength(1);
    expect(figureNames(editor.state.doc)).toEqual(names);
});

test('a picture copied and pasted within one doc goes in under the name it has there', async () => {
    const tab = await openTab(linkedDocs().mine);
    await act(async () => pastePicture(tab, 'media'));
    expect(figureNames(tab.editor.state.doc)).toEqual(['photo.png']);
});

test('a file that is no picture puts nothing in the doc', async () => {
    const { editor, media } = await openTab(linkedDocs().mine);
    await act(async () => media.uploadImage(() => editor, new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })));
    expect(figureNames(editor.state.doc)).toEqual([]);
});

test('a pasted drawing goes in as a picture once the pictures it names are stored', async () => {
    const { editor, media } = await openTab(linkedDocs().mine);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><image href="${eigenMediaHref('cat.png')}"/></svg>`;
    const cat = { type: 'image' as const, mediaName: 'cat.png', ...ELSEWHERE, width: 120, height: 40 };
    await act(async () => void media.uploadSvg(() => editor, { svg, items: [cat] }));
    expect(figureNames(editor.state.doc)).toEqual([]);
    await waitUntil(() => {
        uploads.land();
        return figureNames(editor.state.doc).length > 0;
    }, 'the drawing');
    expect(uploads.stored.map((file) => file.name)).toContain('cat.png');
    expect(figureNames(editor.state.doc)).toEqual([expect.stringMatching(/~.+\.svg$/)]);
});
