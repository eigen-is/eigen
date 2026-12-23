import { afterEach, describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();
// The workbook's worker, on this thread.
await import('../../../../../../packages/sheet/src/test/workers');
const { documentOf } = await import('../../../../../../packages/sheet/src/test/document');

const { act, createElement, createRef } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('@workspace/sheet');
const { anchoredComments, sameAnchors } = await import('../../../components/sheets/comment-anchors');
type WorkbookInstance = import('@workspace/sheet').WorkbookInstance;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

const sheet = (
    id: string,
    name: string,
    order: string,
    comment: Record<string, { row: number; column: number }>,
    hide?: 1,
) =>
    `{"id":"${id}","fields":${JSON.stringify({ name, order, hide })},"cells":[],"looks":[],"bands":[],"rows":[],"columns":[],"records":${JSON.stringify({ comment })}}`;

// The sheets of the book a mounted workbook loaded: cards c1 and c2 sit on the first tab's B2, c3 on the second tab's
// A1 and c4 on a hidden third tab.
async function sheets(secondTab = 'Two') {
    const snapshot = `{"f":"eigensheets/4","g":0,"now":0,"seed":0,"computed":true,"formulas":[],"sheets":[${[
        sheet('s1', 'One', 'a0', { c1: { row: 1, column: 1 }, c2: { row: 1, column: 1 } }),
        sheet('s2', secondTab, 'a1', { c3: { row: 0, column: 0 } }),
        sheet('s3', 'Three', 'a2', { c4: { row: 4, column: 2 } }, 1),
    ].join(',')}]}`;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const ref = createRef<WorkbookInstance>();
    await act(async () =>
        root.render(createElement(Workbook, { ref, stored: documentOf(snapshot).stored, allowEdit: false })),
    );
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    if (!ref.current) throw new Error('workbook did not mount');
    return ref.current.book().sheets();
}

describe('anchoredComments', () => {
    test('a card anchored only on a tab that is not open is in use, prefixed with its tab', async () => {
        const active = anchoredComments(await sheets(), 's1');
        expect([...active.ids].sort()).toEqual(['c1', 'c2', 'c3', 'c4']);
        expect([...active.titlePrefixes.entries()]).toEqual([
            ['c3', 'Two'],
            ['c4', 'Three'],
        ]);
    });

    test('the prefixes follow the open tab', async () => {
        const onSecondTab = anchoredComments(await sheets(), 's2');
        expect(onSecondTab.titlePrefixes.get('c1')).toBe('One');
        expect(onSecondTab.titlePrefixes.get('c2')).toBe('One');
        expect(onSecondTab.titlePrefixes.has('c3')).toBe(false);
    });

    test('each card names its cell, a card on a hidden tab too', async () => {
        const { firstCells } = anchoredComments(await sheets(), 's1');
        expect(firstCells.get('c1')).toEqual({ sheetId: 's1', r: 1, c: 1 });
        expect(firstCells.get('c3')).toEqual({ sheetId: 's2', r: 0, c: 0 });
        expect(firstCells.get('c4')).toEqual({ sheetId: 's3', r: 4, c: 2 });
    });

    test('a renamed tab is a change, as the comments pane shows its name', async () => {
        const before = anchoredComments(await sheets(), 's1');
        await cleanup?.();
        expect(sameAnchors(before, anchoredComments(await sheets(), 's1'))).toBe(true);
        await cleanup?.();
        expect(sameAnchors(before, anchoredComments(await sheets('Renamed'), 's1'))).toBe(false);
    });

    test('no sheet anchors no card', () => {
        expect(anchoredComments([], 's1')).toEqual({ ids: new Set(), titlePrefixes: new Map(), firstCells: new Map() });
    });
});
