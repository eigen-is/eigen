import { afterEach, describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('@workspace/sheet');
const { anchoredComments, stripCommentCard } = await import('../../../components/sheets/comment-anchors');
type Sheet = import('@workspace/sheet').Sheet;
type WorkbookInstance = import('@workspace/sheet').WorkbookInstance;

// Card c1 sits on the first tab's B2 and on the second tab's C3, which is not the open tab.
function sheets(): Sheet[] {
    return [
        {
            id: 's1',
            name: 'One',
            order: 0,
            row: 5,
            column: 5,
            celldata: [{ r: 1, c: 1, v: { v: 'a', commentCardIds: ['c1', 'c2'] } }],
            config: {},
        },
        {
            id: 's2',
            name: 'Two',
            order: 1,
            row: 5,
            column: 5,
            celldata: [
                { r: 2, c: 2, v: { v: 'b', commentCardIds: ['c1'] } },
                { r: 0, c: 0, v: { v: 'c', commentCardIds: ['c3'] } },
            ],
            config: {},
        },
    ];
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mountWorkbook(data = sheets()): Promise<WorkbookInstance> {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const ref = createRef<WorkbookInstance>();
    await act(async () => {
        root.render(createElement(Workbook, { ref, data }));
    });
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    if (!ref.current) throw new Error('workbook did not mount');
    return ref.current;
}

const idsAt = (workbook: WorkbookInstance, sheetId: string, r: number, c: number) =>
    workbook.getFlowdata(sheetId)?.[r]?.[c]?.commentCardIds;

// The cards of the book the workbook holds now.
const anchored = (workbook: WorkbookInstance, currentSheetId: string) =>
    anchoredComments(workbook.book().sheets(), currentSheetId);

describe('anchoredComments', () => {
    test('a jump to a card on a hidden tab stays on the open tab', async () => {
        const [first, second] = sheets();
        const workbook = await mountWorkbook([first, { ...second, hide: 1 }]);
        const cell = anchored(workbook, 's1').firstCells.get('c3');
        expect(cell?.sheetId).toBe('s2');
        await act(async () => {
            if (cell) workbook.revealSearchMatch(cell);
        });
        expect(workbook.getFlowdata()).toBe(workbook.getFlowdata('s1'));
    });

    test('a card anchored only on a tab that is not open is in use, prefixed with its tab', async () => {
        const workbook = await mountWorkbook();
        const active = anchored(workbook, 's1');
        expect([...active.ids].sort()).toEqual(['c1', 'c2', 'c3']);
        expect([...active.titlePrefixes.entries()]).toEqual([['c3', 'Two']]);
    });

    test('a card on several tabs takes its prefix from the same first cell a jump goes to', async () => {
        const workbook = await mountWorkbook();
        const onSecondTab = anchored(workbook, 's2');
        expect(onSecondTab.firstCells.get('c1')?.sheetId).toBe('s1');
        expect(onSecondTab.titlePrefixes.get('c1')).toBe('One');
    });

    test('the prefixes follow the open tab, a renamed tab and an edited cell', async () => {
        const workbook = await mountWorkbook();
        expect(anchored(workbook, 's2').titlePrefixes.get('c2')).toBe('One');
        expect(anchored(workbook, 's2').titlePrefixes.has('c3')).toBe(false);

        await act(async () => workbook.applyOp([{ op: 'renameSheet', id: 's1', path: [], value: { name: 'First' } }]));
        expect(anchored(workbook, 's2').titlePrefixes.get('c2')).toBe('First');

        await act(async () => workbook.setCellFormat(4, 4, 'commentCardIds', ['c4'], { id: 's2' }));
        const edited = anchored(workbook, 's1');
        expect(edited.ids.has('c4')).toBe(true);
        expect(edited.titlePrefixes.get('c4')).toBe('Two');
    });

    test('a card on several cells of a sheet names its first, top to bottom and then left to right', async () => {
        const workbook = await mountWorkbook();
        await act(async () => workbook.setCellFormat(0, 4, 'commentCardIds', ['c2'], { id: 's1' }));
        const { firstCells } = anchored(workbook, 's1');
        expect(firstCells.get('c1')).toEqual({ sheetId: 's1', r: 1, c: 1 });
        expect(firstCells.get('c2')).toEqual({ sheetId: 's1', r: 0, c: 4 });
        expect(firstCells.get('c3')).toEqual({ sheetId: 's2', r: 0, c: 0 });
    });

    // The book holds a card on one cell, so the anchors are its: a card an old build left on two tabs sits on the first.
    test('the cards follow the book, a card on two tabs on the first of them', async () => {
        const workbook = await mountWorkbook();
        await act(async () => workbook.applyOp([{ op: 'replace', id: 's1', path: ['order'], value: 2 }]));
        const active = anchored(workbook, 's2');
        expect(
            workbook
                .book()
                .sheets()
                .map(({ id }) => id),
        ).toEqual(['s2', 's1']);
        expect(active.firstCells.get('c1')).toEqual({ sheetId: 's2', r: 2, c: 2 });
        expect(active.titlePrefixes.get('c1')).toBeUndefined();
    });
});

describe('stripCommentCard', () => {
    test('takes the card off every cell of every sheet, as one undo step', async () => {
        const workbook = await mountWorkbook();
        await act(async () => stripCommentCard(workbook, 'c1'));
        expect(idsAt(workbook, 's1', 1, 1)).toEqual(['c2']);
        expect(idsAt(workbook, 's2', 2, 2)).toEqual([]);
        expect(anchored(workbook, 's1').ids.has('c1')).toBe(false);

        await act(async () => workbook.undo());
        expect(idsAt(workbook, 's1', 1, 1)).toEqual(['c1', 'c2']);
        expect(idsAt(workbook, 's2', 2, 2)).toEqual(['c1']);
    });

    test('a strip that throws leaves the next edits their own undo steps', async () => {
        const workbook = await mountWorkbook();
        const failing: WorkbookInstance = {
            ...workbook,
            setCellFormat: () => {
                throw new Error('write failed');
            },
        };
        expect(() => stripCommentCard(failing, 'c1')).toThrow('write failed');

        await act(async () => workbook.setCellFormat(4, 4, 'commentCardIds', ['c4'], { id: 's1' }));
        await act(async () => workbook.setCellFormat(3, 3, 'commentCardIds', ['c5'], { id: 's1' }));
        await act(async () => workbook.undo());
        expect(idsAt(workbook, 's1', 3, 3)).toBeUndefined();
        expect(idsAt(workbook, 's1', 4, 4)).toEqual(['c4']);
    });

    test('leaves no anchor anywhere after a tab was duplicated', async () => {
        const workbook = await mountWorkbook();
        const tab = [...document.querySelectorAll('[role="button"]')].find((el) => el.textContent?.includes('One'));
        await act(async () => {
            tab?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        });
        const duplicate = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (item) => item.textContent === 'Duplicate',
        );
        if (!duplicate) throw new Error('no Duplicate item');
        await act(async () => duplicate.click());
        expect(workbook.getAllSheets()).toHaveLength(3);

        await act(async () => stripCommentCard(workbook, 'c1'));
        const stored = workbook
            .getAllSheets()
            .flatMap((sheet) => [...(sheet.data ?? []).flat(), ...(sheet.celldata ?? []).map(({ v }) => v)]);
        expect(stored.some((cell) => cell?.commentCardIds?.includes('c1'))).toBe(false);
    });
});
