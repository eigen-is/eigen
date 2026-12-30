// What the Admin app's tables share, such as its users, teams and sign-in providers: a search, column headers that sort
// on a click, and rows the arrow keys walk. useSortTable hands out the rows a search leaves in their order, SortTable
// draws the scrolling box with the headers, and SortTableRow one row. Each table owns its columns, its cells and what a
// row opens, and spreads the hook's list into useKeyboardListNavigation.

import { nameCollator } from '@workspace/lib/collator';
import { textMatcher } from '@workspace/lib/types/search';
import { LIST_SCROLL_ID } from '@workspace/ui/components/layout/app';
import type { SortDir } from '@workspace/ui/components/sort-header';
import { nextSortDir, SortHeader, SortHeaderRow } from '@workspace/ui/components/sort-header';
import { cn } from '@workspace/ui/lib/utils';
import type { ComponentProps, RefObject } from 'react';
import { useMemo, useRef, useState } from 'react';

export type SortColumn<T> = {
    label: string;
    tooltip?: string;
    value: (item: T) => string | number;
    // Where a first click starts: ascending for text, descending for sizes and dates.
    dir: SortDir;
    // Shows the header at the same widths as its cells.
    className: string;
};

type SortTableState<T> = {
    list: {
        items: readonly T[];
        containerRef: RefObject<HTMLDivElement | null>;
        scrollToIndex: (index: number) => void;
    };
    columns: readonly SortColumn<T>[];
    sort: { key: string; dir: SortDir };
    sortBy: (column: SortColumn<T>) => void;
};

// The table opens sorted by its first column. The columns and searchFieldsOf are defined once, or the rows are searched
// and sorted again on every render.
export function useSortTable<T>(
    items: readonly T[],
    columns: readonly SortColumn<T>[],
    searchQuery: string,
    searchFieldsOf: (item: T) => string[],
): SortTableState<T> {
    const [sort, setSort] = useState({ key: columns[0].label, dir: columns[0].dir });
    const containerRef = useRef<HTMLDivElement>(null);

    const shown = useMemo(() => {
        const matches = textMatcher(searchQuery);
        const { value } = columns.find(({ label }) => label === sort.key) ?? columns[0];
        const factor = sort.dir === 'asc' ? 1 : -1;
        return items
            .filter((item) => matches(...searchFieldsOf(item)))
            .sort((a, b) => compareValues(value(a), value(b)) * factor);
    }, [items, columns, searchQuery, searchFieldsOf, sort]);

    return {
        list: {
            items: shown,
            containerRef,
            scrollToIndex: (index) =>
                containerRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }),
        },
        columns,
        sort,
        sortBy: ({ label, dir }) => setSort((prev) => nextSortDir(label, prev.key, prev.dir, { [label]: dir })),
    };
}

function compareValues(a: string | number, b: string | number): number {
    return typeof a === 'number' && typeof b === 'number' ? a - b : nameCollator.compare(`${a}`, `${b}`);
}

type SortTableProps<T> = ComponentProps<'div'> & { table: SortTableState<T>; gridCols: string };

export function SortTable<T>({ table, gridCols, children, ...props }: SortTableProps<T>) {
    return (
        <div
            ref={table.list.containerRef}
            data-scroll-restoration-id={LIST_SCROLL_ID}
            tabIndex={0}
            // The scroll padding is the header's height, so a row the keys bring in stops below it.
            className="@container flex-1 overflow-auto scroll-pt-10 relative w-full text-sm focus:outline-none"
            {...props}
        >
            <SortHeaderRow className={gridCols}>
                {table.columns.map((column) => (
                    <SortHeader
                        key={column.label}
                        label={column.label}
                        tooltip={column.tooltip}
                        active={table.sort.key === column.label}
                        dir={table.sort.dir}
                        onClick={() => table.sortBy(column)}
                        className={cn('pr-2', column.className)}
                    />
                ))}
            </SortHeaderRow>
            {children}
        </div>
    );
}

type SortTableRowProps = ComponentProps<'button'> & { index: number; active: boolean; cursor: boolean };

export function SortTableRow({ index, active, cursor, className, ...props }: SortTableRowProps) {
    return (
        <button
            type="button"
            tabIndex={-1}
            data-index={index}
            className={cn(
                'grid w-full app-gutter-x items-center text-left eigen-list-item',
                active && 'eigen-list-item-active',
                !active && cursor && 'eigen-list-item-cursor',
                className,
            )}
            {...props}
        />
    );
}
