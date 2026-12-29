// The File menu takes the host's own rows above Move to trash: Slides adds Page setup, Vector adds nothing. Only the
// deck brings slides in from a file, so its File menu alone holds Import…. The Edit menu acts on the canvas's selection
// as Google Slides' does, and keeps the tools, which below the compact breakpoint no button reaches.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';
import { clickRow, menuRows, openSubmenu, rowLabel } from '../../menu-rows';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// A signed-in editor: a visitor without a login is offered no Drive rows.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const user = { id: 'owner100000000000000000000000000', email: 'me@test.eigen.is', name: 'Me' };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user, isAuthenticated: true, isLoading: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement } = await import('react');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { AuthProvider } = await import('@workspace/lib/auth');
const { DRIVE_MIME_SLIDES, DRIVE_MIME_VECTOR } = await import('@workspace/lib/types/drive');
const { drivePath } = await import('../../drive-path');
const { CommandPaletteProvider } = await import(
    '../../../components/layout/app/command-palette/command-palette-provider'
);
const { DropdownMenuItem } = await import('../../../components/dropdown-menu');
const { DocSearchProvider } = await import('../../../components/search/doc-search-provider');
const { CanvasToolbar } = await import('../../../components/vector/canvas-toolbar');

let unmount = async () => {};
afterEach(() => unmount());

async function render(props: Partial<Parameters<typeof CanvasToolbar>[0]> = {}) {
    const toolbar = createElement(CanvasToolbar, {
        path: drivePath({ name: 'Deck', mimeType: DRIVE_MIME_SLIDES }),
        canWrite: true,
        canEdit: true,
        offline: false,
        storageUnavailable: false,
        undoManager: null,
        tool: 'select',
        setTool: () => {},
        selectedIds: [],
        textEditing: false,
        toolLocked: false,
        setToolLocked: () => {},
        canvasRef: { current: null },
        onAccessDialogOpen: () => {},
        onToggleComments: () => {},
        commentsOpen: false,
        assignedCommentCount: 0,
        onToggleActivity: () => {},
        activityOpen: false,
        createType: 'slides',
        ...props,
    });
    const controller = { search: () => [], highlightAll: () => {}, reveal: () => {} };
    const router = createRouter({
        routeTree: createRootRoute({
            component: () =>
                createElement(
                    AuthProvider,
                    null,
                    createElement(
                        CommandPaletteProvider,
                        null,
                        createElement(DocSearchProvider, { controller, children: toolbar }),
                    ),
                ),
        }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(createElement(RouterProvider, { router })));
}

async function openMenu(label: string) {
    const trigger = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find(
        (button) => button.textContent === label,
    );
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
}

const openFileMenu = () => openMenu('File');

const fileMenuItems = () =>
    [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((item) => item.textContent?.trim());

test("a host's file items sit in the File menu, above Move to trash", async () => {
    await render({ fileItems: createElement(DropdownMenuItem, null, 'Page setup…') });
    await openFileMenu();
    expect(fileMenuItems().slice(-2)).toEqual(['Page setup…', 'Move to trash']);
});

test("the deck's File menu makes New slides, and its dialog says the same", async () => {
    await render();
    await openFileMenu();
    const create = document.querySelector<HTMLElement>('[role="menu"] [role="menuitem"]');
    expect(create?.textContent?.trim()).toBe('New slides');
    await act(async () => create?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('New slides');
    expect(dialog?.querySelector('label')?.textContent).toBe('Slides name');
});

test('a host with no file items, as Vector, has no Page setup', async () => {
    await render();
    await openFileMenu();
    expect(fileMenuItems()).toContain('Move to trash');
    expect(fileMenuItems()).not.toContain('Page setup…');
});

test("the deck's File menu imports, under the one label every editor's has", async () => {
    await render({ onImport: () => {} });
    await openFileMenu();
    expect(fileMenuItems()).toContain('Import…');
});

test("the drawing's File menu has no import", async () => {
    await render({
        path: drivePath({ name: 'Sketch', mimeType: DRIVE_MIME_VECTOR }),
        createType: 'vector',
    });
    await openFileMenu();
    expect(fileMenuItems()).toContain('Move to trash');
    expect(fileMenuItems().some((item) => item?.startsWith('Import'))).toBe(false);
});

// A canvas handle that does nothing but log the clipboard rows it is asked for.
function handle(log: string[] = []) {
    return {
        insertFiles: () => {},
        liveViewport: () => ({ viewport: { zoom: 1, scrollX: 0, scrollY: 0 }, extent: { width: 0, height: 0 } }),
        showViewport: () => {},
        insertDrivePaths: async () => {},
        insertChart: () => {},
        centerOn: () => {},
        downloadDrawing: () => {},
        cut: () => log.push('cut'),
        copy: () => log.push('copy'),
        paste: () => log.push('paste'),
        selectAll: () => log.push('selectAll'),
        duplicate: () => log.push('duplicate'),
        delete: () => log.push('delete'),
    };
}

const menuItem = (label: string) =>
    [...document.querySelectorAll('[role="menuitem"]')].find((item) => rowLabel(item) === label);
const disabledRows = () =>
    [...document.querySelectorAll('[role="menu"] [role="menuitem"][data-disabled]')].map(rowLabel);

test("an editor's Edit menu puts the clipboard rows above the tools", async () => {
    await render({ selectedIds: ['shape-1'] });
    await openMenu('Edit');
    expect(menuRows()).toEqual([
        'Undo',
        'Redo',
        '—',
        'Cut',
        'Copy',
        'Paste',
        '—',
        'Select all',
        'Duplicate',
        'Delete',
        '—',
        'Select',
        'Eraser',
        'Keep selected tool',
        '—',
        'Find',
    ]);
    expect(disabledRows()).toEqual(['Undo', 'Redo']);
});

test('each row of the Edit menu leads with an icon, and the tool lock has its check behind its shortcut', async () => {
    await render({ toolLocked: true });
    await openMenu('Edit');
    const rows = [...document.querySelectorAll('[role="menu"] :is([role="menuitem"], [role="menuitemcheckbox"])')];
    const withoutIcon = rows.filter((row) => row.firstElementChild?.tagName.toLowerCase() !== 'svg').map(rowLabel);
    expect(withoutIcon).toEqual([]);
    const lock = document.querySelector('[role="menuitemcheckbox"]');
    expect(
        [...(lock?.children ?? [])].slice(1).map((part) => part.textContent || !!part.querySelector('.lucide-check')),
    ).toEqual(['Q', true]);
});

test('with nothing selected only Paste of the clipboard rows stays enabled', async () => {
    await render();
    await openMenu('Edit');
    expect(disabledRows()).toEqual(['Undo', 'Redo', 'Cut', 'Copy', 'Duplicate', 'Delete']);
});

// The canvas's keys stand down while a text box is edited, so a pick here can't cut or delete the box under the caret.
test('while text is edited, every clipboard row greys, as the keys stand down', async () => {
    await render({ selectedIds: ['shape-1'], textEditing: true });
    await openMenu('Edit');
    expect(disabledRows()).toEqual(['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all', 'Duplicate', 'Delete']);
});

test('a viewer, who selects nothing on the canvas, keeps only Find', async () => {
    await render({ canEdit: false });
    await openMenu('Edit');
    expect(menuRows()).toEqual(['Find']);
});

test("an Edit row runs the canvas's own action", async () => {
    const log: string[] = [];
    await render({ selectedIds: ['shape-1'], canvasRef: { current: handle(log) } });
    for (const label of ['Cut', 'Copy', 'Paste', 'Select all', 'Duplicate', 'Delete']) {
        await openMenu('Edit');
        await act(async () => {
            menuItem(label)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    }
    expect(log).toEqual(['cut', 'copy', 'paste', 'selectAll', 'duplicate', 'delete']);
});

// Slides and Vector share this menu.
test('Insert › Chart lists Combo with its icon after Area, and a pick places one', async () => {
    const inserted: string[] = [];
    await render({ canvasRef: { current: { ...handle(), insertChart: (preset) => inserted.push(preset) } } });
    await openMenu('Insert');
    await openSubmenu('Chart');
    const rows = [
        ...([...document.querySelectorAll('[role="menu"]')].at(-1)?.querySelectorAll('[role="menuitem"]') ?? []),
    ];
    expect(rows.map(rowLabel)).toEqual(['Bar', 'Column', 'Line', 'Area', 'Combo', 'Pie']);
    expect(rows[4].querySelector('svg.lucide-chart-no-axes-combined')).not.toBeNull();
    await clickRow('Combo');
    expect(inserted).toEqual(['combo']);
});

// A canvas card anchors to one element, so Insert › Comment, last after a separator as in Google's, takes one.
test('Insert ends with Comment, which raises a card on the one selected element', async () => {
    const commented: string[] = [];
    await render({ selectedIds: ['shape-1'], onAddComment: (id) => commented.push(id) });
    await openMenu('Insert');
    expect(menuRows().slice(-2)).toEqual(['—', 'Comment']);
    await act(async () => {
        menuItem('Comment')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(commented).toEqual(['shape-1']);
});

test.each([[[]], [['shape-1', 'shape-2']]])('Insert › Comment is greyed with %p selected', async (selectedIds) => {
    await render({ selectedIds, onAddComment: () => {} });
    await openMenu('Insert');
    expect(disabledRows()).toEqual(['Comment']);
});

test('a user who cannot comment has no Insert › Comment', async () => {
    await render({ selectedIds: ['shape-1'] });
    await openMenu('Insert');
    expect(menuRows()).not.toContain('Comment');
});

async function openDownloads(): Promise<(string | undefined)[]> {
    await openFileMenu();
    await act(async () => {
        menuItem('Download')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const submenu = [...document.querySelectorAll('[role="menu"]')].at(-1);
    return [...(submenu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent?.trim());
}

// The browser lays the drawing's text out as the canvas does, so its SVG is the canvas's own, never the server's.
test("the drawing's File › Download › SVG is the canvas's own image of the whole drawing", async () => {
    let downloads = 0;
    await render({
        path: drivePath({ name: 'Sketch.eigenvector', mimeType: DRIVE_MIME_VECTOR }),
        createType: 'vector',
        canvasRef: {
            current: {
                ...handle(),
                downloadDrawing: () => {
                    downloads += 1;
                },
            },
        },
    });
    expect(await openDownloads()).toEqual(['SVG image (.svg)', 'PDF (.pdf)']);
    await act(async () => {
        menuItem('SVG image (.svg)')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(downloads).toBe(1);
});

test("a deck's File › Download is the export route's formats alone", async () => {
    await render();
    expect(await openDownloads()).toEqual([
        'Microsoft PowerPoint (.pptx)',
        'OpenDocument Presentation (.odp)',
        'PDF (.pdf)',
        'Web page (.html)',
    ]);
});
