// What one window of a doc reads, a window of another size, text width or zoom shows with the same place at the top,
// also while someone types above it, and what another client sends counts only when it is right.
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { offlinePresence } from '@workspace/ui/test/awareness-peers';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const Y = await import('yjs');
const { Editor } = await import('@tiptap/react');
const { docEditorOptions } = await import('../../../components/docs/doc-editor');
const { createDocUndoManager } = await import('../../../components/docs/page-setup');
const { followedPage } = await import('../../../components/docs/page-view');

// The layout happy-dom lacks: text that breaks at the column's width in lines of 20 px, 10 px under each block, rows of
// 30 px, and a page that starts 100 px down the scroll box.
const PAGE_TOP = 100;
const GAP = 10;
const LINE = 20;
const ROW = 30;
type Size = { width: number; height: number; column?: number; scale?: number; tableWidth?: number };
type Box = { left: number; top: number; width: number; height: number };

const screens: { root: HTMLElement; boxes: () => Map<Element, Box>; destroy: () => void }[] = [];
let measured = 0;
const measure = spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    measured++;
    const box = screens
        .find(({ root }) => root.contains(this))
        ?.boxes()
        .get(this);
    return new DOMRect(box?.left ?? 0, box?.top ?? 0, box?.width ?? 0, box?.height ?? 0);
});

async function openScreen(yDoc: InstanceType<typeof Y.Doc>, size: Size) {
    const { width, height, column = 600, scale = 1 } = size;
    const root = document.body.appendChild(document.createElement('div'));
    const provider = offlinePresence();
    const editor: InstanceType<typeof Editor> = new Editor({
        element: root.appendChild(document.createElement('div')),
        ...docEditorOptions({
            yDoc,
            editable: true,
            target: { undoManager: createDocUndoManager(yDoc), cardIds: () => new Set() },
            caret: { provider, user: { name: 'Anna', color: '#0033aa', userId: 'anna' } },
            coarsePointer: false,
            media: () => {
                throw new Error('no media here');
            },
            editor: () => editor,
        }),
    });
    const body = editor.view.dom;
    const left = (width - column * scale) / 2;

    // Drawn anew for each doc, and moved by the scroll.
    let drawn: { doc: unknown; page: Map<Element, Box>; bottom: number } | null = null;
    const draw = () => {
        if (drawn?.doc === editor.state.doc) return drawn;
        const page = new Map<Element, Box>();
        let y = 0;
        const stack = (parent: Element) => {
            for (const element of parent.children) {
                const top = y;
                if (element.matches('.tableWrapper, ul, li, tr')) {
                    if (element.matches('tr')) y += ROW;
                    else stack(element.querySelector('tbody') ?? element);
                } else if (element.matches('hr')) y += 1;
                // A widget draws no box.
                else if (element.matches('.ProseMirror-widget')) continue;
                else y += LINE * Math.max(1, Math.ceil(((element.textContent?.length ?? 0) * LINE) / 2 / column));
                page.set(element, { left: 0, top, width: column, height: y - top });
                if (element.parentElement === body) y += GAP;
            }
        };
        stack(body);
        drawn = { doc: editor.state.doc, page, bottom: y };
        return drawn;
    };
    const boxes = () => {
        const page = draw().page;
        const moved = new Map<Element, Box>([[root, { left: 0, top: 50, width, height }]]);
        const pageTop = 50 + PAGE_TOP - root.scrollTop;
        moved.set(body, { left, top: pageTop, width: column * scale, height: draw().bottom * scale });
        for (const [element, box] of page)
            moved.set(element, {
                left: left + box.left * scale,
                top: pageTop + box.top * scale,
                width: box.width * scale,
                height: box.height * scale,
            });
        return moved;
    };
    const layOut = (element: Element, sizes: Record<string, () => number>) => {
        for (const [name, get] of Object.entries(sizes))
            Object.defineProperty(element, name, { configurable: true, get });
    };
    layOut(root, {
        clientWidth: () => width,
        clientHeight: () => size.height,
        scrollHeight: () => PAGE_TOP + draw().bottom * scale + 400,
    });
    layOut(body, { offsetWidth: () => column });
    for (const table of body.querySelectorAll('.tableWrapper'))
        layOut(table, { clientWidth: () => size.tableWidth ?? column, scrollWidth: () => 2_000 });

    const destroy = () => {
        editor.destroy();
        provider.destroy();
    };
    screens.push({ root, boxes, destroy });
    await waitUntil(() => editor.isInitialized, 'the editor');
    const followed = followedPage(editor, provider, { current: root });
    // The element at the top of the screen and how far down it that is, in page px.
    const atTop = () => {
        const above = [...draw().page.keys()].filter((element) => {
            const box = boxes().get(element);
            return box && box.top <= 50.5 && !element.matches('.tableWrapper, ul, li');
        });
        const element = above.at(-1) ?? body.firstElementChild;
        const box = element && boxes().get(element);
        return { text: element?.textContent?.slice(0, 12), down: box ? Math.round((50 - box.top) / scale) : null };
    };
    return { ...followed, editor, provider, root, size, boxes, atTop };
}
afterAll(() => measure.mockRestore());

type Screen = Awaited<ReturnType<typeof openScreen>>;

afterEach(() => {
    for (const { root, destroy } of screens.splice(0)) {
        destroy();
        root.remove();
    }
});

const paragraph = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const words = (name: string, count: number) => `${name} ${'word '.repeat(count)}`;
const cell = (text: string): JSONContent => ({ type: 'tableCell', content: [paragraph(text)] });
const CONTENT: JSONContent[] = [
    paragraph(words('one', 60)),
    { type: 'horizontalRule' },
    paragraph(words('two', 200)),
    {
        type: 'table',
        content: Array.from({ length: 40 }, (_, row) => ({
            type: 'tableRow',
            content: [cell(`row ${row} a`), cell('b')],
        })),
    },
    {
        type: 'bulletList',
        content: Array.from({ length: 20 }, (_, item) => ({
            type: 'listItem',
            content: [paragraph(words(`item ${item}`, 5))],
        })),
    },
    ...Array.from({ length: 30 }, (_, index) => paragraph(words(`text ${index}`, index * 9))),
];

async function openTwo(leader: Size, follower: Size, content = CONTENT) {
    const annasDoc = new Y.Doc();
    const anna = await openScreen(annasDoc, leader);
    anna.editor.commands.setContent({ type: 'doc', content });
    const tomsDoc = new Y.Doc();
    Y.applyUpdate(tomsDoc, Y.encodeStateAsUpdate(annasDoc));
    const tom = await openScreen(tomsDoc, follower);
    // The two mounted before their content was there.
    for (const { editor, size } of [anna, tom])
        for (const table of editor.view.dom.querySelectorAll('.tableWrapper'))
            for (const [name, width] of [
                ['clientWidth', size.tableWidth ?? 600],
                ['scrollWidth', 2_000],
            ] as const)
                Object.defineProperty(table, name, { configurable: true, value: width });
    return { anna, tom, send: () => Y.applyUpdate(tomsDoc, Y.encodeStateAsUpdate(annasDoc)) };
}

// As it comes in over the wire.
const sent = (anna: Screen, moved: 'mouse' | 'cursor' = 'cursor') =>
    JSON.parse(JSON.stringify({ view: anna.view.read(moved) }));

function follow(tom: Screen, state: Record<string, unknown>) {
    const view = tom.view.parse(state);
    const place = view && tom.view.resolve(view);
    if (place) tom.view.show(place);
    return place;
}

const DESKTOP = { width: 1_400, height: 900 };

describe('the view', () => {
    // The scroll of the first window, and what is at the top there.
    test.each([
        ['the middle of a paragraph', 400, 'two word wor'],
        ['the space under a block', 225, 'one word wor'],
        ['a row of a long table', 1_000, 'row 13 ab'],
        ['an item of a list', 1_850, 'item 2 word '],
    ])('%s goes to the top of a smaller and scaled screen, which then stands still', async (_, scroll, text) => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 390, height: 700, scale: 0.6 });
        anna.root.scrollTop = scroll;
        expect(anna.atTop().text).toBe(text);
        const place = follow(tom, sent(anna));
        expect(tom.atTop().text).toBe(text);
        expect(Math.abs((tom.atTop().down ?? 99) - (anna.atTop().down ?? 0))).toBeLessThanOrEqual(1);
        expect(tom.view.current().at.y).toBeCloseTo(place?.at.y ?? Number.NaN, 0);
    });

    test('at the top of the page, above every block, the other screen is there too', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 1_000, height: 500 });
        tom.root.scrollTop = 900;
        expect(follow(tom, sent(anna))?.at.y).toBeCloseTo(0, 1);
    });

    test('a page-less doc in another text width shows the same paragraph, as far down', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 390, height: 700, column: 300 });
        anna.root.scrollTop = 400;
        follow(tom, sent(anna));
        expect(tom.atTop().text).toBe('two word wor');
        expect(anna.atTop().down).toBe(159);
        expect(tom.atTop().down).toBe(318);
    });

    test('someone who types above moves the scroll and not the place, with no new view', async () => {
        const { anna, tom, send } = await openTwo(DESKTOP, DESKTOP);
        anna.root.scrollTop = 1_000;
        const view = tom.view.parse(sent(anna));
        const before = view && tom.view.resolve(view);
        anna.editor.commands.insertContentAt(0, [paragraph(words('new', 100)), paragraph('newer')]);
        send();
        const after = view && tom.view.resolve(view);
        expect((after?.at.y ?? 0) - (before?.at.y ?? 0)).toBeGreaterThan(100);
        if (after) tom.view.show(after);
        expect(tom.atTop().text).toBe('row 13 ab');
    });

    test.each([
        ['someone else', false],
        ['this tab, whose undo keeps it', true],
    ])('a block deleted by %s leaves this screen where it is', async (_, here) => {
        const { anna, tom, send } = await openTwo(DESKTOP, DESKTOP);
        anna.root.scrollTop = 400;
        const state = sent(anna);
        expect(follow(tom, state)).not.toBeNull();
        const { editor } = here ? tom : anna;
        const { doc } = editor.state;
        const start = doc.child(0).nodeSize + doc.child(1).nodeSize;
        editor.commands.deleteRange({ from: start, to: start + doc.child(2).nodeSize });
        send();
        expect(follow(tom, state)).toBeNull();
        expect(tom.root.scrollTop).toBeCloseTo(400, 0);
    });

    test('a deleted block is gone, also when the next one is drawn in its place', async () => {
        const texts = ['zero', 'one', 'two', 'three'].map((name) => paragraph(words(name, 60)));
        const { anna, tom, send } = await openTwo(DESKTOP, DESKTOP, texts);
        anna.root.scrollTop = 250;
        const state = sent(anna);
        expect(follow(tom, state)).not.toBeNull();
        const { doc } = anna.editor.state;
        const start = doc.child(0).nodeSize;
        anna.editor.commands.deleteRange({ from: start, to: start + doc.child(1).nodeSize });
        anna.editor.commands.insertContentAt(start + 1, 'changed ');
        send();
        expect(follow(tom, state)).toBeNull();
    });

    test("a block of the header's is no place in the body", async () => {
        const yDoc = new Y.Doc();
        const paragraph = new Y.XmlElement('paragraph');
        yDoc.getXmlFragment('header').insert(0, [paragraph]);
        const screen = await openScreen(yDoc, DESKTOP);
        const { client, clock } = paragraph._item?.id ?? {};
        expect(follow(screen, { view: { block: { client, clock }, part: 0 } })).toBeNull();
    });

    test("a peer's caret between two blocks is no block", async () => {
        const { anna } = await openTwo(DESKTOP, DESKTOP);
        anna.root.scrollTop = 235;
        const view = anna.view.read('cursor');
        const caret = document.createElement('span');
        caret.className = 'ProseMirror-widget';
        anna.editor.view.dom.children[2].before(caret);
        expect(anna.view.read('cursor')).toEqual(view);
    });

    test('a doc that is not on the screen reads nothing and goes nowhere', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 390, height: 0 });
        expect(tom.view.read('cursor')).toBeNull();
        expect(tom.mouseAt(10, 10)).toBeNull();
        expect(follow(tom, sent(anna))).toBeNull();
    });

    test('a doc of 3,000 paragraphs is measured at a few of them', async () => {
        const many = Array.from({ length: 3_000 }, (_, index) => paragraph(`p${index}`));
        const { anna, tom } = await openTwo(DESKTOP, DESKTOP, many);
        anna.root.scrollTop = 40_000;
        const state = sent(anna);
        measured = 0;
        anna.view.read('cursor');
        expect(measured).toBeLessThan(150);
        const view = tom.view.parse(state);
        if (!view) throw new Error('no view');
        measured = 0;
        tom.view.resolve(view);
        expect(measured).toBeLessThan(10);
    });

    test.each([
        ['no view', undefined],
        ['a view of another shape', ['x']],
        ['no block', { part: 0 }],
        ['a block that is text', { block: 'x', part: 0 }],
        ['an id that is no whole number', { block: { client: 1.5, clock: 0 }, part: 0 }],
        ['an id below 0', { block: { client: 1, clock: -1 }, part: 0 }],
        ['a part that is not finite', { block: { client: 1, clock: 0 }, part: null }],
    ])('%s is no view', async (_, view) => {
        const { tom } = await openTwo(DESKTOP, DESKTOP);
        expect(tom.view.parse({ view })).toBeNull();
    });

    test('a block this doc does not hold, and tables and a spot that are not right, change nothing', async () => {
        const { anna, tom } = await openTwo(DESKTOP, DESKTOP);
        tom.root.scrollTop = 300;
        expect(follow(tom, { view: { block: { client: 1, clock: 5 }, part: 0 } })).toBeNull();
        expect(tom.root.scrollTop).toBe(300);
        const { view } = sent(anna);
        const place = follow(tom, { view: { ...view, tables: [null, { block: 1 }, 'x'], keep: { x: 'a' } } });
        expect(Object.keys(place?.at ?? {})).toEqual(['y']);
    });
});

describe('a smaller screen', () => {
    test('moves on just far enough to show their mouse', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 1_000, height: 400 });
        anna.root.scrollTop = 300;
        // 600 px down a screen of 900, where the other has 400.
        anna.provider.awareness.setLocalStateField('mouse', anna.mouseAt(700, 650));
        expect(follow(tom, sent(anna, 'mouse'))?.at.y).toBeCloseTo(300 + 200 + 32, 0);
        // Their caret moved last, and it is not on the screen, as the editor has no focus.
        expect(follow(tom, sent(anna, 'cursor'))?.at.y).toBeCloseTo(300, 0);
        // The mouse rests on a place they scrolled away from.
        anna.root.scrollTop = 1_500;
        expect(follow(tom, sent(anna, 'mouse'))?.at.y).toBeCloseTo(1_500, 0);
        anna.provider.awareness.setLocalStateField('mouse', anna.mouseAt(700, 650));
        anna.root.scrollTop = 300;
        expect(follow(tom, sent(anna, 'mouse'))?.at.y).toBeCloseTo(300, 0);
    });

    test('moves on to show their caret', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 1_000, height: 400 });
        anna.root.scrollTop = 300;
        spyOn(anna.editor.view, 'hasFocus').mockReturnValue(true);
        spyOn(anna.editor.view, 'coordsAtPos').mockReturnValue({ left: 700, right: 700, top: 640, bottom: 660 });
        expect(follow(tom, sent(anna, 'cursor'))?.at.y).toBeCloseTo(300 + 200 + 32, 0);
    });
});

describe('a table wider than the text', () => {
    const tableOf = ({ editor }: Screen) => editor.view.dom.querySelector('.tableWrapper');

    test('scrolls sideways along, and further on a narrow screen to show their mouse', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 390, height: 900, tableWidth: 300 });
        anna.root.scrollTop = 1_000;
        const [annas, toms] = [tableOf(anna), tableOf(tom)];
        if (!annas || !toms) throw new Error('no table');
        annas.scrollLeft = 250;
        follow(tom, sent(anna));
        expect(toms.scrollLeft).toBe(250);
        expect(Object.values(tom.view.current().at)).toContain(250);

        // 500 px into a row that starts at the left of the column.
        anna.provider.awareness.setLocalStateField('mouse', anna.mouseAt(400 + 500, 500));
        follow(tom, sent(anna, 'mouse'));
        expect(toms.scrollLeft).toBeGreaterThan(250);
    });

    // The column runs from 400 to 1,000 in both windows.
    test.each([
        ['at the edge of the table', 999],
        ['beside the page', 1_390],
        ['left of the page', 100],
    ])('stands as theirs in a window of the same size, with their mouse %s', async (_, clientX) => {
        const { anna, tom } = await openTwo(DESKTOP, DESKTOP);
        anna.root.scrollTop = 1_000;
        const [annas, toms] = [tableOf(anna), tableOf(tom)];
        if (!annas || !toms) throw new Error('no table');
        annas.scrollLeft = 250;
        anna.provider.awareness.setLocalStateField('mouse', anna.mouseAt(clientX, 500));
        follow(tom, sent(anna, 'mouse'));
        expect(toms.scrollLeft).toBe(250);
    });

    test('that is not on their screen stays where it is here', async () => {
        const { anna, tom } = await openTwo(DESKTOP, DESKTOP);
        const toms = tableOf(tom);
        if (!toms) throw new Error('no table');
        toms.scrollLeft = 70;
        anna.root.scrollTop = 3_000;
        follow(tom, sent(anna));
        expect(toms.scrollLeft).toBe(70);
    });
});

describe('the mouse', () => {
    const overTheWire = (spot: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(spot));

    // In the first window the text column runs from 400 to 1,000, the scroll box starts 50 px down the window.
    test.each([
        ['in the text', 700, 200, 0.5],
        ["in the page's margin", 370, 200, -0.05],
        ['on the grey beside the page', 1_300, 200, 1.5],
        ['on a row of a table', 550, 800, 0.25],
        ['above the first block', 700, 60, 0.5],
    ])('%s is at the same place on a scaled page', async (_, x, y, across) => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 1_400, height: 900, scale: 0.5 });
        const spot = anna.mouseAt(x, y);
        expect(spot?.x).toBeCloseTo(across, 4);
        const place = tom.placeMouse(overTheWire(spot));
        expect(place?.x).toBeCloseTo(550 + across * 300, 1);
        expect(place?.y).toBeCloseTo(PAGE_TOP + (y - 50 - PAGE_TOP) / 2, 0);
    });

    test('beside the page stays at the edge of a screen that has no room there', async () => {
        const { anna, tom } = await openTwo(DESKTOP, { width: 390, height: 700, scale: 0.6 });
        expect(tom.placeMouse(overTheWire(anna.mouseAt(20, 300)))?.x).toBe(0);
        expect(tom.placeMouse(overTheWire(anna.mouseAt(1_390, 300)))?.x).toBe(390 - 32);
    });

    test.each([
        ['nothing', {}],
        ['a block that is no id', { block: 'x', x: 0, y: 0 }],
        ['no height', { block: { client: 1, clock: 1 }, x: 0 }],
        ['a block that is not here', { block: { client: 1, clock: 1 }, x: 0, y: 0 }],
    ])('with %s has no place', async (_, mouse) => {
        const { tom } = await openTwo(DESKTOP, DESKTOP);
        expect(tom.placeMouse(mouse)).toBeNull();
    });
});
