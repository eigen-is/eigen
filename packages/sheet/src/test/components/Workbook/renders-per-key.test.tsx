import { beforeAll, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { listRule } from '../../state/factories/validations';
import { installRenderCounter } from '../render-counter';

const countRenders = installRenderCounter();
installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');
const { workers } = await import('../../workers');

// The renders of the key's commit: the parts that show the focus, such as the name box, the formula bar's, the input
// box's and the headers'. A part a regression gives a new subtree to render passes it.
const MOST_RENDERS = 21;

// The parts an arrow key gives nothing new to show.
const UNMOVED = ['WorkbookMenuBar', 'FormatToolbar', 'SheetItem', 'OverlayRegion', 'FloatingObjectFrame', 'FilterMenu'];

// The parts a typed value gives nothing new to show, in the version of the edit and in the worker's answer to it.
const UNTYPED = [
    'WorkbookMenuBar',
    'SheetTab',
    'SheetItem',
    'SheetOverlay',
    'OverlayRegion',
    'ColumnHeader',
    'RowHeader',
    'FilterMenu',
];

let grid: Awaited<ReturnType<typeof mountWorkbook>>;

// Two tabs, a chart and a validated cell, loaded and settled, then ArrowDown from A1, a value typed twice, and a scroll:
// the renders of each commit the mount, the arrow, the second value and the scroll made, and the row the arrow moved to.
async function gestures() {
    const mount = await countRenders(async () => {
        grid = await mountWorkbook(
            [
                {
                    id: 's1',
                    cells: { A1: 1, A2: 'Open', A3: 3 },
                    records: {
                        chart: {
                            c1: {
                                index: 'a0',
                                x: 300,
                                y: 10,
                                width: 400,
                                height: 300,
                                ...newChartSpecParts(sampleChartSpec('column')),
                            },
                        },
                        validation: { v1: { ranges: [[1, 0, 1, 0]], order: 'a0', rule: listRule(['Open', 'Done']) } },
                    },
                },
                { id: 's2', cells: { A1: 'x' } },
            ],
            () => null,
        );
        // A list rule asks the worker nothing, so a settled book has every answer the validated cell shows.
        await waitUntil(() => !grid.context().loading && !grid.context().computing, 'the book settled');
        await waitUntil(() => grid.container.querySelector('[data-floating-id="c1"]') !== null, 'the chart');
    });
    const input = grid.find('#sheet-rich-text-editor');
    await act(async () => input.focus());

    const commits = await countRenders(() =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            await new Promise((resolve) => setTimeout(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }),
    );
    const focusRow = grid.context().selections?.[0]?.row_focus;

    const press = (key: string) =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    // The worker's answer lands in a later task than the key, as a real worker's does.
    const type = async (text: string) => {
        workers.keep(true);
        await press(text);
        input.textContent = text;
        await press('Enter');
        await act(async () => {
            workers.keep(false);
            workers.deliver();
        });
        await waitUntil(() => !grid.context().computing, 'the edit settled');
    };
    // The first edit gives the Edit menu an undo to offer, which renders the bar once.
    await type('p');
    const typed = await countRenders(() => type('q'));
    const value = grid.book().sheet('s1')?.value(2, 0);

    const area = grid.find('.sheet-cell-area');
    const scrolled = await countRenders(() =>
        act(async () => {
            area.scrollTop = 60;
            area.dispatchEvent(new Event('scroll'));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }),
    );
    // happy-dom lays nothing out, so the arrow also scrolls, which makes a second commit. The key's own commit is the one
    // in which the name box shows the new selection.
    const key = commits.find((commit) => commit.has('NameBox'));
    return { mount, commits, key, focusRow, typed, value, scrolled };
}

// One run for every test: each reads its commits, which outlive the mount.
let pressed: Awaited<ReturnType<typeof gestures>>;
beforeAll(async () => {
    pressed = await gestures();
});

// A part renamed or not on the page would be missing from every commit the tests below read.
test('every part listed renders as the workbook opens', () => {
    const rendered = new Set(pressed.mount.flatMap((commit) => [...commit.keys()]));
    expect([...UNMOVED, ...UNTYPED].filter((name) => !rendered.has(name))).toEqual([]);
});

test('an arrow key moves the selection in a commit that renders the name box once', () => {
    const { commits, key, focusRow } = pressed;
    expect(commits.length).toBeGreaterThan(0);
    expect(focusRow).toBe(1);
    expect(key?.get('NameBox')).toBe(1);
});

test('an arrow key renders none of the parts it gives nothing new to show', () => {
    const { key } = pressed;
    if (!key) throw new Error('the name box rendered in no commit');
    expect(Object.fromEntries(UNMOVED.map((name) => [name, key.get(name) ?? 0]))).toEqual(
        Object.fromEntries(UNMOVED.map((name) => [name, 0])),
    );
});

test('an arrow key renders no more than the parts that show the focus', () => {
    const { key } = pressed;
    if (!key) throw new Error('the name box rendered in no commit');
    expect([...key.values()].reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(MOST_RENDERS);
});

test('a typed value renders the parts that show it, and none of the parts around them', () => {
    const { typed, value } = pressed;
    expect(value).toBe('q');
    expect(typed.some((commit) => commit.has('SelectionStats'))).toBe(true);
    const rendered = new Set(typed.flatMap((commit) => [...commit.keys()]));
    expect(UNTYPED.filter((name) => rendered.has(name))).toEqual([]);
});

test('a scroll with no search open renders nothing', () => {
    expect(pressed.scrolled.flatMap((commit) => [...commit.keys()])).toEqual([]);
});
