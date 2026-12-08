// Draws only the rows of a long list that are near the view, such as Drive's table or the contact list. The list
// keeps its own scroller and rows: it sizes a spacer with spacerStyle and wraps each drawn row in rowProps, which
// place the row and measure it, so a row may be taller than rowHeight. Its keyboard hook scrolls through the
// returned virtualizer.

import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { CSSProperties, RefObject } from 'react';

type UseListVirtualizerOptions<T> = {
    items: readonly T[];
    getId: (item: T) => string;
    scrollRef: RefObject<HTMLElement | null>;
    // A first guess in px: every drawn row is measured.
    rowHeight: number;
    // The list's offset in its scroller, such as a header above the rows.
    scrollMargin?: number;
    // What covers the top of the view, such as a sticky header, so a row scrolled into view stops below it.
    scrollPaddingStart?: number;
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
    getId,
    scrollRef,
    rowHeight,
    scrollMargin = 0,
    scrollPaddingStart = 0,
}: UseListVirtualizerOptions<T>): UseListVirtualizerReturn {
    const virtualizer = useVirtualizer({
        count: items.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => rowHeight,
        // Keyed by id, so a new sort or filter moves the measured heights with their rows.
        getItemKey: (index) => getId(items[index]),
        overscan: 12,
        scrollMargin,
        scrollPaddingStart,
    });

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
