// What following someone means in a doc: the same place in the same block is at the top of your screen, and you see
// their mouse where it is in the text. A block is a paragraph, a row of a table or whatever else the body stacks, named
// by its Yjs element, and a place in it is a part of its height and width, so another window, text width or zoom lands
// on the same words. The Docs editor hands this to useFollow, useFollowMouse and FollowedPointer.

import type { Node as PMNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/react';
import { isRecord, readNumberIn } from '@workspace/lib/guards';
import type { FollowView, LastMoved } from '@workspace/ui/components/collab';
import { scrollToShow } from '@workspace/ui/components/collab';
import type { RefObject } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import type { BlockId } from './extensions/block-position';
import { bindingOf, blockIdAt, blockPosition, readBlockId } from './extensions/block-position';
import { pageScale } from './extensions/text-column';

// A spot in or beside a block, in parts of its box from its top left corner. Past the box a part is below 0 or above 1,
// such as in the page's margin or under the last paragraph.
type Spot = { block: BlockId; x: number; y: number };

type PageView = {
    // The block at the top of the screen, and how far down it that is, in parts of its height.
    block: BlockId;
    part: number;
    // The body's tables on the screen, which each scroll sideways, in page px.
    tables: { block: BlockId; left: number }[];
    // What the person moved last, for a screen that shows less than theirs. Null when they don't see it themselves.
    keep: Spot | null;
};

type FollowedPage = {
    view: FollowView<PageView>;
    // The spot under a point of the window, for this tab's followers.
    mouseAt: (clientX: number, clientY: number) => Spot | null;
    // Where a mouse another tab sent is, in pixels of a layer over the scroll box.
    placeMouse: (mouse: Record<string, unknown>) => { x: number; y: number } | null;
};

// A block with no height, such as a page break in a page-less doc, still has a part to be at.
const MIN_BLOCK_PX = 16;
// Room for the arrow and the name under a spot that a smaller screen scrolls to, and beside one at its edge.
const ARROW_PX = 32;
// More parts of a block, more page px and more tables than any screen shows, for what another client sends.
const FAR = 1e6;
const MAX_TABLES = 64;

const round = (part: number) => Math.round(part * 1e4) / 1e4;

function readSpot(value: unknown): Spot | null {
    if (!isRecord(value)) return null;
    const block = readBlockId(value.block);
    const x = readNumberIn(value.x, -FAR, FAR);
    const y = readNumberIn(value.y, -FAR, FAR);
    return block && x !== null && y !== null ? { block, x, y } : null;
}

function readTable(value: unknown): PageView['tables'] {
    if (!isRecord(value)) return [];
    const block = readBlockId(value.block);
    const left = readNumberIn(value.left, 0, FAR);
    return block && left !== null ? [{ block, left }] : [];
}

// The last of these blocks that starts at or above `y`, or the first. They stand under each other, since a picture that
// floats beside the text is inside a paragraph, so half of them drop out at each step. What ProseMirror draws between
// blocks, such as a peer's caret, isn't one and counts with the block before it.
function lastAbove(children: HTMLCollection, y: number): Element | null {
    const blockAt = (index: number, next: 'previousElementSibling' | 'nextElementSibling') => {
        let element: Element | null = children[index] ?? null;
        while (element?.classList.contains('ProseMirror-widget')) element = element[next];
        return element;
    };
    let low = 0;
    let high = children.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const block = blockAt(middle, 'previousElementSibling');
        if (block && block.getBoundingClientRect().top > y) high = middle - 1;
        else low = middle;
    }
    return blockAt(low, 'previousElementSibling') ?? blockAt(low, 'nextElementSibling');
}

export function followedPage(
    editor: Editor,
    provider: WebsocketProvider | null,
    scrollerRef: RefObject<HTMLElement | null>,
): FollowedPage {
    // Null while the doc isn't on the screen, such as under a phone's column.
    const live = () => {
        const scroller = scrollerRef.current;
        const binding = bindingOf(editor);
        return scroller && scroller.clientHeight > 0 && editor.isInitialized && binding ? { scroller, binding } : null;
    };

    const boxOf = (element: Element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        const min = MIN_BLOCK_PX * pageScale(editor.view.dom);
        return { left, top, width: Math.max(width, min), height: Math.max(height, min) };
    };

    // The block at a height of the window: of a table the row, and of a list or a quote the paragraph in it.
    const blockAt = (clientY: number): { element: Element; id: BlockId } | null => {
        const binding = bindingOf(editor);
        const { view, state } = editor;
        const path: number[] = [];
        let element = lastAbove(view.dom.children, clientY);
        while (element) {
            const $inside = state.doc.resolve(view.posAtDOM(element, 0));
            path.push($inside.index(path.length));
            const node = $inside.depth < path.length ? null : $inside.node(path.length);
            const content =
                node && !node.isTextblock && node.type.name !== 'tableRow'
                    ? view.domAtPos($inside.start(path.length)).node
                    : null;
            const inner = content instanceof Element ? lastAbove(content.children, clientY) : null;
            if (!inner) {
                const id = binding ? blockIdAt(binding, path) : null;
                return id && { element, id };
            }
            element = inner;
        }
        return null;
    };

    const spotAt = (clientX: number, clientY: number): Spot | null => {
        const block = live() && blockAt(clientY);
        if (!block) return null;
        const box = boxOf(block.element);
        return {
            block: block.id,
            x: round((clientX - box.left) / box.width),
            y: round((clientY - box.top) / box.height),
        };
    };

    // The blocks looked up in this version of the doc, since each frame asks for the same few.
    let found = new Map<string, Element>();
    let foundIn: PMNode | null = null;
    const elementOf = (id: BlockId): Element | null => {
        const { doc } = editor.state;
        if (foundIn !== doc) found = new Map();
        foundIn = doc;
        const key = `${id.client}-${id.clock}`;
        const known = found.get(key);
        if (known?.isConnected) return known;
        const binding = bindingOf(editor);
        const pos = binding ? blockPosition(binding, id) : null;
        const dom = pos === null ? null : editor.view.nodeDOM(pos);
        if (!(dom instanceof Element)) return null;
        found.set(key, dom);
        return dom;
    };

    const placeOf = ({ block, x, y }: Spot): { x: number; y: number; element: Element } | null => {
        const element = elementOf(block);
        if (!element) return null;
        const box = boxOf(element);
        return { x: box.left + x * box.width, y: box.top + y * box.height, element };
    };

    // The body's tables this screen shows.
    const tablesOn = (scroller: Element): PageView['tables'] => {
        const binding = bindingOf(editor);
        const { view, state } = editor;
        const { top, bottom } = scroller.getBoundingClientRect();
        const tables: PageView['tables'] = [];
        let element = lastAbove(view.dom.children, top);
        for (; element && element.getBoundingClientRect().top < bottom; element = element.nextElementSibling) {
            if (!binding || !element.matches('.tableWrapper')) continue;
            const block = blockIdAt(binding, [state.doc.resolve(view.posAtDOM(element, 0)).index(0)]);
            if (block) tables.push({ block, left: Math.round(element.scrollLeft) });
        }
        return tables;
    };

    const movedLast = (moved: LastMoved): Spot | null => {
        if (moved === 'mouse') return readSpot(provider?.awareness.getLocalState()?.mouse);
        const { view, state } = editor;
        if (!view.hasFocus()) return null;
        const caret = view.coordsAtPos(state.selection.head);
        return spotAt(caret.left, (caret.top + caret.bottom) / 2);
    };

    // The tables of the view this screen shows, by their key in a Place.
    let shownTables = new Map<string, Element>();

    return {
        view: {
            cursorField: 'cursor',
            read: (moved) => {
                const screen = live();
                if (!screen) return null;
                const { top, bottom } = screen.scroller.getBoundingClientRect();
                const block = blockAt(top);
                if (!block) return null;
                const box = boxOf(block.element);
                const spot = movedLast(moved);
                const spotY = (spot && placeOf(spot)?.y) ?? Number.NaN;
                return {
                    block: block.id,
                    part: round((top - box.top) / box.height),
                    tables: tablesOn(screen.scroller),
                    keep: spotY >= top && spotY <= bottom ? spot : null,
                };
            },
            parse: ({ view }) => {
                if (!isRecord(view)) return null;
                const block = readBlockId(view.block);
                const part = readNumberIn(view.part, -FAR, FAR);
                if (!block || part === null) return null;
                const tables = Array.isArray(view.tables) ? view.tables.slice(0, MAX_TABLES).flatMap(readTable) : [];
                return { block, part, tables, keep: readSpot(view.keep) };
            },
            resolve: ({ block, part, tables, keep }) => {
                const screen = live();
                const start = screen && placeOf({ block, x: 0, y: part });
                if (!start) return null;
                const { scroller } = screen;
                const kept = keep && placeOf(keep);
                const toScroll = (clientY: number) =>
                    clientY - scroller.getBoundingClientRect().top + scroller.scrollTop;
                const y = keepInView(toScroll(start.y), scroller.clientHeight, kept && toScroll(kept.y));
                const at: Record<string, number> = { y: within(y, scroller.scrollHeight - scroller.clientHeight) };
                shownTables = new Map();
                for (const { block: id, left } of tables) {
                    const table = elementOf(id);
                    if (!table) continue;
                    const keptX = kept && table.contains(kept.element) ? kept.x : null;
                    const inTable =
                        keptX === null
                            ? null
                            : (keptX - table.getBoundingClientRect().left) / pageScale(editor.view.dom) +
                              table.scrollLeft;
                    const key = `table ${id.client}-${id.clock}`;
                    at[key] = within(
                        keepInView(left, table.clientWidth, inTable),
                        table.scrollWidth - table.clientWidth,
                    );
                    shownTables.set(key, table);
                }
                return { at };
            },
            current: () => {
                const at: Record<string, number> = { y: scrollerRef.current?.scrollTop ?? 0 };
                for (const [key, table] of shownTables) at[key] = table.scrollLeft;
                return { at };
            },
            show: ({ at }) => {
                if (scrollerRef.current) scrollerRef.current.scrollTop = at.y;
                for (const [key, table] of shownTables) if (key in at) table.scrollLeft = at[key];
                return true;
            },
        },
        mouseAt: spotAt,
        placeMouse: (mouse) => {
            const screen = live();
            const spot = readSpot(mouse);
            const place = screen && spot && placeOf(spot);
            if (!place) return null;
            const { left, top } = screen.scroller.getBoundingClientRect();
            // A narrow screen has less beside the page, so a mouse out there stays at its edge.
            return { x: within(place.x - left, screen.scroller.clientWidth - ARROW_PX), y: place.y - top };
        },
    };
}

const within = (scroll: number, most: number) => Math.max(0, Math.min(scroll, most));

// A view that starts at `start` moves on only when `kept` is past its end, so a screen as big as the person's shows
// exactly theirs.
const keepInView = (start: number, size: number, kept: number | null) =>
    kept === null || kept <= start + size ? start : scrollToShow(start, size, kept, kept + ARROW_PX);
