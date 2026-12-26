// Following someone in a workbook, over two real grids of other window sizes: what the leader's grid reads goes over the
// wire as JSON, and the follower's grid goes to the same sheet with the same cell in its corner. The text being typed
// is saved first, and what another client sends counts only when it is right.

import { afterEach, describe, expect, test } from 'bun:test';
import type { WorkbookInstance } from '@workspace/sheet';
import type { Place } from '@workspace/ui/components/collab';
import { offlinePresence } from '@workspace/ui/test/awareness-peers';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { SheetSpec } from '../../../../../../packages/sheet/src/test/book';
import { listRule } from '../../../../../../packages/sheet/src/test/state/factories/validations';

installHappyDom();

// The workbook's worker, on this thread.
await import('../../../../../../packages/sheet/src/test/workers');
const { stored } = await import('../../../../../../packages/sheet/src/test/document');
const { act, createRef } = await import('react');
const { Workbook } = await import('@workspace/sheet');
const { sheetView } = await import('../../../components/sheets/sheet-view');

const HEADERS = { width: 44.5, height: 18.5 };
const LARGE = { width: 1_200, height: 800 };
const SMALL = { width: 340, height: 500 };
const SHEETS: SheetSpec[] = [
    { id: 's1', cells: { A1: 'one' } },
    { id: 's2', cells: { A1: 'two' } },
    { id: 'hidden', fields: { hide: 1 } },
];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
});

// One window: a real grid, whose browser this lays out. Rows are 20 px and columns 100.
async function open(size: { width: number; height: number }, specs = SHEETS) {
    const provider = offlinePresence();
    const grid = createRef<WorkbookInstance>();
    const { container, unmount } = await renderInDocument(<Workbook ref={grid} {...stored(...specs)} allowEdit />);
    cleanups.push(unmount, () => provider.destroy());
    const find = (selector: string) => {
        const element = container.querySelector(selector);
        if (!(element instanceof HTMLElement)) throw new Error(`no ${selector}`);
        return element;
    };
    Object.defineProperties(find('.h-full.block'), {
        clientWidth: { value: size.width + 46 },
        clientHeight: { value: size.height + 20 },
    });
    await act(async () => window.dispatchEvent(new Event('resize')));
    const area = find('.sheet-cell-area');
    area.getBoundingClientRect = () => new DOMRect(HEADERS.width, HEADERS.height, size.width, size.height);
    const box = { ...size };
    Object.defineProperties(area, {
        clientWidth: { get: () => box.width },
        clientHeight: { get: () => box.height },
    });
    const { view, mouseAt, placeMouse } = sheetView(grid, provider);
    // The browser's tick comes a frame after the scroll.
    const show = async (place: Place) => {
        let shows = true;
        await act(async () => {
            shows = view.show(place);
            area.dispatchEvent(new Event('scroll'));
        });
        return shows;
    };
    // Laying out far rows renders the grid.
    const resolve = async (seen: NonNullable<ReturnType<typeof view.parse>>) => {
        const answer: { place: Place | null } = { place: null };
        await act(async () => {
            answer.place = view.resolve(seen);
        });
        return answer.place;
    };
    const input = find('#sheet-rich-text-editor');
    return {
        view,
        mouseAt,
        placeMouse,
        resolve,
        provider,
        find,
        show,
        hide: () => Object.assign(box, { width: 0, height: 0 }),
        scrollTo: async (left: number, top: number) => show({ page: view.current().page, at: { left, top } }),
        // A field of this window's state, such as its selection.
        publish: (field: string, value: unknown) => provider.awareness.setLocalStateField(field, value),
        value: () => grid.current?.book().sheet('s1')?.value(0, 0),
        type: async (text: string) => {
            await act(async () => {
                input.focus();
                input.dispatchEvent(new KeyboardEvent('keydown', { key: text[0], bubbles: true, cancelable: true }));
                input.textContent = text;
            });
        },
        typed: () => input.textContent,
    };
}
type Window = Awaited<ReturnType<typeof open>>;

// What the others get of a window, as it comes in over the wire.
function sent({ view, provider }: Window, moved: 'mouse' | 'cursor' = 'cursor'): Record<string, unknown> {
    return JSON.parse(JSON.stringify({ ...provider.awareness.getLocalState(), view: view.read(moved) }));
}

// Two steps, as useFollow takes them: a switch of sheet has no pixels yet.
async function follow(window: Window, state: Record<string, unknown>) {
    const { view, resolve, show } = window;
    const seen = view.parse(state);
    if (!seen) return null;
    let place = await resolve(seen);
    if (place && place.page !== view.current().page) {
        if (!(await show(place))) return false;
        place = await resolve(seen);
    }
    if (place) await show(place);
    return place;
}

describe('sheetView', () => {
    test('a smaller window has the same cell in its corner, also far past the grid it laid out', async () => {
        const anna = await open(LARGE);
        const tom = await open(SMALL);
        for (const top of [1_200, 3_000, 5_000]) await anna.scrollTo(350, top + 7);
        await follow(tom, sent(anna));
        expect(tom.view.current()).toEqual({ page: 's1', at: { left: 350, top: 5_007 } });
        expect(tom.view.read('cursor')).toMatchObject({ row: 250, rowPart: 0.35, column: 3, columnPart: 0.5 });
        expect(JSON.stringify(anna.view.read('cursor'))).toBe(JSON.stringify(anna.view.read('cursor')));
    });

    test('a smaller window shifts to show the mouse, or the cell, that moved last', async () => {
        const anna = await open(LARGE);
        const tom = await open(SMALL);
        anna.publish('selection', { sheetId: 's1', r: 30, c: 9 });
        anna.publish('mouse', anna.mouseAt(HEADERS.width + 650, HEADERS.height + 10));
        await follow(tom, sent(anna, 'cursor'));
        expect(tom.view.current().at).toEqual({ left: 660, top: 120 });
        await follow(tom, sent(anna, 'mouse'));
        expect(tom.view.current().at).toEqual({ left: 342, top: 0 });
        // Scrolled away on her own screen, neither moves his.
        await anna.scrollTo(0, 1_000);
        await follow(tom, sent(anna, 'cursor'));
        expect(tom.view.current().at).toEqual({ left: 0, top: 1_000 });
        await follow(tom, sent(anna, 'mouse'));
        expect(tom.view.current().at).toEqual({ left: 0, top: 1_000 });
    });

    test('a window of the same size does not move for a mouse near its edge or a cell that is cut off', async () => {
        const anna = await open(LARGE);
        const tom = await open(LARGE);
        await anna.scrollTo(350, 307);
        anna.publish('selection', { sheetId: 's1', r: 20, c: 15 });
        anna.publish('mouse', anna.mouseAt(HEADERS.width + 1_195, HEADERS.height + 795));
        for (const moved of ['mouse', 'cursor'] as const) {
            await follow(tom, sent(anna, moved));
            expect(tom.view.current().at).toEqual({ left: 350, top: 307 });
        }
    });

    test('goes to the other sheet and saves the text being typed', async () => {
        const anna = await open(LARGE);
        const tom = await open(SMALL);
        await tom.type('typed');
        await anna.show({ page: 's2', at: {} });
        await anna.scrollTo(0, 400);
        await follow(tom, sent(anna));
        expect(tom.view.current()).toEqual({ page: 's2', at: { left: 0, top: 400 } });
        expect(tom.value()).toBe('typed');
    });

    test('stays, which ends Follow, while the text being typed is refused', async () => {
        const rule = { ...listRule(['yes']), reject: 1 } as const;
        const validation = { v1: { ranges: [[0, 0, 0, 0] as const], order: 'a0', rule } };
        const anna = await open(LARGE);
        const tom = await open(SMALL, [{ id: 's1', records: { validation } }, { id: 's2' }]);
        await tom.type('maybe');
        await anna.show({ page: 's2', at: {} });
        await anna.scrollTo(0, 400);
        expect(await follow(tom, sent(anna))).toBe(false);
        expect(tom.view.current().page).toBe('s1');
        expect(tom.typed()).toBe('maybe');
    });

    test('a hidden sheet, a deleted one and a grid without a size leave the screen where it is', async () => {
        const anna = await open(LARGE);
        const tom = await open(SMALL);
        const state = sent(anna);
        for (const sheetId of ['hidden', 'gone']) {
            expect(await follow(tom, { view: { ...anna.view.read('cursor'), sheetId } })).toBeNull();
        }
        anna.hide();
        expect(anna.view.read('cursor')).toBeNull();
        tom.hide();
        expect(await follow(tom, state)).toBeNull();
    });

    test.each([
        ['no view', {}],
        ['a view of another shape', { view: ['x'] }],
        ['a number that is missing', { view: { sheetId: 's1', row: 1, rowPart: 0, column: 1 } }],
        ['a number that is text', { view: { sheetId: 's1', row: '1', rowPart: 0, column: 1, columnPart: 0 } }],
        [
            'a number that is not finite',
            { view: { sheetId: 's1', row: 1, rowPart: Number.NaN, column: 1, columnPart: 0 } },
        ],
        ['a sheet that is no text', { view: { sheetId: 1, row: 1, rowPart: 0, column: 1, columnPart: 0 } }],
    ])('%s is no view', async (_, state) => {
        const { view } = await open(SMALL);
        expect(view.parse(state)).toBeNull();
    });

    test('a number past the grid reads as its end, and a cell to keep that is not right is none', async () => {
        const { view } = await open(SMALL);
        const far = { sheetId: 's1', row: 1e12, rowPart: 1e12, column: -5.5, columnPart: 0 };
        const selection = { sheetId: 's1', r: 'x', c: 1 };
        expect(view.parse({ view: { ...far, keep: 'cursor' }, selection })).toMatchObject({
            row: 1_048_575,
            column: 0,
            kept: null,
        });
    });
});

describe('placeMouse', () => {
    test("puts the arrow on the same cell, and nowhere for another sheet's or a broken one", async () => {
        const { mouseAt, placeMouse: place } = await open(SMALL);
        const mouse = mouseAt(HEADERS.width + 130, HEADERS.height - 3.7);
        if (!mouse) throw new Error('no mouse');
        expect(place({ ...mouse })).toEqual({ x: HEADERS.width + 130, y: HEADERS.height - 3.7 });
        expect(place({ ...mouse, sheetId: 's2' })).toBeNull();
        expect(place({ ...mouse, rowPart: 'x' })).toBeNull();
    });
});
