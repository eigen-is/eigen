// Draws only the rows of a long list that are near the view, such as Drive's table, mail's list or the contacts.
// The list keeps its own scroller and rows: it sizes a spacer with spacerStyle and wraps each drawn row in rowProps,
// which place the row and measure it, so a row may differ from its estimate. Its keyboard hook scrolls through the
// returned virtualizer. A new resetKey, such as another mailbox or search, scrolls the list back to the top.

import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { CSSProperties, RefObject } from 'react';
import { useEffect, useRef } from 'react';

type UseListVirtualizerOptions<T> = {
    items: readonly T[];
    // The key a row's measured height is kept under. A row whose height can change with its place, such as one that
    // carries a header, puts that in its key, so it is measured again once it moves.
    getKey: (item: T, index: number) => string;
    scrollRef: RefObject<HTMLElement | null>;
    // A first guess in px: every drawn row is measured.
    estimateSize: (index: number) => number;
    // The list's offset in its scroller, such as a header above the rows.
    scrollMargin?: number;
    // What covers the top of the view, such as a sticky header, so a row scrolled into view stops below it.
    scrollPaddingStart?: number;
    // Changes when the list shows another view. In a scrolled list, a big change in the number of rows otherwise leaves
    // the window out of step with the scroll offset: the list shows blank until the user scrolls, or a short result
    // shows from its end.
    resetKey?: string;
};

type ListVirtualizerRowProps = {
    'data-index': number;
    ref: (element: Element | null) => void;
    className: string;
    style: CSSProperties;
};

type UseListVirtualizerReturn = {
    virtualizer: Virtualizer<HTMLElement, Element>;
    rows: readonly VirtualItem[];
    spacerStyle: CSSProperties;
    rowProps: (row: VirtualItem) => ListVirtualizerRowProps;
};

export function useListVirtualizer<T>({
    items,
    getKey,
    scrollRef,
    estimateSize,
    scrollMargin = 0,
    scrollPaddingStart = 0,
    resetKey,
}: UseListVirtualizerOptions<T>): UseListVirtualizerReturn {
    const virtualizer = useVirtualizer({
        count: items.length,
        getScrollElement: () => scrollRef.current,
        estimateSize,
        getItemKey: (index) => getKey(items[index], index),
        overscan: 12,
        scrollMargin,
        scrollPaddingStart,
    });

    // The reset happens on the new rows, not while they load: a search swaps its results in place and the scroller
    // stays mounted, so a scroll to the top while the list is briefly empty doesn't stick once the rows mount. So a new
    // resetKey only marks the reset, and the first render with rows sets the scroller's scrollTop, which the
    // virtualizer follows.
    const lastResetKey = useRef(resetKey);
    const pendingReset = useRef(false);
    if (lastResetKey.current !== resetKey) {
        lastResetKey.current = resetKey;
        pendingReset.current = true;
    }
    useEffect(() => {
        if (pendingReset.current && items.length > 0) {
            pendingReset.current = false;
            scrollRef.current?.scrollTo({ top: 0 });
        }
    }, [items, scrollRef]);

    return {
        virtualizer,
        rows: virtualizer.getVirtualItems(),
        spacerStyle: { height: virtualizer.getTotalSize(), position: 'relative' },
        rowProps: (row) => ({
            'data-index': row.index,
            ref: virtualizer.measureElement,
            className: 'absolute inset-x-0 top-0',
            style: { transform: `translateY(${row.start - scrollMargin}px)` },
        }),
    };
}
