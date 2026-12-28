// The list view of a Drive listing: a virtualized table with sortable column headers, rows and their
// context menu. DriveList draws it in list mode, and the pickers draw it bare, without actions. It also
// holds the shared props of both listing views and useDriveSort, the sort a listing and its sort menu read.

import { useDriveViewPreferences } from '@workspace/lib/drive';
import { useIsCoarsePointer } from '@workspace/lib/media';
import type { PaletteSelectionAction } from '@workspace/lib/types/command-palette';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveSort, DriveSortDir, DriveSortKey, DriveViewSetting } from '@workspace/lib/types/drive-view';
import { nextSortDir, SortHeader, SortHeaderRow } from '@workspace/ui/components/sort-header';
import { cn } from '@workspace/ui/lib/utils';
import { useRef } from 'react';
import type { UseListSelectionReturn } from '../../hooks/use-list-selection';
import { useListVirtualizer } from '../../hooks/use-list-virtualizer';
import { useLongPress } from '../../hooks/use-long-press';
import type { DriveActionRunner } from './drive-action-runner';
import { DriveItemContextMenu } from './drive-item-context-menu';
import { DriveRow } from './drive-row';
import { useDriveItemController } from './use-drive-item-controller';

// The direction a field starts in when a pick switches to it.
const DEFAULT_DIR: Record<DriveSortKey, DriveSortDir> = { name: 'asc', modified: 'desc', size: 'desc' };

const SORT_LABELS: Record<DriveSortKey, string> = { name: 'Name', modified: 'Modified', size: 'Size' };

// The label of a sort field in a column header or a sort menu. The date field takes the listing's own label.
export function driveSortLabel(key: DriveSortKey, dateLabel?: string): string {
    return key === 'modified' && dateLabel ? dateLabel : SORT_LABELS[key];
}

// The sort of a listing that keeps its own, such as a picker or the Recent page: a pick calls onChange and
// never writes the shared view preference.
export type DriveSortControl = { value: DriveSort; onChange: (sort: DriveSort) => void };

// The date a listing shows and sorts by under its own label, such as Trash's time trashed.
export type DriveListDate = { label: string; of: (item: DrivePath) => Date | null };

// The sort a listing draws: its own, else the one of its view preference. choose is the pick of a column
// header or a sort menu, and it goes back to where the sort came from.
export function useDriveSort(
    sort?: DriveSortControl,
    viewSetting?: DriveViewSetting,
): DriveSort & { choose: (key: DriveSortKey) => void } {
    const prefs = useDriveViewPreferences(viewSetting);
    const { key, dir } = sort?.value ?? { key: prefs.sortKey, dir: prefs.sortDir };
    const choose = (picked: DriveSortKey) => {
        const next = nextSortDir(picked, key, dir, DEFAULT_DIR);
        if (sort) sort.onChange(next);
        else prefs.setSort(next.key, next.dir);
    };
    return { key, dir, choose };
}

// The props both listing views take, the table's column flags aside. DriveGrid takes exactly these.
export type DriveViewProps = {
    // Already sorted by the caller: the views render and navigate them in this order.
    items: readonly DrivePath[];
    activeItemId?: string;
    onItemClick?: (item: DrivePath) => void;
    isItemDisabled?: (item: DrivePath) => boolean;
    getItemHref?: (item: DrivePath) => string | undefined;
    onQuickLook?: (item: DrivePath) => void;
    // What the rows' menus, keys and drops do. Absent in a picker.
    actions?: DriveActionRunner;
    unreadPathIds?: ReadonlySet<string>;
    // Held by the caller, such as DriveList, so the selection survives a switch between list and grid.
    selection?: UseListSelectionReturn<DrivePath>;
    // Called on every change of the selection, Shift and Ctrl clicks included.
    onSelectionChange?: (items: readonly DrivePath[]) => void;
    // The rows of a listing with actions of its own, such as Trash, which its rows' menu draws instead.
    ownActions?: (items: readonly DrivePath[]) => PaletteSelectionAction[];
    reclaimFocus?: boolean;
};

export type DriveTableProps = DriveViewProps & {
    clicksOnMove?: (item: DrivePath) => boolean;
    hideModified?: boolean;
    hideOwner?: boolean;
    hideShared?: boolean;
    hideHeader?: boolean;
    // Drops the ⋮ column and its grid track at every pointer type, for a picker such as DriveBrowser,
    // whose rows have no actions.
    hideActions?: boolean;
    date?: DriveListDate;
    // The listed folder's chain, which each row's share summary reads for what the folders above grant, so no
    // row fetches a chain of its own.
    ancestorBreadcrumb: readonly DrivePath[];
    sort?: DriveSortControl;
    viewSetting?: DriveViewSetting;
};

// A first guess only: every row is measured, as a phone's and a picker's can be lower.
const ROW_HEIGHT = 41;

// Written out in full so Tailwind finds each class, keyed by the optional columns that show. Size shows
// from 800px on in every combination, so each carries its 10% track.
const GRID_COLS_800: Record<string, string> = {
    'owner-shared-modified': '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_10%_15%_40px]',
    'owner-shared': '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_10%_40px]',
    'owner-modified': '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_15%_40px]',
    'shared-modified': '@[800px]:grid-cols-[minmax(0,1fr)_10%_10%_15%_40px]',
    owner: '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_40px]',
    shared: '@[800px]:grid-cols-[minmax(0,1fr)_10%_10%_40px]',
    modified: '@[800px]:grid-cols-[minmax(0,1fr)_10%_15%_40px]',
    '': '@[800px]:grid-cols-[minmax(0,1fr)_10%_40px]',
};

// The same combinations without the 40px track of the ⋮ column, for a picker's hideActions.
const GRID_COLS_800_NO_ACTIONS: Record<string, string> = {
    'owner-shared-modified': '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_10%_15%]',
    'owner-shared': '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_10%]',
    'owner-modified': '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%_15%]',
    'shared-modified': '@[800px]:grid-cols-[minmax(0,1fr)_10%_10%_15%]',
    owner: '@[800px]:grid-cols-[minmax(0,1fr)_8%_10%]',
    shared: '@[800px]:grid-cols-[minmax(0,1fr)_10%_10%]',
    modified: '@[800px]:grid-cols-[minmax(0,1fr)_10%_15%]',
    '': '@[800px]:grid-cols-[minmax(0,1fr)_10%]',
};

export function DriveTable({
    items,
    activeItemId,
    onItemClick,
    clicksOnMove,
    isItemDisabled,
    getItemHref,
    onQuickLook,
    actions,
    ancestorBreadcrumb,
    unreadPathIds,
    hideModified = false,
    hideOwner = false,
    hideShared = false,
    hideHeader = false,
    hideActions = false,
    date,
    selection,
    onSelectionChange,
    ownActions,
    reclaimFocus,
    sort,
    viewSetting,
}: DriveTableProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    const { key: sortKey, dir: sortDir, choose: onSortHeader } = useDriveSort(sort, viewSetting);

    // The list's offset in the scroller, measured on the list itself rather than on the sticky header above it. The
    // header covers the view's top by as much, so a row scrolled into view stops below it.
    const headerHeight = listRef.current?.offsetTop ?? 0;
    const { virtualizer, rows, spacerStyle, rowProps } = useListVirtualizer({
        items,
        getKey: (item) => item.id,
        scrollRef: containerRef,
        estimateSize: () => ROW_HEIGHT,
        scrollMargin: headerHeight,
        scrollPaddingStart: headerHeight,
    });

    const controller = useDriveItemController({
        items,
        activeItemId,
        containerRef,
        scrollToIndex: virtualizer.scrollToIndex,
        selection,
        onItemClick,
        clicksOnMove,
        onQuickLook,
        onSelectionChange,
        actions,
        hasMenu: !hideActions,
        reclaimFocus,
    });

    // One long-press for the whole list: each row binds it to its item, and a disabled row doesn't.
    const longPress = useLongPress<DrivePath>((item, x, y) => controller.openContextMenuAt(item, x, y));

    // On touch nothing hovers and nothing right-clicks, so the 40px ⋮ column shows at every width.
    const coarse = useIsCoarsePointer();
    const colsKey = [!hideOwner && 'owner', !hideShared && 'shared', !hideModified && 'modified']
        .filter(Boolean)
        .join('-');
    const gridCols = hideActions
        ? cn(
              'grid-cols-[minmax(0,1fr)]',
              !hideModified && '@[600px]:grid-cols-[minmax(0,1fr)_15%]',
              GRID_COLS_800_NO_ACTIONS[colsKey],
          )
        : cn(
              coarse ? 'grid-cols-[minmax(0,1fr)_40px]' : 'grid-cols-[minmax(0,1fr)]',
              !hideModified &&
                  (coarse ? '@[600px]:grid-cols-[minmax(0,1fr)_15%_40px]' : '@[600px]:grid-cols-[minmax(0,1fr)_15%]'),
              GRID_COLS_800[colsKey],
          );

    return (
        <div
            ref={containerRef}
            tabIndex={0}
            onKeyDown={controller.handleKeyDown}
            role="grid"
            aria-rowcount={items.length}
            className="@container flex-1 overflow-auto relative w-full text-sm focus:outline-none"
        >
            {!hideHeader && (
                <SortHeaderRow className={gridCols}>
                    <SortHeader
                        label={driveSortLabel('name')}
                        active={sortKey === 'name'}
                        dir={sortDir}
                        onClick={() => onSortHeader('name')}
                        className="flex pr-2"
                    />
                    {!hideOwner && (
                        <div className="eigen-section-label h-10 px-2 hidden @[800px]:flex items-center justify-center">
                            Owner
                        </div>
                    )}
                    {!hideShared && (
                        <div className="eigen-section-label h-10 px-2 hidden @[800px]:flex items-center justify-center whitespace-nowrap">
                            Shared with
                        </div>
                    )}
                    <SortHeader
                        label={driveSortLabel('size')}
                        active={sortKey === 'size'}
                        dir={sortDir}
                        onClick={() => onSortHeader('size')}
                        align="right"
                        className="hidden @[800px]:flex pl-2 pr-4"
                    />
                    {!hideModified && (
                        <SortHeader
                            label={driveSortLabel('modified', date?.label)}
                            active={sortKey === 'modified'}
                            dir={sortDir}
                            onClick={() => onSortHeader('modified')}
                            align="right"
                            className="hidden @[600px]:flex px-2"
                        />
                    )}
                    {!hideActions && <div className={coarse ? 'block' : 'hidden @[800px]:block'} />}
                </SortHeaderRow>
            )}

            <div ref={listRef} style={spacerStyle}>
                {rows.map((virtualRow) => {
                    const item = items[virtualRow.index];
                    // Only where Share runs, so a visitor, a viewer of a read-only folder or a picker gets no button
                    // that does nothing.
                    const onShareClick = actions?.actionsFor([item]).some((action) => action.id === 'share')
                        ? (path: DrivePath) => actions.run('share', [path])
                        : undefined;
                    return (
                        <div key={item.id} {...rowProps(virtualRow)}>
                            <DriveRow
                                item={item}
                                index={virtualRow.index}
                                gridCols={gridCols}
                                coarse={coarse}
                                controller={controller}
                                longPressBind={longPress.bind}
                                isActive={activeItemId === item.id}
                                isCursor={controller.selectedIndex === virtualRow.index}
                                isSelected={controller.selection.isSelected(item.id)}
                                disabled={isItemDisabled?.(item) ?? false}
                                getItemHref={getItemHref}
                                onItemClick={onItemClick}
                                onShareClick={onShareClick}
                                hideOwner={hideOwner}
                                hideShared={hideShared}
                                hideModified={hideModified}
                                hideActions={hideActions}
                                getItemDate={date?.of}
                                ancestorBreadcrumb={ancestorBreadcrumb}
                                unreadPathIds={unreadPathIds}
                            />
                        </div>
                    );
                })}
            </div>

            {!hideActions && (
                <DriveItemContextMenu controller={controller} items={items} actions={actions} ownActions={ownActions} />
            )}
        </div>
    );
}
