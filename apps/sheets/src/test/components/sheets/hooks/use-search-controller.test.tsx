// The find bar's replace, through the sheets editor's search controller over a mounted workbook: one replace rewrites
// one cell, Replace all rewrites every match and says how many, and each is one undo step. A viewer's controller offers
// no replace, and a call that reaches it anyway writes nothing.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();
// The workbook's worker, on this thread.
await import('../../../../../../../packages/sheet/src/test/workers');
const { stored } = await import('../../../../../../../packages/sheet/src/test/document');

const { act, createElement, createRef, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('@workspace/sheet');
const { useSheetSearchController } = await import('../../../../components/sheets/hooks/use-search-controller');
type WorkbookInstance = import('@workspace/sheet').WorkbookInstance;
type DocSearchController = import('@workspace/lib/types/doc-search').DocSearchController;
type Book = import('@workspace/sheet/engine').Book;

const OPTS = { matchCase: false, wholeWord: false, regex: false };

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// A grid of A1 "cat", A2 "the cat sat" and B1 "dog", with the controller the editor builds for it.
async function mount(canWrite: boolean) {
    const workbook = createRef<WorkbookInstance>();
    const seen: { controller?: DocSearchController } = {};
    const data = stored({ cells: { A1: 'cat', A2: 'the cat sat', B1: 'dog' } });
    function Editor() {
        const [book, setBook] = useState<Book | null>(null);
        seen.controller = useSheetSearchController(workbook, book, canWrite);
        return createElement(Workbook, { ref: workbook, ...data, allowEdit: canWrite, onChange: setBook });
    }
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(createElement(Editor)));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const controller = () => {
        if (!seen.controller) throw new Error('no controller');
        return seen.controller;
    };
    const value = (row: number, column: number) => workbook.current?.book().sheet('s1')?.value(row, column);
    async function run<T>(call: () => T | undefined): Promise<T> {
        let out: T | undefined;
        await act(async () => {
            out = call();
        });
        if (out === undefined) throw new Error('no answer');
        return out;
    }
    return { controller, value, run, undo: () => act(async () => workbook.current?.undo()) };
}

test("a writer's replace rewrites the one matched cell and leaves the other match, and undo puts it back", async () => {
    const { controller, value, run, undo } = await mount(true);
    expect(controller().canReplace).toBe(true);
    const [first] = controller().search('cat', OPTS);
    if (!first) throw new Error('no match');
    const left = await run(() => controller().replace?.(first.id, 'cat', 'cow', OPTS, false));
    expect(value(0, 0)).toBe('cow');
    expect(value(1, 0)).toBe('the cat sat');
    expect(left.map((match) => match.label)).toEqual(['the cat sat']);
    await undo();
    expect(value(0, 0)).toBe('cat');
});

test("a writer's Replace all rewrites every match, says how many, and is one undo step", async () => {
    const { controller, value, run, undo } = await mount(true);
    const { replaced, matches } = await run(() => controller().replaceAll?.('cat', 'cats', OPTS, false));
    expect(replaced).toBe(2);
    expect(matches.map((match) => match.label)).toEqual(['cats', 'the cats sat']);
    expect([value(0, 0), value(1, 0), value(0, 1)]).toEqual(['cats', 'the cats sat', 'dog']);
    await undo();
    expect([value(0, 0), value(1, 0)]).toEqual(['cat', 'the cat sat']);
});

test("a viewer's controller offers no replace, and a replace that reaches it writes nothing", async () => {
    const { controller, value, run } = await mount(false);
    expect(controller().canReplace).toBe(false);
    const [first] = controller().search('cat', OPTS);
    if (!first) throw new Error('no match');
    await run(() => controller().replace?.(first.id, 'cat', 'cow', OPTS, false));
    const { replaced } = await run(() => controller().replaceAll?.('cat', 'cow', OPTS, false));
    expect(replaced).toBe(0);
    expect([value(0, 0), value(1, 0)]).toEqual(['cat', 'the cat sat']);
});
