// What a host's render does to the workbook: it reaches it as props and costs one commit, no frame and no report, while
// a changed right, a card's new colour or the aspect lock still reaches the grid parts that show it. The host here
// passes a fresh hooks object on every render, as the app's inline literal does.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { CommentCard } from '@workspace/lib/types/comments';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { SheetSpec } from '../../book';
import { stored } from '../../document';
import { workers } from '../../workers';
import { installRenderCounter } from '../render-counter';

const countRenders = installRenderCounter();
installHappyDom();

const { act, createElement, createRef, Profiler } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const frame = await import('../../../state/render/frame');
const overlay = await import('../../../state/modules/freeze');
type Settings = import('../../../state').Settings;
type Selection = import('../../../state').Selection;
type WorkbookInstance = import('../../../components/Workbook').WorkbookInstance;

// The grid skips a frame on a 0x0 box, and happy-dom has no layout.
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800 });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600 });

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 30));

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

const twoSheets = (): SheetSpec[] => [
    { id: 's1', name: 'One', cells: { A1: 'x' } },
    { id: 's2', name: 'Two' },
];

async function mountHost(props: Partial<Settings> = {}, sheets = twoSheets()) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const workbook = createRef<WorkbookInstance>();
    const data = stored(...sheets);
    const selections: Selection[] = [];
    const seen = { commits: 0, selections };
    const draws = spyOn(frame, 'drawFrame').mockImplementation(() => {});
    const overlayRenders = spyOn(overlay, 'computeOverlayRegions');
    const render = (next: Partial<Settings> = props) =>
        act(async () => {
            root.render(
                createElement(
                    Profiler,
                    {
                        id: 'workbook',
                        onRender: () => {
                            seen.commits += 1;
                        },
                    },
                    createElement(Workbook, {
                        ref: workbook,
                        ...data,
                        hooks: { afterSelectionChange: (_id, selection) => seen.selections.push(selection) },
                        ...next,
                    }),
                ),
            );
            await nextFrame();
        });
    await render();
    // The load opens the grid for edits after the mount, and one small update of that follows in the next render.
    await render();
    cleanup = async () => {
        draws.mockRestore();
        overlayRenders.mockRestore();
        await act(async () => root.unmount());
        container.remove();
    };
    const input = container.querySelector<HTMLDivElement>('#sheet-rich-text-editor');
    if (!input) throw new Error('no cell editor');
    input.focus();
    const press = (key: string) =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            await nextFrame();
        });
    return { container, workbook, input, render, press, seen, draws, overlayRenders };
}

test('a host render commits once, repaints nothing, skips the overlay and reports nothing again', async () => {
    const { render, seen, draws, overlayRenders } = await mountHost();
    seen.commits = 0;
    seen.selections.length = 0;
    draws.mockClear();
    overlayRenders.mockClear();
    await render();
    expect(seen.commits).toBe(1);
    expect(draws).toHaveBeenCalledTimes(0);
    expect(overlayRenders).toHaveBeenCalledTimes(0);
    expect(seen.selections).toEqual([]);
});

test('a key calls the hook of the latest host render', async () => {
    const { render, press, seen } = await mountHost();
    const latest: Selection[] = [];
    await render({ hooks: { afterSelectionChange: (_id, selection) => latest.push(selection) } });
    seen.selections.length = 0;
    await press('ArrowDown');
    expect(seen.selections).toEqual([]);
    expect(latest.map((selection) => selection.row)).toEqual([[1, 1]]);
});

test('the workbook mounts with A1 selected', async () => {
    const { seen } = await mountHost();
    expect(seen.selections[0]).toMatchObject({ row: [0, 0], column: [0, 0] });
});

test("a comment card's new colour repaints the grid with it", async () => {
    const card = (color: string): CommentCard => ({
        id: 'card',
        title: '',
        description: '',
        color,
        chatName: 'card.eigenchat',
    });
    const { render, draws } = await mountHost({ commentCards: { card: card('#111111') } });
    draws.mockClear();
    await render({ commentCards: { card: card('#222222') } });
    expect(draws).toHaveBeenCalledTimes(1);
    const painted = draws.mock.calls[0][1];
    expect(painted.commentCards?.card.color).toBe('#222222');
});

test('a new aspect lock renders the object frames and none of the overlay around them', async () => {
    const chart = {
        index: 'a0',
        x: 300,
        y: 10,
        width: 400,
        height: 300,
        ...newChartSpecParts(sampleChartSpec('column')),
    };
    const { render } = await mountHost({}, [{ id: 's1', records: { chart: { c1: chart } } }]);
    const commits = await countRenders(() => render({ aspectLocked: true }));
    const rendered = new Set(commits.flatMap((commit) => [...commit.keys()]));
    expect(rendered.has('FloatingObjectFrame')).toBe(true);
    const overlay = ['SheetOverlay', 'ColumnHeader', 'RowHeader', 'OverlayRegion', 'FloatingObjects'];
    expect(overlay.filter((name) => rendered.has(name))).toEqual([]);
});

// A sheet nobody visited, a copy included, has no selection to restore, and a key does nothing without one.
test('a sheet opened for the first time has a cursor the arrows move', async () => {
    const { container, workbook, press, seen } = await mountHost();
    const tab = [...container.querySelectorAll('[role="button"] span')].find((span) => span.textContent === 'Two');
    if (!tab?.parentElement) throw new Error('no tab');
    const tabElement = tab.parentElement;
    await act(async () => tabElement.click());
    expect(
        workbook.current
            ?.book()
            .sheets()
            .map((sheet) => sheet.id),
    ).toEqual(['s1', 's2']);
    seen.selections.length = 0;
    await press('ArrowDown');
    expect(seen.selections.map((selection) => selection.row)).toEqual([[1, 1]]);
});

// A comment pane's jump, whose row took the focus, so the thread it opens gives the focus back to the grid.
test('focusGrid hands the keys back to the grid', async () => {
    const { container, workbook, press, seen } = await mountHost();
    const pane = document.createElement('button');
    document.body.append(pane);
    pane.focus();
    await act(async () => workbook.current?.focusGrid());
    pane.remove();
    expect(document.activeElement).toBe(container.querySelector('#sheet-rich-text-editor'));
    seen.selections.length = 0;
    await press('ArrowDown');
    expect(seen.selections.map((selection) => selection.row)).toEqual([[1, 1]]);
});

const editorOpen = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('.sheet-input-box')?.style.zIndex !== '-1';

// A user turned into a viewer mid-edit: the edit could never be written, so it closes and keeps nothing.
test('a host that takes the right to edit closes an open edit and writes none of it', async () => {
    const { container, workbook, input, render, press } = await mountHost();
    await press('q');
    input.textContent = 'q';
    expect(editorOpen(container)).toBe(true);
    await render({ allowEdit: false });
    expect(editorOpen(container)).toBe(false);
    expect(workbook.current?.book().sheet('s1')?.value(0, 0)).toBe('x');
});

// While the document loads again no grid edits, yet an edit open in the formula bar still closes on Escape. The bar
// opens the edit on the first focus after the load, with no move of the selection first.
test('Escape in the formula bar closes an open edit while the document loads again', async () => {
    const { container } = await mountHost();
    const fx = container.querySelector<HTMLElement>('#sheet-functionbox-cell');
    if (!fx) throw new Error('no formula bar');
    await act(async () => fx.focus());
    expect(editorOpen(container)).toBe(true);
    workers.keep(true);
    await act(async () => workers.started.at(-1)?.post({ t: 'reload' }));
    await act(async () => {
        fx.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    workers.keep(false);
    await act(async () => workers.deliver());
    expect(editorOpen(container)).toBe(false);
});
