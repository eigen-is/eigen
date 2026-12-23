// Crop, Flip and Reset image on a sheet's image, from its menu and the panel's Image section, and crop mode's ways in
// and out, its drags and its arrow keys, on a mounted Workbook. Each edit is one batch and one undo step.
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { driveKeys, MediaResolverProvider } from '@workspace/lib/drive';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows } from '@workspace/ui/test/menu-rows';
import type { ReactNode } from 'react';
import { workbookOf } from '../../book';
import { documentOf } from '../../document';

const window = installHappyDom();

const { act, createRef, useContext } = await import('react');
const { createRoot } = await import('react-dom/client');
const { LayoutContext } = await import('@workspace/ui/components/layout/app');
const { ImagePanelSection, Workbook } = await import('../../../components');
type WorkbookInstance = import('../../../components').WorkbookInstance;

// happy-dom has no pointer capture, and loads no picture: the source of cat.png is 400 × 100.
Object.defineProperty(window.HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => {} });
class LoadedImage {
    public onload = () => {};
    // An SVG with no size of its own reports 0.
    public static width = 400;
    public static loads = true;
    public naturalWidth = LoadedImage.width;
    public naturalHeight = 100;
    public set src(_: string) {
        if (LoadedImage.loads) queueMicrotask(() => this.onload());
    }
}
const realImage = Object.getOwnPropertyDescriptor(window, 'Image');
Object.defineProperty(window, 'Image', { configurable: true, writable: true, value: LoadedImage });
afterAll(() => {
    if (realImage) Object.defineProperty(window, 'Image', realImage);
});

const PATH = drivePath({ name: 'cat.png', mimeType: 'image/png' });
// The whole picture is 400 × 100 around the frame, from 100 left of it to 100 right of it.
const image: ImageRecord = {
    index: 'a0',
    mediaName: 'cat.png',
    x: 120,
    y: 30,
    width: 200,
    height: 100,
    crop: '0.25 0 0.25 0',
};
const chart: ChartRecord = {
    index: 'a1',
    x: 600,
    y: 30,
    width: 300,
    height: 200,
    ...newChartSpecParts(sampleChartSpec('column')),
};

function Screen({ isMobile, children }: { isMobile: boolean; children: ReactNode }) {
    const layout = useContext(LayoutContext);
    return <LayoutContext.Provider value={{ ...layout, isMobile }}>{children}</LayoutContext.Provider>;
}

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    LoadedImage.width = 400;
    LoadedImage.loads = true;
});

async function mount(record: Partial<ImageRecord> = {}, { allowEdit = true, isMobile = false } = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const before = { ...image, ...record };
    const doc = documentOf(
        encodeBook(
            workbookOf(
                { id: 's1', cells: { A1: 'x' }, records: { image: { i1: before }, chart: { c1: chart } } },
                { id: 's2', cells: { A1: 'y' } },
            ).content(),
        ),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
    queryClient.setQueryData(driveKeys.folder(PATH.ownerId, PATH.mountId, 'media'), [PATH]);
    const render = (phone: boolean) =>
        act(async () =>
            root.render(
                <QueryClientProvider client={queryClient}>
                    <MediaResolverProvider
                        ownerId={PATH.ownerId}
                        mountId={PATH.mountId}
                        mediaFolderId="media"
                        chatFolderId={null}
                    >
                        <Screen isMobile={phone}>
                            <Workbook
                                ref={workbook}
                                stored={doc.stored}
                                allowEdit={allowEdit}
                                rightSlot={<ImagePanelSection />}
                                hooks={{}}
                            />
                        </Screen>
                    </MediaResolverProvider>
                </QueryClientProvider>,
            ),
        );
    await render(isMobile);
    unmount = async () => {
        await act(async () => root.unmount());
        container.remove();
        // A menu that closed or unmounted hands the focus back on a 0 ms timer, which would land in the next test.
        await new Promise((resolve) => setTimeout(resolve, 0));
        unmount = async () => {};
    };
    const content = (id = 'i1') => {
        const el = container.querySelector(`[data-floating-id="${id}"]`)?.firstElementChild;
        if (!(el instanceof HTMLElement)) throw new Error(`no ${id}`);
        return el;
    };
    const batches = () => doc.log.map((text): Batch => JSON.parse(text ?? ''));
    return {
        before,
        content,
        batches,
        container,
        overlay: () => container.querySelector('[data-crop-overlay]'),
        handle: (name: string) => container.querySelectorAll('.eigen-crop-handle')[HANDLES.indexOf(name)],
        record: () => workbook.current?.book().sheet('s1')?.records('image').get('i1'),
        undo: () => act(async () => workbook.current?.undo()),
        peer: (ops: Batch['ops']) =>
            act(async () => {
                doc.peers(doc.log.length, { g: 0, now: 45_000, seed: 1, ops });
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }),
        cellEditor: () => container.querySelector('.sheet-cell-input')?.parentElement?.parentElement?.style.opacity,
        toPhone: () => render(true),
        select: () => press(content()),
        open: async () => {
            await press(content());
            await doubleClick(content());
        },
    };
}

const HANDLES = ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e'];
const pointer = (type: string, target: EventTarget | null, clientX = 0, clientY = 0, init: PointerEventInit = {}) =>
    act(async () => {
        target?.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX, clientY, ...init }),
        );
    });
const mouse = (type: string, target: EventTarget | null, init: MouseEventInit = {}) =>
    act(async () => {
        target?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    });
async function press(target: EventTarget) {
    await pointer('pointerdown', target);
    await pointer('pointerup', target);
    await mouse('click', target);
}
const doubleClick = (target: EventTarget | null) => mouse('dblclick', target);
async function drag(target: Element | null, dx: number, dy: number, drop = true) {
    await pointer('pointerdown', target);
    await pointer('pointermove', document, dx, dy);
    if (drop) await pointer('pointerup', document, dx, dy);
}
// At what has the focus, as the browser sends a key.
const key = (name: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
        (document.activeElement ?? document.body).dispatchEvent(event);
    });
const panelButton = (name: string) =>
    [...document.querySelectorAll('button')].find(
        (button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name,
    );
// A click on a button takes the focus there.
const clickPanel = (name: string) =>
    act(async () => {
        panelButton(name)?.focus();
        panelButton(name)?.click();
    });

type Grid = Awaited<ReturnType<typeof mount>>;
const DOORS: { door: string; run: (grid: Grid, label: string) => Promise<unknown> }[] = [
    {
        door: 'the menu',
        run: async ({ content }, label) => {
            await mouse('contextmenu', content());
            await clickRow(label);
        },
    },
    {
        door: 'the panel',
        run: async ({ select }, label) => {
            await select();
            await clickPanel(label);
        },
    },
];

describe.each(DOORS)('from $door', ({ run }) => {
    test.each<[string, Partial<ImageRecord>]>([
        ['Flip horizontally', { flipH: 1, angle: 330 }],
        ['Flip vertically', { flipV: 1, angle: 330 }],
        ['Reset image', { crop: undefined, y: 55, height: 50 }],
    ])('%s is one batch and one undo step', async (label, fields) => {
        const grid = await mount({ angle: 30 });
        await run(grid, label);
        expect(grid.record()).toEqual({ ...grid.before, ...fields });
        expect(grid.batches()).toHaveLength(1);
        await grid.undo();
        expect(grid.record()).toEqual(grid.before);
    });

    test('Crop image opens crop mode with the keys on the image, and the same row closes it', async () => {
        const grid = await mount();
        await run(grid, 'Crop image');
        expect(grid.overlay()).not.toBeNull();
        expect(panelButton('Crop image')?.getAttribute('aria-pressed')).toBe('true');
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(document.activeElement?.getAttribute('data-floating-id')).toBe('i1');
        await run({ ...grid, select: async () => {} }, 'Crop image');
        expect(grid.overlay()).toBeNull();
        expect(grid.batches()).toEqual([]);
    });
});

test('Reset image is off for an image with no crop', async () => {
    const { select } = await mount({ crop: undefined });
    await select();
    expect(panelButton('Reset image')?.disabled).toBe(true);
});

test.each([
    [
        'is still loading',
        () => {
            LoadedImage.loads = false;
        },
    ],
    [
        'has no size of its own',
        () => {
            LoadedImage.width = 0;
        },
    ],
])('Reset image is off while the picture %s', async (_, load) => {
    load();
    const { select } = await mount();
    await select();
    expect(panelButton('Reset image')?.disabled).toBe(true);
});

test('Crop image is off for an image whose file is gone, and Enter starts none', async () => {
    const { select, overlay } = await mount({ mediaName: 'gone.png' });
    await select();
    expect(panelButton('Crop image')?.disabled).toBe(true);
    await key('Enter');
    expect(overlay()).toBeNull();
});

test('a chart has no Image section and does not crop', async () => {
    const { content, overlay } = await mount();
    await press(content('c1'));
    expect(panelButton('Crop image')).toBeUndefined();
    await doubleClick(content('c1'));
    expect(overlay()).toBeNull();
});

test('a viewer gets no Image section, no rows and no crop mode', async () => {
    const { content, open, overlay } = await mount({}, { allowEdit: false });
    await open();
    await key('Enter');
    expect(overlay()).toBeNull();
    expect(panelButton('Flip horizontally')).toBeUndefined();
    await mouse('contextmenu', content());
    expect(menuRows()).toEqual(['Download original image']);
});

test('on a phone the menu flips and resets, and nothing crops', async () => {
    const { content, open, overlay } = await mount({}, { isMobile: true });
    await open();
    await key('Enter');
    expect(overlay()).toBeNull();
    await mouse('contextmenu', content());
    const rows = menuRows();
    expect(rows).not.toContain('Crop image');
    expect(rows).toContain('Flip horizontally');
    expect(rows).toContain('Reset image');
});

test('a window made as narrow as a phone ends the crop', async () => {
    const { open, overlay, toPhone } = await mount();
    await open();
    await toPhone();
    expect(overlay()).toBeNull();
});

describe('crop mode', () => {
    test('opens with a double-click or with Enter, and edits no cell', async () => {
        const { container, open, select, overlay, batches, cellEditor } = await mount();
        await open();
        expect(overlay()).not.toBeNull();
        await key('Enter');
        expect(overlay()).toBeNull();
        await select();
        await key('Enter');
        expect(overlay()).not.toBeNull();
        await mouse('mousedown', overlay());
        await doubleClick(overlay());
        await doubleClick(document.querySelector('.eigen-crop-handle'));
        await key('a');
        expect(overlay()).not.toBeNull();
        expect(cellEditor()).toBe('0');
        expect(batches()).toEqual([]);
        await doubleClick(container.querySelector('.sheet-cell-area'));
        expect(cellEditor()).toBe('1');
    });

    const WAYS_OUT: [string, (grid: Grid) => Promise<unknown>][] = [
        ['Escape', () => key('Escape')],
        [
            'a press on a cell',
            async ({ container }) => {
                await mouse('mousedown', container.querySelector('.sheet-cell-area'));
                // The press gives the cell input the focus on a 0 ms timer.
                await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
            },
        ],
        ['another selection', ({ content }) => press(content('c1'))],
        [
            'another sheet',
            async ({ container }) => {
                const tab = [...container.querySelectorAll('.app-statusbar div[tabindex="0"]')].find(
                    (el) => el.textContent?.trim() === 'Sheet2',
                );
                if (!(tab instanceof HTMLElement)) throw new Error('no Sheet2 tab');
                await mouse('mousedown', tab);
                await mouse('click', tab);
            },
        ],
        ["a peer's delete", ({ peer }) => peer([{ kind: 'record', sheet: 's1', type: 'image', id: 'i1' }])],
    ];
    test.each(WAYS_OUT)('ends with %s and keeps the crop so far', async (_, close) => {
        const grid = await mount();
        await grid.open();
        await drag(grid.overlay(), 40, 0);
        await close(grid);
        expect(grid.overlay()).toBeNull();
        if (grid.record()) expect(grid.record()?.crop).toBe('0.15 0 0.35 0');
    });

    test('Escape ends it before it lets go of the image', async () => {
        const { open, content } = await mount();
        await open();
        await key('Escape');
        expect(content().parentElement?.getAttribute('data-active')).toBe('true');
        await key('Escape');
        expect(content().parentElement?.getAttribute('data-active')).toBeNull();
    });

    test('each drop is one batch and one undo step, and undo stays in crop mode', async () => {
        const { before, open, overlay, handle, record, batches, undo } = await mount();
        await open();
        await drag(handle('e'), 60, 0);
        expect(record()).toEqual({ ...before, width: 260, crop: '0.25 0 0.1 0' });
        await drag(overlay(), 40, 0);
        expect(record()).toEqual({ ...before, width: 260, crop: '0.15 0 0.2 0' });
        expect(batches()).toHaveLength(2);
        await undo();
        expect(record()).toEqual({ ...before, width: 260, crop: '0.25 0 0.1 0' });
        await undo();
        expect(record()).toEqual(before);
        expect(overlay()).not.toBeNull();
    });

    test('a drag shows on the image before it is stored, and Escape takes back that drag only', async () => {
        const { before, open, overlay, handle, content, record } = await mount();
        await open();
        for (const target of [overlay, () => handle('e')]) {
            const drawn = content().innerHTML;
            await drag(target(), 40, 0, false);
            expect(content().innerHTML).not.toBe(drawn);
            await key('Escape');
            expect(content().innerHTML).toBe(drawn);
            await pointer('pointerup', document, 40, 0);
            expect(record()).toEqual(before);
            expect(overlay()).not.toBeNull();
        }
    });

    test('arrow keys move the picture under its frame, a run of them one undo step', async () => {
        const { before, open, record, undo } = await mount();
        await open();
        await key('ArrowRight');
        await key('ArrowRight', { shiftKey: true });
        await key('ArrowUp');
        expect(record()).toEqual({ ...before, crop: '0.235 0.01 0.265 -0.01' });
        await undo();
        expect(record()).toEqual(before);
    });

    test('a run of arrow keys ends at any other key or a press, and the next edit is its own step', async () => {
        const { before, open, overlay, record, undo } = await mount();
        await open();
        await key('ArrowRight');
        await key('x');
        await key('ArrowRight');
        await drag(overlay(), 40, 0);
        expect(record()?.crop).toBe('0.145 0 0.355 0');
        await undo();
        expect(record()?.crop).toBe('0.245 0 0.255 0');
        await undo();
        expect(record()?.crop).toBe('0.2475 0 0.2525 0');
        await undo();
        expect(record()).toEqual(before);
    });

    test('a press on the picture or a handle takes the keys back from the panel', async () => {
        const { open, overlay, handle, record } = await mount();
        await open();
        for (const target of [overlay(), handle('e')]) {
            await clickPanel('Flip horizontally');
            const crop = record()?.crop;
            await pointer('pointerdown', target);
            await pointer('pointerup', document);
            await key('ArrowRight');
            expect(record()?.crop).not.toBe(crop);
        }
    });

    test('a handle keeps the smallest side an image may have', async () => {
        const { open, handle, record } = await mount();
        await open();
        await drag(handle('e'), -300, 0);
        expect(record()?.width).toBe(20);
    });

    test("a peer's delete ends a drag without a write", async () => {
        const { open, handle, peer, record, batches } = await mount();
        await open();
        await drag(handle('e'), 20, 0, false);
        await peer([{ kind: 'record', sheet: 's1', type: 'image', id: 'i1' }]);
        await pointer('pointerup', document, 20, 0);
        expect(record()).toBeUndefined();
        expect(batches()).toHaveLength(1);
    });

    test("a right-click keeps it and opens the image's menu, and a long press there opens no cell menu", async () => {
        const { open, overlay } = await mount();
        await open();
        await pointer('pointerdown', overlay(), 0, 0, { pointerType: 'touch' });
        await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
        await pointer('pointerup', document);
        expect(document.querySelector('[role="menu"]')).toBeNull();
        await mouse('contextmenu', overlay());
        expect(menuRows()).toContain('Crop image');
        expect(overlay()).not.toBeNull();
    });

    test('Delete deletes the image', async () => {
        const { open, record } = await mount();
        await open();
        await key('Delete');
        expect(record()).toBeUndefined();
    });
});
