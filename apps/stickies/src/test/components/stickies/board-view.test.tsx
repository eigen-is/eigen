// What one window of a board reads, a window of another size shows with the same card at the top of every column, and a
// mouse on one board stands on the same card, title or gap of the other. The columns are the real ones, on a layout
// this file makes up, since happy-dom lays nothing out.

import { afterAll, describe, expect, mock, test } from 'bun:test';
import type { CommentCard } from '@workspace/lib/types/comments';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => undefined }));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));
const { DndContext } = await import('@dnd-kit/core');
const { SortableContext } = await import('@dnd-kit/sortable');
const { boardView } = await import('../../../components/stickies/board-view');
const { Column } = await import('../../../components/stickies/column');

const HEADER = 40;
const PADDING = 24;
const GAP = 8;
const COUNT = 10;

// Every column has ten cards, of 100 px unless a test says otherwise.
const cardId = (column: string, index: number) => `${column}-${index}`;
const columnNames = (count = 8) => Array.from({ length: count }, (_, index) => `c${index}`);

type Screen = {
    width: number;
    height: number;
    columns?: string[];
    // The cards the board holds, and those its filter shows.
    held?: (column: string, index: number) => boolean;
    shown?: (id: string) => boolean;
    cardHeight?: number;
    // A phone's column fills the screen but for its margins.
    phone?: boolean;
    state?: Record<string, unknown>;
    // The card whose dialog is open.
    openCardId?: string;
};

async function openBoard({
    width,
    height,
    columns = columnNames(),
    held = () => true,
    shown = () => true,
    cardHeight = 100,
    phone = false,
    state = {},
    openCardId,
}: Screen) {
    const cardsOf = (column: string): CommentCard[] =>
        Array.from({ length: COUNT }, (_, index) => index)
            .filter((index) => held(column, index))
            .map((index) => cardId(column, index))
            .map((id) => ({ id, chatName: `chat-${id}`, title: id, description: '' }));
    const board = {
        columnOrder: columns,
        columns: Object.fromEntries(
            columns.map((id) => [id, { id, title: id, taskIds: cardsOf(id).map((card) => card.id) }]),
        ),
    };
    const columnCards = Object.fromEntries(columns.map((id) => [id, cardsOf(id).filter((card) => shown(card.id))]));
    const scrollerRef: { current: HTMLDivElement | null } = { current: null };
    const rowRef: { current: HTMLDivElement | null } = { current: null };
    const nothing = () => {};
    const cardRef = { current: openCardId };
    const opened: (string | null)[] = [];
    const cardIds = new Set(columns.flatMap((id) => board.columns[id].taskIds));
    await renderInDocument(
        <DndContext>
            <div ref={scrollerRef}>
                <div ref={rowRef}>
                    <SortableContext items={columns}>
                        {columns.map((id) => (
                            <Column
                                key={id}
                                column={board.columns[id]}
                                cards={columnCards[id]}
                                entryByChatName={new Map()}
                                unreadChatNames={new Set()}
                                canWrite
                                onAddCard={nothing}
                                onEditColumn={nothing}
                                isMobile={phone}
                            />
                        ))}
                    </SortableContext>
                </div>
            </div>
        </DndContext>,
    );
    const scroller = scrollerRef.current;
    const row = rowRef.current;
    if (!scroller || !row) throw new Error('no board');

    const margin = phone ? width * 0.04 : 6;
    const columnWidth = phone ? width * 0.92 : 280;
    const pitch = columnWidth + 2 * margin;
    const size = (element: Element, sizes: Record<string, () => number>) => {
        for (const [key, get] of Object.entries(sizes))
            Object.defineProperty(element, key, { configurable: true, get });
    };
    const placeAt = (element: Element, rect: () => [left: number, top: number, width: number, height: number]) => {
        element.getBoundingClientRect = () => new DOMRect(...rect());
    };
    placeAt(scroller, () => [0, 0, width, height]);
    size(scroller, { clientWidth: () => width, scrollWidth: () => Math.max(width, columns.length * pitch) });
    placeAt(row, () => [-scroller.scrollLeft, 0, columns.length * pitch, height]);
    const lists = new Map<string, Element>();
    for (const [index, id] of columns.entries()) {
        const column = row.children[index];
        const list = column.children[1];
        lists.set(id, list);
        const left = () => index * pitch + margin - scroller.scrollLeft;
        placeAt(column, () => [left(), 0, columnWidth, height]);
        placeAt(list, () => [left(), HEADER, columnWidth, height - HEADER]);
        const cards = [...list.querySelectorAll('[data-search-anchor]')].map((tile) => tile.parentElement);
        const content = PADDING + cards.length * (cardHeight + GAP) + 40;
        size(list, {
            clientHeight: () => height - HEADER,
            scrollHeight: () => Math.max(height - HEADER, content),
        });
        for (const [nth, card] of cards.entries()) {
            if (!card) throw new Error('no card');
            const top = () => HEADER + PADDING + nth * (cardHeight + GAP) - list.scrollTop;
            placeAt(card, () => [left() + 12, top(), columnWidth - 24, cardHeight]);
        }
    }
    const listOf = (column: string) => {
        const list = lists.get(column);
        if (!list) throw new Error(`no column ${column}`);
        return list;
    };
    return {
        ...boardView({
            scrollerRef,
            rowRef,
            board,
            columnCards,
            myState: () => state,
            cardRef,
            canOpenCard: (id) => cardIds.has(id),
            setOpenCardId: (id) => opened.push(id),
        }),
        state,
        // The cards it was told to open, and null for a close.
        opened,
        scroller,
        listOf,
        // Where a card's top is on the screen, under the column's title.
        cardTop: (id: string) => {
            const tile = scroller.querySelector(`[data-search-anchor="card:${id}"]`)?.parentElement;
            return tile ? tile.getBoundingClientRect().top - HEADER : null;
        },
        columnLeft: (column: string) => columns.indexOf(column) * pitch + margin - scroller.scrollLeft,
        pitch,
    };
}
type Board = Awaited<ReturnType<typeof openBoard>>;

// What `leader` sends, as it comes in over the wire.
const sent = (leader: Board, moved: 'mouse' | 'cursor' = 'cursor') =>
    JSON.parse(JSON.stringify({ ...leader.state, view: leader.view.read(moved) }));

function follow({ view }: Board, state: Record<string, unknown>) {
    const parsed = view.parse(state);
    const place = parsed && view.resolve(parsed);
    if (place) view.show(place);
    return place;
}

const DESKTOP = { width: 1_440, height: 900 };
const LAPTOP = { width: 1_000, height: 600 };
const PHONE = { width: 390, height: 700, phone: true, cardHeight: 140 };

describe('the view of a board', () => {
    test('a window of the same size shows exactly the same, at the start of the board and in the middle', async () => {
        for (const scrollLeft of [0, 594]) {
            const anna = await openBoard(DESKTOP);
            const tom = await openBoard(DESKTOP);
            anna.scroller.scrollLeft = scrollLeft;
            anna.listOf('c1').scrollTop = 150;
            tom.listOf('c4').scrollTop = 90;
            follow(tom, sent(anna));
            expect(tom.scroller.scrollLeft).toBe(scrollLeft);
            expect(tom.listOf('c1').scrollTop).toBeCloseTo(150, 1);
            expect(tom.listOf('c4').scrollTop).toBe(0);
        }
    });

    test.each([
        ['a smaller window', LAPTOP, 100],
        ['a phone with taller cards', PHONE, 140],
    ])('%s has the same card at the top of every column, also off its screen', async (_, size, cardHeight) => {
        const anna = await openBoard({ ...DESKTOP, height: 500 });
        anna.scroller.scrollLeft = 594;
        for (const [index, column] of ['c0', 'c2', 'c4', 'c7'].entries()) {
            anna.listOf(column).scrollTop = PADDING + index * 108 + 50;
        }
        const tom = await openBoard(size);
        const place = follow(tom, sent(anna));
        // Half of card 0 is gone, half of card 1, and so on.
        for (const [index, column] of ['c0', 'c2', 'c4', 'c7'].entries()) {
            expect(tom.cardTop(cardId(column, index))).toBeCloseTo(-cardHeight / 2, 1);
        }
        // c4 is in the middle of both.
        expect(tom.columnLeft('c4') + (size.width === 390 ? 0.92 * 390 : 280) / 2).toBeCloseTo(size.width / 2, 6);
        // And it stands still there.
        expect(tom.view.current().at).toEqual(place?.at ?? {});
        expect(follow(tom, sent(anna))).toEqual(place);
    });

    test('a column that ends sooner here stops at its end', async () => {
        const anna = await openBoard({ ...DESKTOP, height: 300 });
        anna.listOf('c1').scrollTop = 800;
        const tom = await openBoard({ ...DESKTOP, height: 900 });
        const list = tom.listOf('c1');
        follow(tom, sent(anna));
        expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
    });

    test('a card the filter hides gives its place to the next one that shows', async () => {
        const anna = await openBoard({ ...DESKTOP, height: 500 });
        anna.listOf('c1').scrollTop = PADDING + 2 * 108 + 50;
        const tom = await openBoard({ ...DESKTOP, height: 300, shown: (id) => !['c1-2', 'c1-3'].includes(id) });
        follow(tom, sent(anna));
        expect(tom.cardTop('c1-4')).toBe(0);
        const last = await openBoard({ ...DESKTOP, height: 200, shown: (id) => ['c1-0', 'c1-1'].includes(id) });
        const list = last.listOf('c1');
        follow(last, sent(anna));
        expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
    });

    test('a column or a card that is gone leaves things where they are', async () => {
        const anna = await openBoard({ ...DESKTOP, height: 500 });
        anna.scroller.scrollLeft = 594;
        anna.listOf('c1').scrollTop = 300;
        anna.listOf('c2').scrollTop = 300;
        const tom = await openBoard({
            ...LAPTOP,
            columns: columnNames().filter((id) => id !== 'c4'),
            held: (column, index) => column !== 'c1' || index !== 2,
        });
        tom.scroller.scrollLeft = 77;
        tom.listOf('c1').scrollTop = 33;
        follow(tom, sent(anna));
        expect(tom.scroller.scrollLeft).toBe(77);
        expect(tom.listOf('c1').scrollTop).toBe(33);
        expect(tom.listOf('c2').scrollTop).toBeCloseTo(300, 1);
    });

    test('a board of very many scrolled columns leaves out the farthest and stays under what a state may hold', async () => {
        const columns = Array.from({ length: 260 }, (_, index) => `column-with-an-id-like-copies-have-${index}`);
        const anna = await openBoard({ ...DESKTOP, height: 300, columns });
        for (const id of columns) anna.listOf(id).scrollTop = 200;
        anna.scroller.scrollLeft = 130 * anna.pitch;
        const { view } = sent(anna);
        expect(JSON.stringify(view).length).toBeLessThan(14_000);
        const kept = Object.keys(view.columns);
        expect(kept).toContain(columns[125]);
        expect(kept).toContain(columns[140]);
        expect(kept).not.toContain(columns[0]);
        expect(kept).not.toContain(columns[259]);
    });

    test('how far a move is counts the columns on this screen, not one nobody sees', async () => {
        const { view } = await openBoard(LAPTOP);
        const from = view.current().at;
        const far = { ...from, 'column:c7': 5_000 };
        expect(view.distance?.(from, far)).toBe(0);
        expect(view.distance?.(from, { ...far, 'column:c1': 40 })).toBe(40);
        expect(view.distance?.(from, { ...far, board: 1_300 })).toBe(5_000);
    });

    test('a board without a size sends nothing and goes nowhere', async () => {
        const hidden = await openBoard({ width: 0, height: 0 });
        const anna = await openBoard(DESKTOP);
        expect(hidden.view.read('mouse')).toBeNull();
        expect(follow(hidden, sent(anna))).toBeNull();
    });

    const right = { column: 'c1', columns: { c1: { card: 'c1-1', part: 0.5 } }, keep: null };
    test.each([
        ['no view', undefined],
        ['a view of another shape', ['c1']],
        ['a column that is no text', { ...right, column: 7 }],
        ['no columns', { column: 'c1' }],
        ['a column that is no record', { ...right, columns: { c1: 'c1-1' } }],
        ['a card that is no text', { ...right, columns: { c1: { card: null, part: 0 } } }],
        ['an open card that is no text', { ...right, card: 7 }],
        ['a part that is text', { ...right, columns: { c1: { card: 'c1-1', part: '0.5' } } }],
        ['a part that is not finite', { ...right, columns: { c1: { card: 'c1-1', part: Number.NaN } } }],
    ])('%s is no view', async (_, view) => {
        const tom = await openBoard(LAPTOP);
        expect(tom.view.parse({ view: right })).not.toBeNull();
        expect(tom.view.parse({ view })).toBeNull();
    });

    test('a number out of any range goes no further than the board does', async () => {
        const tom = await openBoard(LAPTOP);
        const list = tom.listOf('c1');
        follow(tom, { view: { ...right, columns: { c1: { card: 'c1-1', part: 1e300 } } } });
        expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
    });
});

describe('the open card', () => {
    test('opens, switches and closes with theirs, each once, though the page takes a while to do it', async () => {
        const tom = await openBoard(LAPTOP);
        for (const openCardId of ['c1-2', 'c1-2', 'c4-1', undefined, undefined]) {
            follow(tom, sent(await openBoard({ ...DESKTOP, openCardId })));
        }
        expect(tom.opened).toEqual(['c1-2', 'c4-1', null]);
    });

    test('a card the filter hides opens too', async () => {
        const tom = await openBoard({ ...LAPTOP, shown: (id) => id !== 'c1-2' });
        follow(tom, sent(await openBoard({ ...DESKTOP, openCardId: 'c1-2' })));
        expect(tom.opened).toEqual(['c1-2']);
    });

    test('a card that is not on this board opens nothing, and leaves the one that is open', async () => {
        const anna = sent(await openBoard({ ...DESKTOP, openCardId: 'c1-2' }));
        for (const openCardId of [undefined, 'c0-1']) {
            const tom = await openBoard({ ...LAPTOP, held: (_, index) => index !== 2, openCardId });
            expect(follow(tom, anna)).not.toBeNull();
            expect(tom.opened).toEqual([]);
        }
    });

    // The page closes the dialog of a deleted card itself, and a second close would go back past the board.
    test('a card that was deleted while it was open is not closed again', async () => {
        const tom = await openBoard({ ...LAPTOP, held: (_, index) => index !== 2, openCardId: 'c1-2' });
        follow(tom, sent(await openBoard(DESKTOP)));
        expect(tom.opened).toEqual([]);
    });

    test('a card they drag is not an open one', async () => {
        const tom = await openBoard(LAPTOP);
        follow(tom, sent(await openBoard({ ...DESKTOP, state: { selection: ['c1-2'] } })));
        expect(tom.opened).toEqual([]);
    });
});

describe('a smaller screen keeps what they moved last in view', () => {
    // The mouse at a point of the leader's window, which the same window then sends its view with.
    async function annaAt(clientX: number, clientY: number, size: Screen = DESKTOP) {
        const state: Record<string, unknown> = {};
        const anna = await openBoard({ ...size, state });
        state.mouse = anna.mouseAt(clientX, clientY);
        return anna;
    }

    test('a mouse in a column beside the screen brings that column in, and one that shows moves nothing', async () => {
        const tom = await openBoard(LAPTOP);
        const inTheMiddle = await annaAt(720, 300);
        follow(tom, sent(inTheMiddle, 'mouse'));
        expect(tom.scroller.scrollLeft).toBe(0);
        const atTheRight = await annaAt(1_300, 300);
        follow(tom, sent(atTheRight, 'mouse'));
        // The whole of c4, whose right end is off Anna's screen.
        expect(tom.scroller.scrollLeft).toBe(5 * tom.pitch - LAPTOP.width);
    });

    test('a phone goes to the whole column with the mouse, also when they see a part of it', async () => {
        const tom = await openBoard(PHONE);
        follow(tom, sent(await annaAt(1_295, 300, { ...DESKTOP, width: 1_300 }), 'mouse'));
        expect(tom.scroller.scrollLeft).toBeCloseTo(4 * 390, 6);
        follow(tom, sent(await annaAt(720, 300), 'mouse'));
        expect(tom.scroller.scrollLeft).toBeCloseTo(2 * 390, 6);
        follow(tom, sent(await annaAt(720, 300), 'cursor'));
        expect(tom.scroller.scrollLeft).toBeCloseTo(390, 6);
    });

    test('a lower screen scrolls the column with the mouse, and a mouse on a title scrolls none', async () => {
        const tom = await openBoard(LAPTOP);
        const low = await annaAt(400, 750);
        follow(tom, sent(low, 'mouse'));
        const arrow = tom.placeMouse(sent(low, 'mouse').mouse);
        expect(arrow?.y).toBeCloseTo(LAPTOP.height - 32, 0);
        expect(tom.listOf('c0').scrollTop).toBe(0);
        follow(tom, sent(await annaAt(400, 20), 'mouse'));
        expect(tom.listOf('c1').scrollTop).toBe(0);
    });

    test.each([
        ['the start', 0],
        ['the middle', 664],
        // Beyond what any column in the middle asks for.
        ['the end', 8 * 292 - 1_300],
    ])('a window of the same size never moves for a mouse at its edge, at %s of the board', async (_, scrollLeft) => {
        const size = { ...DESKTOP, width: 1_300 };
        for (const clientX of [0, 1_299]) {
            const tom = await openBoard(size);
            const state: Record<string, unknown> = {};
            const anna = await openBoard({ ...size, state });
            anna.scroller.scrollLeft = scrollLeft;
            state.mouse = anna.mouseAt(clientX, 899);
            follow(tom, sent(anna, 'mouse'));
            expect(tom.scroller.scrollLeft).toBeCloseTo(scrollLeft, 1);
            expect(tom.listOf('c4').scrollTop).toBeCloseTo(0, 1);
        }
    });

    test('the card they opened counts too, and one they scrolled away from does not', async () => {
        const anna = await openBoard({ ...DESKTOP, state: { selection: ['c0-7'] } });
        const tom = await openBoard(LAPTOP);
        const phone = await openBoard(PHONE);
        const state = sent(anna, 'cursor');
        follow(tom, state);
        follow(phone, state);
        expect(phone.scroller.scrollLeft).toBe(0);
        expect(tom.listOf('c0').scrollTop).toBeGreaterThan(0);
        anna.listOf('c0').scrollTop = 1_000;
        anna.scroller.scrollLeft = 594;
        expect(sent(anna, 'cursor').view.keep).toBeUndefined();
    });

    test('a broken mouse leaves the view as it is without one', async () => {
        const anna = await annaAt(1_300, 300);
        const tom = await openBoard(LAPTOP);
        follow(tom, { ...sent(anna, 'mouse'), mouse: { on: 'card', id: 'c4-1', x: 'a', y: 0, past: 0 } });
        expect(tom.scroller.scrollLeft).toBe(0);
    });
});

describe('the mouse on a board', () => {
    // Over the wire from one board to the other, both with c1 scrolled the same way.
    async function across(clientX: number, clientY: number, size: Screen = LAPTOP, scrollTop = 0) {
        const anna = await openBoard(DESKTOP);
        const tom = await openBoard(size);
        anna.listOf('c1').scrollTop = scrollTop;
        follow(tom, sent(anna));
        return tom.placeMouse(JSON.parse(JSON.stringify(anna.mouseAt(clientX, clientY))));
    }

    test.each([
        ['on a card', 400, 100],
        ['between two cards', 400, 168],
        ['over the first card', 400, 50],
        ['on a title', 400, 15],
        ['between two columns', 292, 100],
        ['left of the first column', 2, 100],
    ])('%s it is at the same spot of the same thing', async (_, x, y) => {
        const arrow = await across(x, y);
        expect(arrow?.x).toBeCloseTo(x, 1);
        expect(arrow?.y).toBeCloseTo(y, 1);
    });

    test('under the last card and right of the last column it is as far from them', async () => {
        const few = { columns: ['c0', 'c1'], held: (_: string, index: number) => index < 2 };
        const anna = await openBoard({ ...DESKTOP, ...few });
        const tom = await openBoard({ ...LAPTOP, ...few });
        const arrow = tom.placeMouse(anna.mouseAt(900, 500) ?? {});
        expect(arrow?.x).toBeCloseTo(900, 0);
        expect(arrow?.y).toBeCloseTo(500, 1);
    });

    test('in a column without cards it is as far under the title', async () => {
        const anna = await openBoard({ ...DESKTOP, held: () => false });
        const tom = await openBoard({ ...LAPTOP, held: () => false });
        expect(tom.placeMouse(anna.mouseAt(400, 300) ?? {})?.y).toBe(300);
    });

    test('on a phone it is at the same part of the card', async () => {
        const arrow = await across(438, 114, PHONE);
        // The middle of c1's first card, which the phone has in its middle.
        expect(arrow?.x).toBeCloseTo(195, 6);
        expect(arrow?.y).toBe(HEADER + PADDING + 70);
    });

    test('it hides on a card that is scrolled away, filtered out or gone', async () => {
        const anna = await openBoard(DESKTOP);
        const mouse = anna.mouseAt(400, 100) ?? {};
        const tom = await openBoard(LAPTOP);
        expect(tom.placeMouse(mouse)).not.toBeNull();
        tom.listOf('c1').scrollTop = 200;
        expect(tom.placeMouse(mouse)).toBeNull();
        expect((await openBoard({ ...LAPTOP, shown: (id) => id !== 'c1-0' })).placeMouse(mouse)).toBeNull();
        expect((await openBoard({ ...LAPTOP, columns: ['c0'] })).placeMouse(mouse)).toBeNull();
    });

    test.each([
        ['another thing than a card or a column', { on: 'x', id: 'c1', x: 0, y: 0, past: 0 }],
        ['no id', { on: 'card', x: 0, y: 0, past: 0 }],
        ['a number that is text', { on: 'card', id: 'c1-0', x: '0', y: 0, past: 0 }],
        ['a number that is not finite', { on: 'card', id: 'c1-0', x: 0, y: Number.POSITIVE_INFINITY, past: 0 }],
        ['a number that is missing', { on: 'card', id: 'c1-0', x: 0, y: 0 }],
    ])('%s is no mouse', async (_, mouse) => {
        expect((await openBoard(LAPTOP)).placeMouse(mouse)).toBeNull();
    });
});
