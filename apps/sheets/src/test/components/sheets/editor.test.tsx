// The sheet editor's side of a comment. The grid's hover report drives the hover card, and a card opened from it or
// from a cell opens its thread where the pointer already is. Comments open in one column in the workbook's right slot:
// the list at ?panel= and a wider thread at ?chat=, which a list row opens after a jump to its first
// cell. The column takes the place of the rules panel and of the image and chart panel while it is open; on a phone it
// covers the workbook, which never remounts. The find bar keeps clear of the slot. The grid, the rules panel and the find
// bar's provider render as probes that keep their props, since they are tested where they live; the column and its
// lifecycle are the real ones.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { CommentHoverTarget } from '@workspace/lib/types/comments';
import type { DocCommentSearch } from '@workspace/lib/types/doc-search';
import { newMediaName } from '@workspace/lib/validation';
import type { RuleKind } from '@workspace/sheet';
import type { Book } from '@workspace/sheet/engine';
import { drivePath } from '@workspace/ui/test/drive-path';
import { field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { LAYOUT } from '@workspace/ui/test/layout-value';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ReactElement, ReactNode } from 'react';
import { cellsOf } from '../../../../../../packages/sheet/src/engine/book/handle';
import { Workbook } from '../../../../../../packages/sheet/src/engine/book/workbook';
import { documentOf } from '../../../../../../packages/sheet/src/test/document';

installHappyDom();

const Y = await import('yjs');
const { act, createElement, useEffect, useState } = await import('react');
const router = await import('@tanstack/react-router');
const { QueryClientProvider } = await import('@tanstack/react-query');

type GridProps = {
    ref: { current: unknown };
    allowEdit: boolean;
    toolbarLeftItems: ReactElement<{ canWrite: boolean }>;
    toolbarRightItems: ReactNode;
    rightSlot: ReactNode;
    onChange: (book: Book, shown: string) => void;
    hooks: {
        onCommentHover: (target: CommentHoverTarget | null) => void;
        commentCardHeld?: { current: boolean };
        onActiveObjectChange: (item: FloatingRecordItem | null) => void;
        commentLifecycle: { setOpenCardId: (cardId: string | null) => void };
        getCommentInfo: (row: number, column: number) => { card: unknown } | null;
        onAddComment: (row: number, column: number) => void;
        onPasteImageFile?: (file: File) => Promise<void>;
        onPasteEigenImages?: (items: EigenClipboardImageItem[]) => void;
        onOpenRules?: (kind: RuleKind) => void;
    };
};
type UploadOptions = { onProgress?: (percent: number) => void; signal?: AbortSignal };
type RulesPanelProps = { kind: RuleKind; onKindChange: (kind: RuleKind | null) => void; hidden: boolean };
type HoverCardProps = { onOpenCard: (cardId: string) => void } & Record<string, unknown>;
type SearchProps = { commentSearch?: DocCommentSearch; rightSlot?: 'panel' | 'detail'; children?: ReactNode };

const seen: {
    grid?: GridProps;
    drop?: (files: readonly File[]) => void;
    dropArmed?: boolean;
    canReplace?: boolean;
    searched?: Book | null;
    dialogs?: { canWrite: boolean; onDelete: (cardId: string) => void };
    hoverCard?: HoverCardProps;
    toggleComments?: () => void;
    toggleActivity?: () => void;
    search?: SearchProps;
    rules?: RulesPanelProps;
} = {};
// The grid's mounts, so a remount shows, and the cell jumps and focus calls it took.
let mounts = 0;
const calls: unknown[] = [];
const workbook = {
    book: () => book,
    revealSearchMatch: (cell: unknown) => calls.push(['reveal', cell]),
    focusGrid: () => calls.push(['focus grid']),
    // A grid that takes no anchor, as while an undo waits.
    anchorComment: () => {
        calls.push(['anchor']);
        return false;
    },
    unanchorComment: (cardId: string) => calls.push(['unanchor', cardId]),
    insertImages: (images: { mediaName: string }[]) => {
        calls.push(['insert images', images.map((i) => i.mediaName)]);
        if (landing === 'throws') throw new Error('The grid broke');
        return landing;
    },
};
// The upload a test settles, with the file the drive stored or null for a failed one, and the signal it was sent with.
let settleUpload: (stored: { name: string } | null) => void = () => {};
let uploadSignal: AbortSignal | undefined;
let uploadedAs: string | undefined;
// Whether the grid takes an insert, and what each upload's chip in the corner was told, in order, with its cancel.
let landing: boolean | 'throws' = true;
const chips: { name: string; told: unknown[]; cancel?: () => void }[] = [];
const hover = {
    target: null,
    report: mock(),
    enterCard: mock(),
    leaveCard: mock(),
    dismiss: mock(),
    held: { current: false },
};
let doc = new Y.Doc();
const sheet = {
    stored: documentOf(undefined).stored,
    synced: true,
    offline: false,
    loaded: true,
    storageUnavailable: false,
    storageGone: false,
    unsyncedEdits: false,
    docRef: { current: doc },
    provider: null,
};
const session = { user: { id: 'u1'.padEnd(32, '0'), email: 'me@test.eigen.is', name: 'Me' } };

// Copies, because mock.module rewrites a loaded module's exports in place.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realComments = { ...(await import('@workspace/lib/comments')) };
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realSheet = { ...(await import('@workspace/sheet')) };
const realLayout = { ...(await import('@workspace/ui/components/layout/app')) };
const realToolbar = { ...(await import('@workspace/ui/components/layout/toolbar')) };
const realDropOverlay = { ...(await import('@workspace/ui/components/file-drop-overlay')) };
const realUiComments = { ...(await import('@workspace/ui/components/comments')) };
const realThread = { ...(await import('@workspace/ui/components/comments/comment-thread')) };
const realSearch = { ...(await import('@workspace/ui/components/search/doc-search-provider')) };
const realDropTarget = { ...(await import('@workspace/ui/hooks/use-file-drop-target')) };
const realUploads = { ...(await import('@workspace/ui/components/upload-provider')) };
const realUseSheet = { ...(await import('../../../components/sheets/hooks/use-sheet')) };
const realPresence = { ...(await import('../../../components/sheets/hooks/use-presence')) };
const realSearchController = { ...(await import('../../../components/sheets/hooks/use-search-controller')) };

const Children = ({ children }: { children?: ReactNode }) => children;
const Nothing = () => null;
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
mock.module('@workspace/lib/comments', () => ({ ...realComments, useCommentHover: () => hover }));
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useCopyToMediaFolder: () => ({ mutateAsync: () => {} }),
    useUploadFile: () => ({
        mutateAsync: ({ file, onProgress, signal }: { file: File } & UploadOptions) =>
            new Promise((resolve, reject) => {
                uploadedAs = file.name;
                onProgress?.(50);
                uploadSignal = signal;
                signal?.addEventListener('abort', () => reject(signal.reason));
                settleUpload = (stored) => (stored ? resolve(stored) : reject(new Error('Upload failed')));
            }),
    }),
}));
mock.module('@workspace/ui/components/upload-provider', () => ({
    ...realUploads,
    useUpload: () => ({
        createUpload: (name: string, cancel?: () => void) => {
            const chip = { name, told: [] as unknown[], cancel };
            chips.push(chip);
            return {
                updateProgress: (percent: number) => chip.told.push(percent),
                complete: () => chip.told.push('done'),
                error: (message?: string) => chip.told.push(['failed', message]),
            };
        },
    }),
}));
function Grid(props: GridProps) {
    seen.grid = props;
    props.ref.current = workbook;
    useEffect(() => {
        mounts++;
    }, []);
    return createElement(
        'div',
        { 'data-testid': 'grid' },
        props.toolbarRightItems,
        createElement('div', { 'data-testid': 'slot' }, props.rightSlot),
    );
}
// Its number is the mount's, so a panel that remounted, and lost its draft, shows another.
let panelMounts = 0;
function RulesProbe(props: RulesPanelProps) {
    const [mount] = useState(() => ++panelMounts);
    seen.rules = props;
    return createElement('div', { 'data-testid': 'rules', hidden: props.hidden }, `${props.kind} ${mount}`);
}
mock.module('@workspace/sheet', () => ({ ...realSheet, Workbook: Grid, RulesPanel: RulesProbe }));
mock.module('@workspace/ui/components/layout/app', () => ({
    ...realLayout,
    CollabDocumentGate: Children,
    UnsyncedEditsGuard: Nothing,
}));
mock.module('@workspace/ui/components/layout/toolbar', () => ({
    ...realToolbar,
    DocumentShareCluster: (props: { onToggleComments: () => void; onToggleActivity: () => void }) => {
        seen.toggleComments = props.onToggleComments;
        seen.toggleActivity = props.onToggleActivity;
        return null;
    },
}));
mock.module('@workspace/ui/components/file-drop-overlay', () => ({ ...realDropOverlay, FileDropOverlay: Nothing }));
mock.module('@workspace/ui/components/comments', () => ({
    ...realUiComments,
    CommentHoverCard: (props: HoverCardProps) => {
        seen.hoverCard = props;
        return null;
    },
    CommentLifecycleDialogs: (props: NonNullable<typeof seen.dialogs>) => {
        seen.dialogs = props;
        return null;
    },
}));
// The thread's chat room fetches; only what the column hands it is under test here.
mock.module('@workspace/ui/components/comments/comment-thread', () => ({
    CommentThread: (props: { chatName: string }) => createElement('div', { 'data-testid': 'thread' }, props.chatName),
}));
mock.module('@workspace/ui/components/search/doc-search-provider', () => ({
    ...realSearch,
    DocSearchProvider: (props: SearchProps) => {
        seen.search = props;
        return props.children;
    },
}));
mock.module('@workspace/ui/hooks/use-file-drop-target', () => ({
    ...realDropTarget,
    useFileDropTarget: (onFiles: (files: readonly File[]) => void, armed: boolean) => {
        seen.drop = onFiles;
        seen.dropArmed = armed;
        return { targetProps: {}, isDragging: false };
    },
}));
mock.module('../../../components/sheets/hooks/use-sheet', () => ({ useSheet: () => sheet }));
mock.module('../../../components/sheets/hooks/use-presence', () => ({ usePresence: () => () => {} }));
mock.module('../../../components/sheets/hooks/use-search-controller', () => ({
    useSheetSearchController: (_workbook: unknown, searched: Book | null, canReplace: boolean) => {
        seen.canReplace = canReplace;
        seen.searched = searched;
        return null;
    },
}));
// Every request hangs, so the comment rows and the chat folder are what the test sets.
const hang = Object.assign(() => new Promise<Response>(() => {}), { preconnect: fetch.preconnect });
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(hang);
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/comments', () => realComments);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/sheet', () => realSheet);
    mock.module('@workspace/ui/components/layout/app', () => realLayout);
    mock.module('@workspace/ui/components/layout/toolbar', () => realToolbar);
    mock.module('@workspace/ui/components/file-drop-overlay', () => realDropOverlay);
    mock.module('@workspace/ui/components/comments', () => realUiComments);
    mock.module('@workspace/ui/components/comments/comment-thread', () => realThread);
    mock.module('@workspace/ui/components/search/doc-search-provider', () => realSearch);
    mock.module('@workspace/ui/hooks/use-file-drop-target', () => realDropTarget);
    mock.module('@workspace/ui/components/upload-provider', () => realUploads);
    mock.module('../../../components/sheets/hooks/use-sheet', () => realUseSheet);
    mock.module('../../../components/sheets/hooks/use-presence', () => realPresence);
    mock.module('../../../components/sheets/hooks/use-search-controller', () => realSearchController);
    fetchSpy.mockRestore();
});

const { commentKeys } = await import('@workspace/lib/chat');
const { driveKeys, MediaResolverProvider } = await import('@workspace/lib/drive');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { eigenDocEditorValidateSearch } = await import('@workspace/ui/components/drive');
const { LayoutContext } = await import('@workspace/ui/components/layout/app/layout-context');
const { SheetEditor } = await import('../../../components/sheets/editor');

const path = drivePath({
    id: 'x1',
    ownerId: 'owner-1',
    mountId: 'm1',
    name: 'Book.eigensheet',
    mimeType: 'application/eigensheet',
});

// The card sits on the second tab, which is not the open one.
const FIRST_CELL = { sheetId: 's2', r: 1, c: 1 };
const tab = (id: string, name: string, order: string, comment: Record<string, { row: number; column: number }>) => ({
    id,
    fields: { name, order },
    cells: [],
    looks: [],
    bands: [0, 0],
    rows: [],
    columns: [],
    records: { comment },
});
function bookWith(comment: Record<string, { row: number; column: number }>): Book {
    const held = new Workbook({
        g: 0,
        now: 0,
        seed: 0,
        computed: false,
        formulas: [],
        sheets: [tab('s1', 'One', 'a0', {}), tab('s2', 'Two', 'a1', comment)],
    });
    return cellsOf(held, held.engine);
}
const book = bookWith({ c1: { row: 1, column: 1 } });
const image: FloatingRecordItem = {
    kind: 'image',
    id: 'i1',
    object: { mediaName: 'a.png', x: 0, y: 0, width: 10, height: 10, index: 'a0' },
};

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    fetchSpy.mockImplementation(hang);
    calls.length = 0;
    chips.length = 0;
    uploadSignal = undefined;
    uploadedAs = undefined;
    landing = true;
    mounts = 0;
    panelMounts = 0;
    hover.report.mockClear();
    doc = new Y.Doc();
    sheet.docRef.current = doc;
    const card = new Y.Map<unknown>();
    card.set('title', 'One');
    card.set('description', '');
    card.set('chatName', 'chat-1.eigenchat');
    doc.getMap('comments').set('c1', card);
});

let history = router.createMemoryHistory();
const search = () => new URLSearchParams(history.location.search);
const historyIndex = () => history.location.state.__TSR_index;
// Gives the person write access, or takes it away, as a changed share does.
let setCanWrite: (canWrite: boolean) => void = () => {};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

// The editor under a route that reads the editor search, as the sheet route does. Rows null leave the comment index
// unanswered.
async function renderEditor(
    entries = ['/'],
    {
        isMobile = false,
        isTablet = false,
        rows = [] as CommentEntry[] | null,
        mediaFolderId = null as string | null,
        canWrite = true,
    } = {},
) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    if (rows) queryClient.setQueryData(commentKeys.list('owner-1', 'm1', 'x1'), rows);
    queryClient.setQueryData(driveKeys.effectiveMembers('owner-1', 'm1', 'x1'), []);
    queryClient.setQueryData(driveKeys.folder('owner-1', 'm1', 'chats'), [
        drivePath({ id: 'chat-a', ownerId: 'owner-1', mountId: 'm1', name: 'chat-1.eigenchat', mimeType: 'x' }),
    ]);
    function Page() {
        const [writes, setWrites] = useState(canWrite);
        setCanWrite = setWrites;
        return createElement(SheetEditor, {
            path,
            canWrite: writes,
            mediaFolderId,
            chatFolderId: 'chats',
            onAccessDialogOpen: () => {},
        });
    }
    const root = router.createRootRoute({ component: router.Outlet });
    const page = router.createRoute({
        getParentRoute: () => root,
        path: '/',
        validateSearch: eigenDocEditorValidateSearch,
        component: Page,
    });
    history = router.createMemoryHistory({ initialEntries: entries });
    const memory = router.createRouter({ routeTree: root.addChildren([page]), history });
    await memory.load();
    const layout = { ...LAYOUT, isMobile, isTablet };
    ({ unmount } = await renderInDocument(
        createElement(
            LayoutContext.Provider,
            { value: layout },
            createElement(
                QueryClientProvider,
                { client: queryClient },
                createElement(MediaResolverProvider, {
                    ownerId: 'owner-1',
                    mountId: 'm1',
                    mediaFolderId: null,
                    chatFolderId: 'chats',
                    children: createElement(
                        PreviewProvider,
                        null,
                        createElement(router.RouterProvider, { router: memory }),
                    ),
                }),
            ),
        ),
    ));
    const { grid } = seen;
    if (!grid) throw new Error('the editor did not render');
    await act(async () => grid.onChange(book, 's1'));
    await settle();
    return grid;
}

const column = () => document.querySelector<HTMLElement>('[data-slot="detail-column"] > div');
// The width class the column carries: the list's or a thread's.
const columnRole = () => ['app-panel', 'app-detail'].find((role) => column()?.classList.contains(role));
const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-slot="detail-column"] button')].find(
        (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    );
const listRow = () =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="detail-column"] .cursor-pointer')].find((tile) =>
        tile.textContent?.includes('One'),
    );
const threadShown = () => document.querySelector('[data-testid="thread"]')?.textContent;
const propertiesTitle = () =>
    [...document.querySelectorAll('.eigen-toolbar-title')].find((title) => title.textContent === 'Image');
const rulesPanel = () => document.querySelector<HTMLElement>('[data-testid="rules"]') ?? undefined;
const openRules = () => run(() => seen.grid?.hooks.onOpenRules?.('conditionalFormat'));
const inSlot = (element: Element | undefined) => element?.closest('[data-testid="slot"]') != null;
const gridHidden = () => document.querySelector('[data-testid="grid"]')?.closest('.hidden') != null;
const click = async (element: HTMLElement | null | undefined) => {
    if (!element) throw new Error('nothing to click');
    await act(async () => element.click());
    await settle();
};
const run = async (action: (() => void) | undefined) => {
    await act(async () => action?.());
    await settle();
};

test('Add comment writes no card and stays open with what was typed when the grid takes no anchor', async () => {
    const grid = await renderEditor();
    await run(() => grid.hooks.onAddComment(1, 1));
    await type('Title', 'Mine');
    // The chat folder's listing, then the new thread.
    const thread = { ...path, id: 'chat-b', name: 'chat-2.eigenchat' };
    fetchSpy.mockImplementation(
        Object.assign(
            async (input: RequestInfo | URL) =>
                Response.json(String(input).endsWith('/create/chat') ? thread : [thread]),
            { preconnect: fetch.preconnect },
        ),
    );
    await click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Add comment'));
    expect(calls).toEqual([['anchor']]);
    expect(field('Title')).toHaveProperty('value', 'Mine');
    expect([...doc.getMap('comments').keys()]).toEqual(['c1']);
});

test('a report from the grid shows the hover card on that cell, and none hides it', async () => {
    const grid = await renderEditor();
    const rect = new DOMRect(10, 20, 74, 20);
    grid.hooks.onCommentHover({ cardId: 'c1', rect });
    expect(hover.report).toHaveBeenLastCalledWith({ cardId: 'c1', rect });
    grid.hooks.onCommentHover(null);
    expect(hover.report).toHaveBeenLastCalledWith(null);
});

test("the grid reads the hover card's hold, so a cell on the way to the card opens no other card", async () => {
    const grid = await renderEditor();
    expect(grid.hooks.commentCardHeld).toBe(hover.held);
});

test('the hover card floats beside the cell and reads the cards the column reads', async () => {
    await renderEditor();
    expect(seen.hoverCard).toMatchObject({ hover, side: 'right' });
    expect(Object.keys((seen.hoverCard?.cards as object) ?? {})).toEqual(['c1']);
});

test.each([
    ['the hover card', () => seen.hoverCard?.onOpenCard('c1')],
    ["a cell's comment marker", () => seen.grid?.hooks.commentLifecycle.setOpenCardId('c1')],
])('a click on %s opens the thread at its width in the slot and moves nothing', async (_, open) => {
    await renderEditor();
    await run(open);
    expect(search().get('chat')).toBe('chat-1.eigenchat');
    expect(columnRole()).toBe('app-panel');
    expect(threadShown()).toBe('chat-1.eigenchat');
    expect(calls).toEqual([]);
});

test.each([
    ['Comments', 'comments', () => seen.toggleComments],
    ['Activity', 'activity', () => seen.toggleActivity],
])(
    "the toolbar's %s pushes ?panel=%s and opens its list in the slot; X and Esc close it",
    async (title, panel, toggle) => {
        await renderEditor();
        await run(toggle());
        expect(search().get('panel')).toBe(panel);
        expect(historyIndex()).toBe(1);
        expect(columnRole()).toBe('app-panel');
        expect(column()?.querySelector('.eigen-toolbar-title')?.textContent).toBe(title);
        expect(inSlot(column() ?? undefined)).toBe(true);
        await click(button('Close'));
        expect(search().get('panel')).toBeNull();
        expect(historyIndex()).toBe(0);
        expect(column()).toBeNull();

        await run(toggle());
        await act(async () => {
            document.body.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            );
        });
        await settle();
        expect(search().get('panel')).toBeNull();
        expect(column()).toBeNull();
    },
);

// The thread's reply box takes the focus on a click, so the jump leaves the focus where it is.
test("a list row jumps to the card's first cell and opens its thread, and ‹ Comments goes back", async () => {
    await renderEditor(['/', '/?panel=comments']);
    expect(listRow()?.textContent).toContain('Two · One');
    await click(listRow());
    expect(calls).toEqual([['reveal', FIRST_CELL]]);
    expect(search().get('chat')).toBe('chat-1.eigenchat');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-panel');
    await click(button('Comments'));
    expect(search().get('chat')).toBeNull();
    expect(search().get('panel')).toBe('comments');
    expect(columnRole()).toBe('app-panel');
});

test('a ?chat= landing opens the thread at its width and jumps to its cell', async () => {
    await renderEditor(['/?chat=chat-1.eigenchat']);
    expect(columnRole()).toBe('app-panel');
    expect(threadShown()).toBe('chat-1.eigenchat');
    expect(calls).toEqual([['reveal', FIRST_CELL]]);
});

test("a deleted comment's ?chat= opens it as deleted", async () => {
    doc.getMap('comments').delete('c1');
    const row: CommentEntry = {
        chatName: 'chat-1.eigenchat',
        status: 'open',
        resolvedBy: null,
        resolvedAt: null,
        lastAuthor: null,
        lastActivityAt: null,
        messageCount: 0,
        createdAt: new Date('2026-11-01T09:00:00Z'),
        assignee: null,
        title: 'Gone',
    };
    await renderEditor(['/?chat=chat-1.eigenchat'], { rows: [row] });
    expect(search().get('chat')).toBe('chat-1.eigenchat');
    expect(columnRole()).toBe('app-panel');
    expect(column()?.textContent).toContain('This comment was deleted');
});

test("the shared delete question takes the card's id out of the grid", async () => {
    await renderEditor();
    await run(() => seen.dialogs?.onDelete('c2'));
    expect(calls).toEqual([['unanchor', 'c2']]);
});

test('a ?chat= that names no comment lands on the list by replace', async () => {
    await renderEditor(['/', '/?chat=unknown.eigenchat']);
    expect(search().get('chat')).toBeNull();
    expect(search().get('panel')).toBe('comments');
    expect(historyIndex()).toBe(1);
    expect(columnRole()).toBe('app-panel');
});

test('a palette hit in comments opens its thread from a closed column, jumps to the cell and writes ?chat=', async () => {
    await renderEditor();
    expect(seen.search?.commentSearch?.docKey).toBe('owner-1:m1:x1');
    await run(() => seen.search?.commentSearch?.reveal('chat-1.eigenchat'));
    expect(search().get('chat')).toBe('chat-1.eigenchat');
    expect(columnRole()).toBe('app-panel');
    expect(calls).toEqual([['reveal', FIRST_CELL]]);
});

test.each([
    ['a desktop', false],
    ['a phone', true],
])('on %s the workbook stays mounted through the list, a thread, back and close', async (_, isMobile) => {
    await renderEditor(['/'], { isMobile });
    await run(seen.toggleComments);
    // On a phone the column covers the workbook, which is hidden, not unmounted; on a desktop it is in the slot.
    expect(gridHidden()).toBe(isMobile);
    expect(inSlot(column() ?? undefined)).toBe(!isMobile);
    await click(listRow());
    expect(threadShown()).toBe('chat-1.eigenchat');
    await click(button('Comments'));
    await click(button(isMobile ? 'Comments' : 'Close'));
    expect(column()).toBeNull();
    expect(gridHidden()).toBe(false);
    expect(mounts).toBe(1);
});

test("a selected image's panel shows in the slot and yields to the column while it is open", async () => {
    const grid = await renderEditor();
    await run(() => grid.hooks.onActiveObjectChange(image));
    expect(propertiesTitle()).toBeDefined();
    expect(inSlot(propertiesTitle())).toBe(true);
    await run(seen.toggleComments);
    expect(propertiesTitle()).toBeUndefined();
    expect(columnRole()).toBe('app-panel');
    await click(button('Close'));
    expect(propertiesTitle()).toBeDefined();
});

test('a phone shows no image panel', async () => {
    const grid = await renderEditor(['/'], { isMobile: true });
    await run(() => grid.hooks.onActiveObjectChange(image));
    expect(propertiesTitle()).toBeUndefined();
});

test.each([
    ['a desktop', false],
    ['a phone', true],
])('on %s the menu opens the rules panel in the slot, and the panel closes itself', async (_, isMobile) => {
    await renderEditor(['/'], { isMobile });
    expect(rulesPanel()).toBeUndefined();
    await openRules();
    expect(rulesPanel()?.textContent).toBe('conditionalFormat 1');
    expect(rulesPanel()?.hidden).toBe(false);
    expect(inSlot(rulesPanel())).toBe(true);
    await run(() => seen.rules?.onKindChange(null));
    expect(rulesPanel()).toBeUndefined();
});

test('the rules panel stays mounted but hidden under the comments, and shows again once they close', async () => {
    await renderEditor();
    await openRules();
    await run(seen.toggleComments);
    expect(columnRole()).toBe('app-panel');
    expect(rulesPanel()?.hidden).toBe(true);
    await click(button('Close'));
    expect(rulesPanel()?.hidden).toBe(false);
    expect(rulesPanel()?.textContent).toBe('conditionalFormat 1');
});

test('the menu closes open comments, so the rules panel it opens is seen', async () => {
    await renderEditor(['/', '/?panel=comments']);
    await openRules();
    expect(columnRole()).toBeUndefined();
    expect(search().get('panel')).toBeNull();
    expect(rulesPanel()?.hidden).toBe(false);
});

test('the rules panel comes before a selected image, whose panel shows once it closes', async () => {
    const grid = await renderEditor();
    await run(() => grid.hooks.onActiveObjectChange(image));
    await openRules();
    expect(propertiesTitle()).toBeUndefined();
    await run(() => seen.rules?.onKindChange(null));
    expect(propertiesTitle()).toBeDefined();
});

test('a person who loses write access loses the rules panel, and it stays closed when the access is back', async () => {
    await renderEditor();
    await openRules();
    await run(() => setCanWrite(false));
    expect(rulesPanel()).toBeUndefined();
    expect(seen.grid?.hooks).not.toHaveProperty('onOpenRules');
    await run(() => setCanWrite(true));
    expect(rulesPanel()).toBeUndefined();
    expect(seen.grid?.hooks).toHaveProperty('onOpenRules');
});

test("the find bar's inset follows the slot: none empty, the panel's or the list's width, a tablet's thread's", async () => {
    const grid = await renderEditor(['/'], { isTablet: true });
    expect(seen.search?.rightSlot).toBeUndefined();
    await run(() => grid.hooks.onActiveObjectChange(image));
    expect(seen.search?.rightSlot).toBe('panel');
    await run(() => grid.hooks.onActiveObjectChange(null));
    await openRules();
    expect(seen.search?.rightSlot).toBe('panel');
    await run(() => seen.rules?.onKindChange(null));
    expect(seen.search?.rightSlot).toBeUndefined();
    await run(seen.toggleComments);
    expect(seen.search?.rightSlot).toBe('panel');
    await click(listRow());
    expect(seen.search?.rightSlot).toBe('detail');
    await click(button('Close'));
    expect(seen.search?.rightSlot).toBeUndefined();
});

test('on a phone the find bar spans the screen', async () => {
    await renderEditor(['/'], { isMobile: true });
    await openRules();
    expect(seen.search?.rightSlot).toBeUndefined();
    await run(seen.toggleComments);
    expect(seen.search?.rightSlot).toBeUndefined();
});

// Each render of the editor hands the grid new props, so the same props are no render.
test('a new version of the book reaches the find bar and renders the editor only when a comment moved', async () => {
    const grid = await renderEditor();
    const props = seen.grid;
    const edited = bookWith({ c1: { row: 1, column: 1 } });
    await run(() => grid.onChange(edited, 's1'));
    expect(seen.searched === edited).toBe(true);
    expect(seen.grid === props).toBe(true);

    await run(() => grid.onChange(bookWith({ c1: { row: 4, column: 0 } }), 's1'));
    expect(seen.grid === props).toBe(false);
    await run(seen.toggleComments);
    await click(listRow());
    expect(calls).toEqual([['reveal', { sheetId: 's2', r: 4, c: 0 }]]);
});

// The grid asks for the card on a cell of the open tab, which the host finds in the book.
test("the grid's comment lookup reads the open tab's cell in the book", async () => {
    const grid = await renderEditor();
    expect(grid.hooks.getCommentInfo(1, 1)).toBeNull();
    await act(async () => grid.onChange(book, 's2'));
    expect(seen.grid?.hooks.getCommentInfo(1, 1)?.card).toMatchObject({ id: 'c1', chatName: 'chat-1.eigenchat' });
    expect(seen.grid?.hooks.getCommentInfo(0, 0)).toBeNull();
});

// The grid writes images, charts, comment anchors and replace, so a writer's drop, paste, comment, panel and replace are
// armed.
test("a writer's grid edits, and what uploads or writes images and comments for it is armed, and replace", async () => {
    const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
    expect(grid.allowEdit).toBe(true);
    for (const hook of ['onInsertImage', 'onPasteEigenImages', 'onPasteImageFile', 'onPasteSvgFile', 'onAddComment']) {
        expect(grid.hooks).toHaveProperty(hook);
    }
    expect(seen.dropArmed).toBe(true);
    expect(seen.canReplace).toBe(true);
    expect(grid.toolbarLeftItems.props.canWrite).toBe(true);
    expect(seen.dialogs?.canWrite).toBe(true);
    await run(() => grid.hooks.onActiveObjectChange(image));
    const fields = [...document.querySelectorAll<HTMLInputElement>('[data-testid="slot"] input')];
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every((field) => !field.disabled)).toBe(true);
});

// The sheet never holds a name that is not yet a file, so the upload shows in its chip until it settles.
test('a pasted image shows its upload in a chip and goes in once it settles, under the stored name; a failed upload inserts nothing', async () => {
    Object.defineProperty(globalThis, 'createImageBitmap', {
        configurable: true,
        value: async () => ({ width: 40, height: 30, close: () => {} }),
    });
    const insert = spyOn(workbook, 'insertImages');
    try {
        const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
        const inserted = () => calls.filter((call) => Array.isArray(call) && call[0] === 'insert images');
        const file = new File(['x'], 'cat.png', { type: 'image/png' });
        const pasted = grid.hooks.onPasteImageFile?.(file);
        await settle();
        expect(inserted()).toEqual([]);
        expect(chips).toMatchObject([{ name: 'cat.png', told: [50] }]);
        settleUpload({ name: 'cat-1.png' });
        await act(async () => pasted);
        expect(inserted()).toEqual([['insert images', ['cat-1.png']]]);
        expect(insert.mock.calls[0][0]).toMatchObject([{ width: 40, height: 30 }]);
        expect(chips[0]?.told).toEqual([50, 'done']);
        const failed = grid.hooks.onPasteImageFile?.(file);
        await settle();
        settleUpload(null);
        await act(async () => failed);
        expect(inserted()).toHaveLength(1);
        expect(chips[1]?.told).toEqual([50, ['failed', undefined]]);
    } finally {
        insert.mockRestore();
        Reflect.deleteProperty(globalThis, 'createImageBitmap');
    }
});

test('a dropped file that is no image is not uploaded', async () => {
    await renderEditor(['/'], { mediaFolderId: 'media-1' });
    await run(() => seen.drop?.([new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' })]));
    expect(uploadedAs).toBeUndefined();
    expect(chips).toEqual([]);
});

// A grid that takes no edit when the upload settles, as while a sort waits or the document loads again.
test('an uploaded image the grid refuses says in its chip that it was not added', async () => {
    Object.defineProperty(globalThis, 'createImageBitmap', {
        configurable: true,
        value: async () => ({ width: 40, height: 30, close: () => {} }),
    });
    try {
        const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
        landing = false;
        const pasted = grid.hooks.onPasteImageFile?.(new File(['x'], 'cat.png', { type: 'image/png' }));
        await settle();
        settleUpload({ name: 'cat-1.png' });
        await act(async () => pasted);
        expect(chips[0]?.told).toEqual([50, ['failed', 'Not added to the sheet']]);
    } finally {
        Reflect.deleteProperty(globalThis, 'createImageBitmap');
    }
});

test('an image the grid throws on, dropped with nothing awaiting it, still fails its chip', async () => {
    Object.defineProperty(globalThis, 'createImageBitmap', {
        configurable: true,
        value: async () => ({ width: 40, height: 30, close: () => {} }),
    });
    try {
        await renderEditor(['/'], { mediaFolderId: 'media-1' });
        landing = 'throws';
        await run(() => seen.drop?.([new File(['x'], 'cat.png', { type: 'image/png' })]));
        settleUpload({ name: 'cat-1.png' });
        await settle();
        expect(chips[0]?.told).toEqual([50, ['failed', 'Not added to the sheet']]);
    } finally {
        Reflect.deleteProperty(globalThis, 'createImageBitmap');
    }
});

test("the chip's cancel aborts the upload, and nothing goes in", async () => {
    Object.defineProperty(globalThis, 'createImageBitmap', {
        configurable: true,
        value: async () => ({ width: 40, height: 30, close: () => {} }),
    });
    try {
        const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
        const pasted = grid.hooks.onPasteImageFile?.(new File(['x'], 'cat.png', { type: 'image/png' }));
        await settle();
        await act(async () => chips[0]?.cancel?.());
        expect(uploadSignal?.aborted).toBe(true);
        settleUpload({ name: 'cat-1.png' });
        await act(async () => pasted);
        expect(calls).toEqual([]);
    } finally {
        Reflect.deleteProperty(globalThis, 'createImageBitmap');
    }
});

test("a viewer's grid edits nothing and arms no drop, image hook or replace", async () => {
    const grid = await renderEditor(['/'], { mediaFolderId: 'media-1', canWrite: false });
    expect(grid.allowEdit).toBe(false);
    expect(seen.dropArmed).toBe(false);
    expect(seen.canReplace).toBe(false);
    expect(grid.toolbarLeftItems.props.canWrite).toBe(false);
    for (const hook of ['onInsertImage', 'onPasteEigenImages', 'onPasteImageFile', 'onPasteSvgFile']) {
        expect(grid.hooks).not.toHaveProperty(hook);
    }
});

// An image of this sheet's media folder goes in under its own name; one from elsewhere is first copied (a fetch that
// never answers here), and a name a stored image can't hold is dropped, so no batch the readers refuse is written.
test("the pasted images of this sheet's own media go in as one insert, and the others wait for their copy", async () => {
    const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
    const item = (mediaName: string, sourceParentId: string): EigenClipboardImageItem => ({
        type: 'image',
        mediaName,
        sourcePathId: `of-${mediaName}`,
        sourceParentId,
        sourceOwnerId: 'owner-1',
        sourceMountId: 'm1',
        width: 40,
        height: 30,
    });
    await run(() =>
        grid.hooks.onPasteEigenImages?.([
            item('a.png', 'media-1'),
            item('../secret.png', 'media-1'),
            item(`${'x'.repeat(300)}.png`, 'media-1'),
            item('far.png', 'media-2'),
            item('b.png', 'media-1'),
        ]),
    );
    expect(calls).toEqual([['insert images', ['a.png', 'b.png']]]);
    const downloads = fetchSpy.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/of-'));
    expect(downloads).toEqual([expect.stringContaining('/of-far.png/')]);
    calls.length = 0;
    await run(() => grid.hooks.onPasteEigenImages?.([item('c.png', 'media-1')]));
    expect(calls).toEqual([['insert images', ['c.png']]]);
});

// The server numbers a taken name after its mark, and a download then keeps the mark.
test("a picture pasted from another document is stored under the person's own name, and one that fails does not go in", async () => {
    fetchSpy.mockImplementation(
        Object.assign(async () => new Response(new Blob(['png'])), { preconnect: fetch.preconnect }),
    );
    const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
    const source = { sourcePathId: 'p1', sourceParentId: 'media-2', sourceOwnerId: 'owner-1', sourceMountId: 'm1' };
    const mediaName = newMediaName('photo.png');
    const paste = async () => {
        uploadedAs = undefined;
        const item: EigenClipboardImageItem = { type: 'image', mediaName, ...source, width: 40, height: 30 };
        await run(() => grid.hooks.onPasteEigenImages?.([item]));
        await waitUntil(() => uploadedAs !== undefined, 'the upload');
    };
    await paste();
    expect(uploadedAs).toBe('photo.png');
    await act(async () => settleUpload({ name: 'photo (1).png' }));
    expect(calls).toContainEqual(['insert images', ['photo (1).png']]);

    await paste();
    calls.length = 0;
    await act(async () => settleUpload(null));
    expect(calls).toEqual([]);
});

test('a pasted image takes its crop and its flips into the sheet', async () => {
    const grid = await renderEditor(['/'], { mediaFolderId: 'media-1' });
    const insert = spyOn(workbook, 'insertImages');
    const item: EigenClipboardImageItem = {
        type: 'image',
        mediaName: 'a.png',
        sourcePathId: 'p1',
        sourceParentId: 'media-1',
        sourceOwnerId: 'owner-1',
        sourceMountId: 'm1',
        width: 40,
        height: 30,
        crop: '0.1 0 0.25 0',
        flipH: true,
    };
    await run(() => grid.hooks.onPasteEigenImages?.([item]));
    expect(insert.mock.calls[0][0]).toMatchObject([{ mediaName: 'a.png', crop: '0.1 0 0.25 0', flipH: true }]);
    insert.mockRestore();
});
