// Images and charts on a mounted Workbook go through one frame: each case runs for both kinds. A click selects and
// focuses, a drag moves in one write and an arrow key by a pixel, a finger pans until a tap selects, Escape lets go, Delete
// or Backspace removes, the grips resize and rotate, the right-click menu and ⌘[ ⌘] reorder, a viewer only downloads, a press on one closes an open
// grid menu, and Cut and Copy reach the clipboard from the keys, the object's menu and Edit. Both kinds draw in one
// paint order. Each edit is one batch in the document's log and one undo step.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { readEigenClipboard } from '@workspace/lib/clipboard';
import { driveKeys, MediaResolverProvider } from '@workspace/lib/drive';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, ChartRecord, ImageRecord, RecordOp } from '@workspace/lib/sheets/ops';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { menuRows } from '@workspace/ui/test/menu-rows';
import { toast } from 'sonner';
import { workbookOf } from '../../book';
import { documentOf } from '../../document';

installHappyDom();

const { act, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { Workbook } = await import('../../../components/Workbook');
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;
type ImageInsert = Parameters<WorkbookInstance['insertImages']>[0][number];

const image: ImageRecord = { index: 'a0', mediaName: 'cat.png', x: 20, y: 30, width: 200, height: 100 };
const chart: ChartRecord = {
    index: 'a1',
    x: 400,
    y: 30,
    width: 300,
    height: 200,
    ...newChartSpecParts({
        ...sampleChartSpec('column'),
        data: {
            source: 'inline',
            categories: ['A', 'B'],
            series: [{ id: 's-1', name: 'S', values: [1, 2] }],
        },
    }),
};
const PATH = drivePath({ name: 'cat.png', mimeType: 'image/png' });

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    cleanups = [];
});

async function mount({
    allowEdit = true,
    aspectLocked = false,
    images = { i1: image },
}: {
    allowEdit?: boolean;
    aspectLocked?: boolean;
    images?: Record<string, ImageRecord>;
} = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const reported: (FloatingRecordItem | null)[] = [];
    const doc = documentOf(
        encodeBook(
            workbookOf({
                id: 's1',
                name: 'One',
                cells: { A1: 'x' },
                records: { image: images, chart: { c1: chart } },
            }).content(),
        ),
    );
    const data = { stored: doc.stored };
    // The media folder's listing already holds the image, so nothing is fetched.
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
    queryClient.setQueryData(driveKeys.folder(PATH.ownerId, PATH.mountId, 'media'), [PATH]);
    await act(async () => {
        root.render(
            <QueryClientProvider client={queryClient}>
                <MediaResolverProvider
                    ownerId={PATH.ownerId}
                    mountId={PATH.mountId}
                    mediaFolderId="media"
                    chatFolderId={null}
                >
                    <Workbook
                        ref={workbook}
                        {...data}
                        allowEdit={allowEdit}
                        aspectLocked={aspectLocked}
                        hooks={{ onActiveObjectChange: (item) => reported.push(item) }}
                    />
                </MediaResolverProvider>
            </QueryClientProvider>,
        );
    });
    cleanups.push(async () => {
        await act(async () => root.unmount());
        container.remove();
        // A menu that closed or unmounted hands the focus back on a 0 ms timer, which would land in the next test.
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const frame = (id: string) => container.querySelector<HTMLElement>(`[data-floating-id="${id}"]`);
    const content = (id: string) => {
        const el = frame(id)?.firstElementChild;
        if (!(el instanceof HTMLElement)) throw new Error(`no ${id}`);
        return el;
    };
    const order = () =>
        [...container.querySelectorAll('[data-floating-id]')].map((el) => el.getAttribute('data-floating-id'));
    const record = (id: string) => {
        const sheet = workbook.current?.book().sheet('s1');
        return sheet?.records('image').get(id) ?? sheet?.records('chart').get(id);
    };
    // The record ops of each batch the grid appended to the log.
    const batches = () =>
        doc.log.map((text): RecordOp[] => {
            const batch: Batch = JSON.parse(text ?? '');
            return batch.ops.flatMap((op) => (op.kind === 'record' ? [op] : []));
        });
    const written = () => batches().flatMap((ops) => ops.flatMap(({ set }) => Object.keys(set ?? {})));
    const undo = () => act(async () => workbook.current?.undo());
    const peer = (op: RecordOp) =>
        act(async () => doc.peers(doc.log.length, { g: 0, now: 45_000, seed: 1, ops: [op] }));
    const insert = (...images: ImageInsert[]) => {
        const grid = workbook.current;
        return grid?.insertImages(images, grid.imagePlace());
    };
    // The corner of the selected cell, where an image would go in.
    const selectedCell = () => workbook.current?.imagePlace();
    return {
        container,
        frame,
        content,
        order,
        record,
        batches,
        written,
        undo,
        peer,
        reported,
        workbook,
        insert,
        selectedCell,
    };
}

const fire = (target: EventTarget, type: string, init: PointerEventInit = {}) =>
    act(async () => {
        target.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, ...init }),
        );
    });

const key = (target: EventTarget, init: KeyboardEventInit) =>
    act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    });

// At what has the focus, as the browser sends a key.
const press = (name: string, init: KeyboardEventInit = {}) =>
    key(document.activeElement ?? document.body, { key: name, cancelable: true, ...init });

async function click(el: HTMLElement, pointerType = 'mouse') {
    await fire(el, 'pointerdown', { pointerType });
    await fire(el, 'pointerup', { pointerType });
    await act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
}

// Radix listens for the press outside from a timer after the menu opens.
async function openMenu(el: HTMLElement) {
    await rightClick(el);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}

async function longPress(el: Element) {
    await fire(el, 'pointerdown', { pointerType: 'touch', clientX: 5, clientY: 5 });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
    await fire(el, 'pointerup', { pointerType: 'touch' });
}

async function openSub(label: string) {
    const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]')].find(
        (entry) => entry.textContent?.trim() === label,
    );
    if (!trigger) throw new Error(`no ${label} submenu`);
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    });
    await act(async () => {
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
}

async function rightClick(el: HTMLElement) {
    await act(async () => {
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    });
}

async function pick(label: string) {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (entry) =>
            entry.textContent
                ?.replace(entry.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent ?? '', '')
                .trim() === label,
    );
    if (!item) throw new Error(`no ${label} row`);
    await act(async () => item.click());
}

// The browser fires the clipboard event a key or execCommand asks for at the focused element.
function fakeExecCommand() {
    const written: DataTransfer[] = [];
    Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: (command: string) => {
            const clipboardData = new DataTransfer();
            written.push(clipboardData);
            (document.activeElement ?? document.body).dispatchEvent(
                new ClipboardEvent(command, { clipboardData, bubbles: true, cancelable: true }),
            );
            return true;
        },
    });
    return written;
}

const KINDS: ((
    | { kind: 'image'; id: string; object: ImageRecord }
    | { kind: 'chart'; id: string; object: ChartRecord }
) & {
    rows: string[];
    download: string;
})[] = [
    {
        kind: 'image',
        id: 'i1',
        object: image,
        rows: [
            ...['Cut', 'Copy', '—', 'Duplicate', '—'],
            ...['Crop image', 'Flip horizontally', 'Flip vertically', 'Reset image', '—'],
            ...['Order', '—', 'Download original image', '—', 'Delete'],
        ],
        download: 'Download original image',
    },
    {
        kind: 'chart',
        id: 'c1',
        object: chart,
        rows: ['Cut', 'Copy', '—', 'Duplicate', '—', 'Order', '—', 'Download image', '—', 'Delete'],
        download: 'Download image',
    },
];

describe.each(KINDS)('a floating $kind', ({ rows, download, ...item }) => {
    const { kind, id, object } = item;

    test('a click selects it, takes the focus and reports it', async () => {
        const { frame, content, reported } = await mount();
        await click(content(id));
        expect(frame(id)?.getAttribute('data-active')).toBe('true');
        expect(document.activeElement).toBe(frame(id));
        expect(reported.at(-1)).toEqual(item);
    });

    test('a drag moves it in one write, one undo step', async () => {
        const { content, record, undo, batches, written } = await mount();
        await fire(content(id), 'pointerdown', { clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 30, clientY: 15 });
        await fire(document, 'pointermove', { clientX: 60, clientY: 20 });
        await fire(document, 'pointerup', { clientX: 60, clientY: 20 });
        expect(record(id)).toMatchObject({ x: object.x + 50, y: object.y + 10, width: object.width });
        expect(batches()).toHaveLength(1);
        expect(written()).toEqual(['x', 'y']);
        await undo();
        expect(record(id)).toEqual(object);
    });

    test('a press that shakes 3 px selects it and writes nothing, and a grip dragged 1 px resizes', async () => {
        const { container, frame, content, record, batches } = await mount();
        await fire(content(id), 'pointerdown', { clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 13, clientY: 10 });
        expect(frame(id)?.style.left).toBe(`${object.x}px`);
        await fire(document, 'pointerup', { clientX: 13, clientY: 10 });
        expect(frame(id)?.getAttribute('data-active')).toBe('true');
        expect(batches()).toEqual([]);
        await fire(container.querySelectorAll('.eigen-selection-handle')[7], 'pointerdown');
        await fire(document, 'pointermove', { clientX: 1 });
        await fire(document, 'pointerup', { clientX: 1 });
        expect(record(id)).toEqual({ ...object, width: object.width + 1 });
    });

    test('a drag past 5 px that comes back lands 1 px from where it was', async () => {
        const { content, record } = await mount();
        await fire(content(id), 'pointerdown', { clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 16, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 11, clientY: 10 });
        await fire(document, 'pointerup', { clientX: 11, clientY: 10 });
        expect(record(id)).toEqual({ ...object, x: object.x + 1 });
    });

    test('arrow keys move it 1 px, 5 with Shift, in one undo step, and the selected cell stays', async () => {
        const { content, record, undo, written, selectedCell } = await mount();
        const cell = selectedCell();
        await click(content(id));
        await press('ArrowRight');
        await press('ArrowRight');
        expect(written()).toEqual(['x', 'x']);
        await press('ArrowDown', { shiftKey: true });
        await press('ArrowLeft');
        expect(record(id)).toEqual({ ...object, x: object.x + 1, y: object.y + 5 });
        expect(selectedCell()).toEqual(cell);
        await press('z', { metaKey: true });
        await undo();
        expect(record(id)).toEqual(object);
    });

    test('an arrow key stops at the top of the sheet', async () => {
        const { content, record, written } = await mount();
        await click(content(id));
        const steps = object.y / 5;
        for (let i = 0; i < steps + 1; i++) await press('ArrowUp', { shiftKey: true });
        expect(record(id)).toEqual({ ...object, y: 0 });
        expect(written()).toHaveLength(steps);
    });

    test('an arrow key with ⌘, Ctrl or Alt is the grid’s, and so is a viewer’s', async () => {
        for (const [allowEdit, init] of [
            [true, { metaKey: true }],
            [true, { ctrlKey: true }],
            [true, { altKey: true }],
            [false, {}],
        ] as const) {
            const { content, batches, selectedCell } = await mount({ allowEdit });
            const cell = selectedCell();
            await click(content(id));
            await press('ArrowRight', init);
            expect(batches()).toEqual([]);
            expect(selectedCell()).not.toEqual(cell);
            await cleanups.pop()?.();
        }
    });

    test("a move and a turn write only what they changed, so a peer's edit meanwhile stays", async () => {
        const { container, content, record, peer } = await mount();
        await fire(content(id), 'pointerdown', { clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 60, clientY: 10 });
        await peer({ kind: 'record', sheet: 's1', type: kind, id, set: { y: 200 } });
        await fire(document, 'pointerup', { clientX: 60, clientY: 10 });
        expect(record(id)).toMatchObject({ x: object.x + 50, y: 200 });
        const grip = container.querySelector('.cursor-grab');
        if (!grip) throw new Error('no rotate grip');
        await fire(grip, 'pointerdown', { clientX: 0, clientY: -10 });
        await fire(document, 'pointermove', { clientX: 10, clientY: 0 });
        await peer({ kind: 'record', sheet: 's1', type: kind, id, set: { x: 300, width: 250 } });
        await fire(document, 'pointerup', { clientX: 10, clientY: 0 });
        expect(record(id)).toMatchObject({ x: 300, y: 200, width: 250, angle: 90 });
    });

    test('a window that loses the focus in a move lands it there, and the bare mouse then moves nothing', async () => {
        const { content, record, batches } = await mount();
        await fire(content(id), 'pointerdown', { clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 60, clientY: 20 });
        await act(async () => window.dispatchEvent(new Event('blur')));
        expect(record(id)).toMatchObject({ x: object.x + 50, y: object.y + 10 });
        await fire(document, 'pointermove', { clientX: 200, clientY: 200 });
        await fire(document, 'pointerup', { clientX: 200, clientY: 200 });
        expect(record(id)).toMatchObject({ x: object.x + 50, y: object.y + 10 });
        expect(batches()).toHaveLength(1);
    });

    test('Escape in a move puts it back and keeps it selected', async () => {
        const { frame, content, batches } = await mount();
        await fire(content(id), 'pointerdown', { clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { clientX: 60, clientY: 20 });
        expect(frame(id)?.style.left).toBe(`${object.x + 50}px`);
        await key(document.activeElement ?? document.body, { key: 'Escape' });
        expect(frame(id)?.style.left).toBe(`${object.x}px`);
        await fire(document, 'pointerup', { clientX: 60, clientY: 20 });
        expect(batches()).toEqual([]);
        expect(frame(id)?.getAttribute('data-active')).toBe('true');
    });

    test('a second finger neither steers a move nor ends it', async () => {
        const { content, record, batches } = await mount();
        await click(content(id));
        await fire(content(id), 'pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { pointerType: 'touch', clientX: 60, clientY: 20 });
        await fire(content(id), 'pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 100 });
        await fire(document, 'pointermove', { pointerType: 'touch', pointerId: 2, clientX: 300, clientY: 300 });
        await fire(document, 'pointerup', { pointerType: 'touch', pointerId: 2, clientX: 300, clientY: 300 });
        expect(batches()).toEqual([]);
        await fire(document, 'pointerup', { pointerType: 'touch', clientX: 60, clientY: 20 });
        expect(record(id)).toMatchObject({ x: object.x + 50, y: object.y + 10 });
    });

    test('a finger on it unselected pans the grid; a tap selects it, and a drag then moves it', async () => {
        const { frame, content, record } = await mount();
        await fire(content(id), 'pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { pointerType: 'touch', clientX: 10, clientY: 60 });
        await fire(document, 'pointercancel', { pointerType: 'touch' });
        expect(frame(id)?.getAttribute('data-active')).toBeNull();
        expect(record(id)).toEqual(object);
        await click(content(id), 'touch');
        expect(content(id).classList.contains('touch-none')).toBe(true);
        await fire(content(id), 'pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { pointerType: 'touch', clientX: 40, clientY: 10 });
        await fire(document, 'pointerup', { pointerType: 'touch', clientX: 40, clientY: 10 });
        expect(record(id)).toMatchObject({ x: object.x + 30, y: object.y });
    });

    test('a cancelled pointer, a pan the browser took, moves nothing on the next tap', async () => {
        const { content, record, batches } = await mount();
        await click(content(id));
        await fire(content(id), 'pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
        await fire(document, 'pointermove', { pointerType: 'touch', clientX: 30, clientY: 40 });
        await fire(document, 'pointercancel', { pointerType: 'touch' });
        await fire(document, 'pointermove', { pointerType: 'touch', clientX: 90, clientY: 90 });
        await fire(document, 'pointerup', { pointerType: 'touch', clientX: 90, clientY: 90 });
        expect(record(id)).toEqual(object);
        expect(batches()).toEqual([]);
    });

    test.each(['Delete', 'Backspace'])('%s removes it as one undo step, and lets go of it', async (pressed) => {
        const { frame, content, record, undo, reported } = await mount();
        await click(content(id));
        await key(document.activeElement ?? document.body, { key: pressed });
        expect(frame(id)).toBeNull();
        expect(record(id)).toBeUndefined();
        expect(reported.at(-1)).toBeNull();
        await undo();
        expect(record(id)).toEqual(object);
    });

    test('a corner grip resizes it in one write; Keep aspect ratio locks the corner and Shift frees it', async () => {
        const drag = async (shiftKey: boolean, aspectLocked: boolean) => {
            const { container, content, record, written } = await mount({ aspectLocked });
            await click(content(id));
            const corner = container.querySelectorAll('.eigen-selection-handle')[3];
            if (!corner) throw new Error('no grip');
            await fire(corner, 'pointerdown', { clientX: 0, clientY: 0 });
            await fire(document, 'pointermove', { clientX: 100, clientY: 0, shiftKey });
            await fire(document, 'pointerup', { clientX: 100, clientY: 0, shiftKey });
            const result = { written: written(), result: record(id) };
            await cleanups.pop()?.();
            return result;
        };
        const free = await drag(false, false);
        expect(free.result).toMatchObject({ width: object.width + 100, height: object.height });
        expect(free.written).toEqual(['width']);
        const locked = await drag(false, true);
        expect(locked.result?.height ?? 0).toBeGreaterThan(object.height);
        expect(locked.written).toEqual(['width', 'height']);
        expect((await drag(true, true)).result).toMatchObject({ height: object.height });
        expect((await drag(true, false)).result?.height ?? 0).toBeGreaterThan(object.height);
    });

    test('the rotate grip turns it and writes only its angle', async () => {
        const { container, content, record, written } = await mount();
        await click(content(id));
        const grip = container.querySelector('.cursor-grab');
        if (!grip) throw new Error('no rotate grip');
        // happy-dom lays nothing out, so the pivot is (0, 0): from straight above to the right is 90°.
        await fire(grip, 'pointerdown', { clientX: 0, clientY: -10 });
        await fire(document, 'pointermove', { clientX: 10, clientY: 0 });
        expect(content(id).style.transform).toBe('rotate(90deg)');
        await fire(document, 'pointerup', { clientX: 10, clientY: 0 });
        expect(record(id)).toEqual({ ...object, angle: 90 });
        expect(written()).toEqual(['angle']);
    });

    test('a right-click selects it and opens its menu, whose Order rows restack it', async () => {
        const { frame, content, order } = await mount();
        await rightClick(content(id));
        expect(frame(id)?.getAttribute('data-active')).toBe('true');
        expect(menuRows()).toEqual([...rows]);
        const bottom = order()[0] === id;
        await openSub('Order');
        await pick(bottom ? 'Bring to front' : 'Send to back');
        expect(order().indexOf(id)).toBe(bottom ? 1 : 0);
    });

    test('⌘] and ⌘⇧[ restack the selected one', async () => {
        const { content, order } = await mount();
        await click(content(id));
        const bottom = order()[0] === id;
        await key(document.activeElement ?? document, {
            code: bottom ? 'BracketRight' : 'BracketLeft',
            ...(detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true }),
            shiftKey: !bottom,
        });
        expect(order().indexOf(id)).toBe(bottom ? 1 : 0);
    });

    test('Duplicate puts a copy on top, a step down and right, and selects it', async () => {
        const { content, order, record, container } = await mount();
        await rightClick(content(id));
        await pick('Duplicate');
        const copy = order().at(-1);
        expect(copy).not.toBe(id);
        expect(copy && record(copy)).toMatchObject({ x: object.x + 10, y: object.y + 10, width: object.width });
        expect(container.querySelector('[data-active="true"]')?.getAttribute('data-floating-id')).toBe(copy ?? '');
    });

    test('its menu’s Delete removes it', async () => {
        const { content, record } = await mount();
        await rightClick(content(id));
        await pick('Delete');
        expect(record(id)).toBeUndefined();
    });

    test('⌘X writes it to the clipboard and deletes it, one undo step; a viewer’s only copies', async () => {
        for (const allowEdit of [true, false]) {
            const { content, record, undo } = await mount({ allowEdit });
            await click(content(id));
            const target = document.activeElement ?? document.body;
            const clipboardData = new DataTransfer();
            await act(async () => {
                target.dispatchEvent(
                    new KeyboardEvent('keydown', { code: 'KeyX', key: 'x', metaKey: true, bubbles: true }),
                );
                target.dispatchEvent(new ClipboardEvent('cut', { clipboardData, bubbles: true, cancelable: true }));
            });
            expect(readEigenClipboard(clipboardData)?.items.map((entry) => entry.type)).toEqual([kind]);
            expect(record(id)).toEqual(allowEdit ? undefined : object);
            if (allowEdit) {
                await undo();
                expect(record(id)).toEqual(object);
            }
            await cleanups.pop()?.();
        }
    });

    test('its menu’s Cut writes it as ⌘X does', async () => {
        const written = fakeExecCommand();
        try {
            const { content, record } = await mount();
            await rightClick(content(id));
            await pick('Cut');
            expect(readEigenClipboard(written[0])?.items.map((entry) => entry.type)).toEqual([kind]);
            expect(record(id)).toBeUndefined();
        } finally {
            Reflect.deleteProperty(document, 'execCommand');
        }
    });

    test('Escape lets go of it, and the next keys go to the grid', async () => {
        const { frame, content, record, reported } = await mount();
        await click(content(id));
        await key(document.activeElement ?? document.body, { key: 'Escape' });
        expect(frame(id)?.getAttribute('data-active')).toBeNull();
        expect(reported.at(-1)).toBeNull();
        for (const next of ['ArrowRight', 'Delete']) {
            await key(document.activeElement ?? document.body, { key: next });
            expect(record(id)).toEqual(object);
        }
    });

    test('a viewer selects it with no grips, and its menu has only the download row', async () => {
        const { container, frame, content } = await mount({ allowEdit: false });
        await click(content(id));
        expect(frame(id)?.getAttribute('data-active')).toBe('true');
        expect(container.querySelector('.eigen-selection-handle')).toBeNull();
        await rightClick(content(id));
        expect(menuRows()).toEqual([download]);
    });

    test('a press on it closes an open grid menu, from a mouse and from a finger', async () => {
        for (const pointerType of ['mouse', 'touch']) {
            const { container, content } = await mount();
            const cellArea = container.querySelector<HTMLElement>('.sheet-cell-area');
            if (!cellArea) throw new Error('no cell area');
            await openMenu(cellArea);
            expect(menuRows()).toContain('Copy');
            await click(content(id), pointerType);
            expect(document.querySelector('[role="menu"]')).toBeNull();
        }
    });

    test('a press on a grip closes its open menu and resizes it', async () => {
        const { container, content, record } = await mount();
        await openMenu(content(id));
        expect(menuRows()).toEqual(rows);
        const southEast = container.querySelectorAll('.eigen-selection-handle')[3];
        await fire(southEast, 'pointerdown', { clientX: 10, clientY: 10 });
        expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
        await fire(document, 'pointermove', { clientX: 60, clientY: 10, shiftKey: true });
        await fire(document, 'pointerup', { clientX: 60, clientY: 10 });
        expect(record(id)?.width).toBeGreaterThan(object.width);
    });

    test('a long press on it opens its own menu alone, not the cell’s', async () => {
        const { content } = await mount();
        await longPress(content(id));
        expect(document.querySelectorAll('[role="menu"]').length).toBe(1);
        expect(menuRows()).toEqual(rows);
    });

    test('a long press on a grip opens no menu, though the grip lies over a cell', async () => {
        const { container, content } = await mount();
        await click(content(id));
        const grip = container.querySelector('.eigen-selection-handle');
        if (!grip) throw new Error('no grip');
        await longPress(grip);
        expect(document.querySelectorAll('[role="menu"]').length).toBe(0);
    });

    test('Edit › Copy copies it, not the cells behind it', async () => {
        const written = fakeExecCommand();
        try {
            const { container, content } = await mount();
            const openEdit = async () => {
                const trigger = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Edit');
                if (!trigger) throw new Error('no Edit menu');
                await fire(trigger, 'pointerdown');
            };
            await click(content(id));
            await openEdit();
            await pick('Copy');
            expect(readEigenClipboard(written[0])?.items.map((item) => item.type)).toEqual([kind]);
        } finally {
            Reflect.deleteProperty(document, 'execCommand');
        }
    });
});

// Its file is nowhere to copy yet, so a cut would lose the picture.
test.each(['copy', 'cut'])(
    'a %s of an image whose file is not there yet keeps it, writes nothing and says why',
    async (command) => {
        const toasted = spyOn(toast, 'error');
        const written = fakeExecCommand();
        try {
            const { content, record } = await mount({ images: { i1: { ...image, mediaName: 'on-its-way.png' } } });
            await click(content('i1'));
            await act(async () => void document.execCommand(command));
            expect(written.map(({ types }) => types.length)).toEqual([0]);
            expect(record('i1')).toMatchObject({ mediaName: 'on-its-way.png' });
            expect(toasted.mock.calls).toEqual([['This image has no file to copy yet.']]);
        } finally {
            toasted.mockRestore();
            Reflect.deleteProperty(document, 'execCommand');
        }
    },
);

test('Duplicate gives a chart’s copy its parts and its look', async () => {
    const { content, order, record } = await mount();
    await rightClick(content('c1'));
    await pick('Duplicate');
    const { index, x, y, ...carried } = chart;
    expect(record(order().at(-1) ?? '')).toMatchObject(carried);
});

// The overlay reads the book the Session versions at every edit, undo and redo.
test('the overlay follows an insert of two images from the host, one undo step, its redo and a delete by name', async () => {
    const { order, record, undo, workbook, insert } = await mount({ images: {} });
    expect(order()).toEqual(['c1']);
    const dog = { mediaName: 'dog.png', width: 40, height: 40 };
    let landed: boolean | undefined;
    await act(async () => {
        landed = insert(dog, { ...dog, mediaName: 'cat.png' });
    });
    expect(landed).toBe(true);
    expect(order()).toHaveLength(3);
    await undo();
    expect(order()).toEqual(['c1']);
    await act(async () => workbook.current?.redo());
    expect(order()).toHaveLength(3);
    await act(async () => workbook.current?.deleteImages('dog.png'));
    expect(order().map((id) => id && record(id))).toEqual([
        expect.objectContaining({ x: chart.x }),
        expect.objectContaining({ mediaName: 'cat.png' }),
    ]);
});

// The host uploads no image that did not go in.
test('an insert the grid refuses answers false and draws nothing', async () => {
    const { order, insert } = await mount({ images: {}, allowEdit: false });
    let landed: boolean | undefined;
    await act(async () => {
        landed = insert({ mediaName: 'dog.png', width: 40, height: 40 });
    });
    expect(landed).toBe(false);
    expect(order()).toEqual(['c1']);
});

// The frame turns and the picture inside it mirrors, so a crop is placed first, then mirrored, then turned, as Office.
test('a crop shows its part of the picture over the frame, a flip mirrors that part, and the frame turns it', async () => {
    const { frame, content } = await mount({
        images: { i1: { ...image, crop: '0.25 0 0.25 -1', flipH: 1, angle: 30 } },
    });
    const picture = frame('i1')?.querySelector('img');
    const { position, left, top, width, height, maxWidth } = picture?.style ?? {};
    expect({ position, left, top, width, height, maxWidth }).toEqual({
        position: 'absolute',
        left: '-50%',
        top: '0%',
        width: '200%',
        height: '50%',
        maxWidth: 'none',
    });
    expect(picture?.parentElement?.style.transform).toBe('scale(-1, 1)');
    expect(picture?.parentElement?.classList.contains('overflow-hidden')).toBe(true);
    expect(content('i1').style.transform).toBe('rotate(30deg)');
});

test('an image with no crop and no flip fills its frame, and one flipped down is mirrored down', async () => {
    const { frame } = await mount({ images: { i1: image, i2: { ...image, index: 'a2', flipV: 1 } } });
    const [plain, flipped] = ['i1', 'i2'].map((id) => frame(id)?.querySelector('img'));
    expect(plain?.classList.contains('size-full')).toBe(true);
    expect(plain?.getAttribute('style')).toBeNull();
    expect(plain?.parentElement?.style.transform).toBe('');
    expect(flipped?.parentElement?.style.transform).toBe('scale(1, -1)');
});

test('a copied image carries its crop and its flips', async () => {
    const written = fakeExecCommand();
    try {
        const { content } = await mount({ images: { i1: { ...image, crop: '0.1 0 0.25 0', flipV: 1 } } });
        await rightClick(content('i1'));
        await pick('Copy');
        expect(readEigenClipboard(written[0])?.items).toMatchObject([
            { crop: '0.1 0 0.25 0', flipH: false, flipV: true },
        ]);
    } finally {
        Reflect.deleteProperty(document, 'execCommand');
    }
});

test('images and charts draw in one paint order, by index', async () => {
    const { order, frame } = await mount({ images: { i1: { ...image, index: 'a2' } } });
    expect(order()).toEqual(['c1', 'i1']);
    expect(frame('c1')?.style.zIndex).toBe(frame('i1')?.style.zIndex);
});

test('the overlay draws the box sheetFloatingBox clamps a stored one to', async () => {
    const { frame } = await mount({ images: { i1: { ...image, x: -50, width: 1e9 } } });
    expect(frame('i1')?.style.left).toBe('0px');
    expect(Number.parseFloat(frame('i1')?.style.width ?? '')).toBeLessThan(1e4);
});

// Selecting keeps an object in its place in the paint order; only its ring draws above every object.
test('a selected lower object stays under the one above it, its ring above both', async () => {
    const { container, content, frame } = await mount();
    await click(content('i1'));
    expect(frame('i1')?.style.zIndex).toBe(frame('c1')?.style.zIndex);
    const ring = container.querySelector('.eigen-selection-ring');
    if (!ring || !frame('c1')) throw new Error('no ring');
    expect(frame('c1')?.compareDocumentPosition(ring)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(frame('i1')?.contains(ring)).toBe(false);
});
