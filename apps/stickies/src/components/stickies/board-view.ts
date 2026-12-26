// What following someone on a board means: the column in the middle of their screen is in the middle of yours, every
// column, also one off your screen, has the same card at its top, and the card they open opens for you. A smaller screen
// moves a little further, to keep the thing they moved last in view. Their mouse is a spot on a card or on a column. All
// of it is read from the board as it is laid out now. The board's Follow hook hands `view` to useFollow and the two
// others to the arrow.

import { isRecord, readNumberIn } from '@workspace/lib/guards';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { BoardData } from '@workspace/lib/types/stickies';
import { clamp, round4, scrollToShow } from '@workspace/lib/vector';
import type { FollowView, LastMoved } from '@workspace/ui/components/collab';
import type { RefObject } from 'react';

// A spot on a card, or on a column where no card is: `x` and `y` are parts of its width and height, and `past` is how
// many pixels the spot is above (negative) or below it. A column has its title at its top, so `y` stays 0 there.
type Spot = { on: 'card' | 'column'; id: string; x: number; y: number; past: number };

type BoardView = {
    // The column in the middle.
    column: string;
    // For each column that isn't at its top, the first card in view and the part of it that is scrolled away.
    columns: Record<string, { card: string; part: number }>;
    // The card whose dialog is open.
    card?: string;
    // What a smaller screen keeps in view, while it shows on theirs. A follower reads where it is from the same presence
    // state as `kept`, so a mouse that moves doesn't send the whole view again.
    keep?: LastMoved;
    kept?: Spot | null;
};

type BoardViewArgs = {
    // The element that scrolls the board, and the row in it whose children are the columns.
    scrollerRef: RefObject<HTMLElement | null>;
    rowRef: RefObject<HTMLElement | null>;
    board: BoardData;
    // The cards each column shows, which leaves out what the filter hides.
    columnCards: Record<string, readonly CommentCard[]>;
    // This tab's own presence state, for its mouse and the card it works on.
    myState: () => Record<string, unknown> | null | undefined;
    // The card that is open here, or that Follow asked for, since the page takes a few frames to open or close one.
    cardRef: RefObject<string | undefined>;
    canOpenCard: (cardId: string) => boolean;
    setOpenCardId: (cardId: string | null) => void;
};

type ColumnNow = {
    id: string;
    element: Element;
    // Scrolls the cards, and `items` holds an element for each.
    list: Element;
    items: HTMLCollection;
    cards: readonly CommentCard[];
};

// The server drops a state over 16 KiB, which also has the person, their mouse and their card.
const MAX_VIEW_LENGTH = 12_000;
// Further than any board goes, for the numbers another client sends.
const FAR = 1e5;

const columnKey = (id: string) => `column:${id}`;

export function boardView({
    scrollerRef,
    rowRef,
    board,
    columnCards,
    myState,
    cardRef,
    canOpenCard,
    setOpenCardId,
}: BoardViewArgs): {
    view: FollowView<BoardView>;
    mouseAt: (clientX: number, clientY: number) => Spot | null;
    placeMouse: (mouse: Record<string, unknown>) => { x: number; y: number } | null;
} {
    // Null while the board has no size, such as under a phone's activity column.
    const live = () => {
        const scroller = scrollerRef.current;
        const row = rowRef.current;
        if (!scroller || !row || scroller.clientWidth === 0) return null;
        const columns = board.columnOrder.flatMap((id, index): ColumnNow[] => {
            const element = row.children.item(index);
            // A Column is its header and then its list, whose first child holds the cards.
            const list = element?.lastElementChild;
            const items = list?.firstElementChild?.children;
            return element && list && items ? [{ id, element, list, items, cards: columnCards[id] }] : [];
        });
        return columns.length > 0 ? { scroller, row, columns } : null;
    };
    type Live = NonNullable<ReturnType<typeof live>>;

    // A column with the space around it, in pixels of the board's scroll. On a phone that is one screen.
    const extentOf = ({ row, columns }: Live, { element }: ColumnNow) => {
        const { left } = row.getBoundingClientRect();
        const margin = columns[0].element.getBoundingClientRect().left - left;
        const rect = element.getBoundingClientRect();
        return { left: rect.left - left - margin, width: rect.width + 2 * margin };
    };

    // The scroll that puts a column in the middle, which can be past either end of the board.
    const middleOf = (now: Live, column: ColumnNow) => {
        const { left, width } = extentOf(now, column);
        return left + (width - now.scroller.clientWidth) / 2;
    };

    // At the start of a board several columns are as near to the middle as they get, and the last of those is in it.
    const middleColumn = (now: Live) => {
        const { scroller, columns } = now;
        const offs = columns.map((column) => {
            const middle = middleOf(now, column);
            const reached = clamp(middle, 0, scroller.scrollWidth - scroller.clientWidth);
            return {
                column,
                snapped: Math.abs(reached - scroller.scrollLeft),
                off: Math.abs(middle - scroller.scrollLeft),
            };
        });
        return offs.sort((a, b) => a.snapped - b.snapped || a.off - b.off)[0].column;
    };

    // Where a spot is in the window now. Null when its card or column is gone or hidden.
    const find = ({ columns }: Live, spot: Spot) => {
        for (const column of columns) {
            const onIt = (thing: { id: string }) => thing.id === spot.id;
            const element =
                spot.on === 'card' ? column.items.item(column.cards.findIndex(onIt)) : onIt(column) && column.element;
            if (!element) continue;
            const { top, height } = element.getBoundingClientRect();
            const { left, width } = column.element.getBoundingClientRect();
            return { column, x: left + spot.x * width, y: top + spot.y * height + spot.past };
        }
        return null;
    };

    // The same, and null too when the column is scrolled away from it.
    const findShown = (now: Live, spot: Spot) => {
        const found = find(now, spot);
        if (!found || spot.on === 'column') return found;
        const { top, bottom } = found.column.list.getBoundingClientRect();
        return found.y >= top && found.y <= bottom ? found : null;
    };

    const shows = (now: Live, moved: LastMoved) => {
        const spot = readSpot(myState() ?? {}, moved);
        const found = spot && findShown(now, spot);
        const { left, right } = now.scroller.getBoundingClientRect();
        return found ? found.x >= left && found.x <= right : false;
    };

    // The scroll of a column with the right card at its top. Null when that card is gone from it, which leaves it alone.
    const scrollFor = ({ id, list, items, cards }: ColumnNow, scrolled: BoardView['columns'][string] | undefined) => {
        if (!scrolled) return 0;
        const topOf = (index: number, part: number) => {
            const { top, height } = items[index].getBoundingClientRect();
            return top - list.getBoundingClientRect().top + list.scrollTop + part * height;
        };
        const shown = cards.findIndex((card) => card.id === scrolled.card);
        if (shown !== -1) return topOf(shown, scrolled.part);
        const all = board.columns[id].taskIds;
        const hidden = all.indexOf(scrolled.card);
        if (hidden === -1) return null;
        const after = new Set(all.slice(hidden));
        const next = cards.findIndex((card) => after.has(card.id));
        return next === -1 ? list.scrollHeight : topOf(next, 0);
    };

    const view: FollowView<BoardView> = {
        cursorField: 'selection',
        read: (moved) => {
            const now = live();
            if (!now) return null;
            const middle = middleColumn(now);
            const at = now.columns.indexOf(middle);
            const nearest = now.columns
                .map((column, index) => ({ column, far: Math.abs(index - at) }))
                .sort((a, b) => a.far - b.far);
            const columns: BoardView['columns'] = {};
            let room = MAX_VIEW_LENGTH;
            for (const { column } of nearest) {
                const { id, list, items, cards } = column;
                if (list.scrollTop <= 0 || cards.length === 0) continue;
                const { top } = list.getBoundingClientRect();
                const index = firstEndingAfter(items, top);
                const rect = items[index].getBoundingClientRect();
                const first = { card: cards[index].id, part: round4((top - rect.top) / rect.height) };
                room -= JSON.stringify({ [id]: first }).length;
                if (room < 0) break;
                columns[id] = first;
            }
            return { column: middle.id, columns, card: cardRef.current, ...(shows(now, moved) && { keep: moved }) };
        },
        parse: (state) => {
            const { view } = state;
            if (!isRecord(view) || typeof view.column !== 'string' || !isRecord(view.columns)) return null;
            const { card } = view;
            if (card !== undefined && typeof card !== 'string') return null;
            const columns: BoardView['columns'] = {};
            for (const [id, entry] of Object.entries(view.columns)) {
                const part = isRecord(entry) ? readNumberIn(entry.part, -FAR, FAR) : null;
                if (!isRecord(entry) || typeof entry.card !== 'string' || part === null) return null;
                columns[id] = { card: entry.card, part };
            }
            const kept = view.keep === 'mouse' || view.keep === 'cursor' ? readSpot(state, view.keep) : null;
            return { column: view.column, columns, card, kept };
        },
        resolve: ({ column: middleId, columns: scrolled, card, kept }) => {
            const now = live();
            if (!now) return null;
            const { scroller, row, columns } = now;
            const found = kept ? find(now, kept) : null;
            const at: Record<string, number> = {};
            const middle = columns.find(({ id }) => id === middleId);
            if (middle) {
                const end = scroller.scrollWidth - scroller.clientWidth;
                at.board = clamp(middleOf(now, middle), 0, end);
                if (found) {
                    const { left, width } = extentOf(now, found.column);
                    const x = found.x - row.getBoundingClientRect().left;
                    at.board = clamp(scrollToShow(at.board, scroller.clientWidth, x, left, left + width), 0, end);
                }
            }
            for (const column of columns) {
                const { list } = column;
                let scroll = scrollFor(column, scrolled[column.id]);
                if (scroll === null) continue;
                if (kept?.on === 'card' && found?.column === column) {
                    const y = found.y - list.getBoundingClientRect().top + list.scrollTop;
                    scroll = scrollToShow(scroll, list.clientHeight, y);
                }
                at[columnKey(column.id)] = clamp(scroll, 0, list.scrollHeight - list.clientHeight);
            }
            return { page: card === undefined || canOpenCard(card) ? card : cardRef.current, at };
        },
        current: () => {
            const now = live();
            const tops = now?.columns.map(({ id, list }) => [columnKey(id), list.scrollTop]) ?? [];
            const at = now ? { board: now.scroller.scrollLeft, ...Object.fromEntries(tops) } : {};
            return { page: cardRef.current, at };
        },
        show: ({ page, at }) => {
            const now = live();
            if (!now) return true;
            const shown = cardRef.current;
            if (page !== shown) {
                cardRef.current = page;
                // The page closes a deleted card itself, and a second close would go back past the board.
                if (page !== undefined || (shown !== undefined && canOpenCard(shown))) setOpenCardId(page ?? null);
            }
            if (at.board !== undefined) now.scroller.scrollLeft = at.board;
            for (const { id, list } of now.columns) {
                const scroll = at[columnKey(id)];
                if (scroll !== undefined) list.scrollTop = scroll;
            }
            return true;
        },
        // Only what is on the screen at the end, or a long scroll in a column nobody sees makes the whole move a jump.
        distance: (from, to) => {
            const now = live();
            if (!now) return 0;
            const { scrollLeft, clientWidth } = now.scroller;
            const start = to.board ?? scrollLeft;
            const apart = (key: string) => Math.abs((to[key] ?? 0) - (from[key] ?? 0));
            const seen = now.columns.filter((column) => {
                const { left, width } = extentOf(now, column);
                return left < start + clientWidth && left + width > start;
            });
            return Math.max(apart('board'), ...seen.map(({ id }) => apart(columnKey(id))));
        },
    };

    return {
        view,
        // Beside, between and under the cards it is the nearest card, and over them and in an empty column the column.
        mouseAt: (clientX, clientY) => {
            const now = live();
            if (!now) return null;
            const beside = now.columns.map((column) => {
                const rect = column.element.getBoundingClientRect();
                return { column, rect, off: Math.max(rect.left - clientX, clientX - rect.right) };
            });
            const { column, rect } = beside.sort((a, b) => a.off - b.off)[0];
            const x = round4((clientX - rect.left) / rect.width);
            const { list, items, cards } = column;
            if (cards.length === 0 || clientY < list.getBoundingClientRect().top) {
                return { on: 'column', id: column.id, x, y: 0, past: Math.round(clientY - rect.top) };
            }
            const index = firstEndingAfter(items, clientY);
            const card = items[index].getBoundingClientRect();
            const y = clamp((clientY - card.top) / card.height, 0, 1);
            const past = Math.round(clientY - card.top - y * card.height);
            return { on: 'card', id: cards[index].id, x, y: round4(y), past };
        },
        placeMouse: (mouse) => {
            const now = live();
            const spot = parseSpot(mouse);
            const found = now && spot && findShown(now, spot);
            if (!found) return null;
            const { left, top } = now.scroller.getBoundingClientRect();
            return { x: found.x - left, y: found.y - top };
        },
    };
}

// The first card that ends below a height of the window, or the last card. A column can have hundreds.
function firstEndingAfter(items: HTMLCollection, clientY: number): number {
    let low = 0;
    let high = items.length - 1;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (items[middle].getBoundingClientRect().bottom > clientY) high = middle;
        else low = middle + 1;
    }
    return low;
}

// The spot of what someone moved last, their mouse or the card they work on, in the presence state it is sent in.
function readSpot(state: Record<string, unknown>, moved: LastMoved): Spot | null {
    if (moved === 'mouse') return parseSpot(state.mouse);
    const card = Array.isArray(state.selection) ? state.selection[0] : null;
    return typeof card === 'string' ? { on: 'card', id: card, x: 0.5, y: 0.5, past: 0 } : null;
}

function parseSpot(value: unknown): Spot | null {
    if (!isRecord(value)) return null;
    const { on, id } = value;
    if ((on !== 'card' && on !== 'column') || typeof id !== 'string') return null;
    const x = readNumberIn(value.x, -FAR, FAR);
    const y = readNumberIn(value.y, 0, 1);
    const past = readNumberIn(value.past, -FAR, FAR);
    return x === null || y === null || past === null ? null : { on, id, x, y, past };
}
