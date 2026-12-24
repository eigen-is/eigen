// The sheet tab strip below the grid: the add-sheet button, the list of all sheets, the tabs themselves, the scroll
// buttons that bring a tab into view and the selection's count and sum. The strip reads which sheets there are and each
// tab its own sheet's fields, so an edit of a cell renders none of them.

import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { cn } from '@workspace/ui/lib/utils';
import { ChevronsLeft, ChevronsRight, LayoutGrid, Plus } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { addSheet, saveEdit, selectSheet } from '../../state/writers/layout';
import { SheetItem } from './SheetItem';
import { SelectionStats } from './selection-stats';

const SCROLL_DELTA = 150;

const iconButtonClass =
    'inline-flex w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground';

export function SheetTab() {
    const { setContext } = useContext(WorkbookContext);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    // One text, as a list would be a new one on every read.
    const sheetIds = useWorkbook((c) => JSON.stringify(c.book.sheets().map(({ id }) => id)));
    const ids: string[] = JSON.parse(sheetIds);
    const tabContainerRef = useRef<HTMLDivElement>(null);
    const [overflows, setOverflows] = useState(false);
    const [atStart, setAtStart] = useState(true);

    const scrollBy = (amount: number) => {
        const container = tabContainerRef.current;
        if (!container) return;

        setAtStart(container.scrollLeft + amount <= 0);
        container.scrollBy({
            left: amount,
            behavior: 'smooth',
        });
    };

    // The scroll buttons show while the tabs overflow the strip, which resizes with the stats beside it, and a tab with
    // its name. A new observer measures at once, so there is one per list of tabs, not one per edit.
    // biome-ignore lint/correctness/useExhaustiveDependencies: another list of sheets has tab elements not yet observed
    useEffect(() => {
        const container = tabContainerRef.current;
        if (!container) return;
        const observer = new ResizeObserver(() => setOverflows(container.scrollWidth - 2 > container.clientWidth));
        observer.observe(container);
        for (const tab of container.children) observer.observe(tab);
        return () => observer.disconnect();
    }, [sheetIds]);

    return (
        <div className="app-statusbar select-none items-stretch gap-1" onContextMenu={(e) => e.preventDefault()}>
            {allowEdit && (
                <button
                    type="button"
                    className={iconButtonClass}
                    onClick={() => {
                        setContext(saveEdit);
                        setContext(addSheet);
                    }}
                    aria-label="New sheet"
                >
                    <Plus width={16} height={16} aria-hidden="true" />
                </button>
            )}
            {/* Viewers get it too: on mobile the tab strip is hidden, and this is the only way to switch sheets. */}
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" className={iconButtonClass} aria-label="All sheets">
                        <LayoutGrid width={16} height={16} aria-hidden="true" />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" collisionPadding={8}>
                    <ShownSheetItems />
                </DropdownMenuContent>
            </DropdownMenu>

            <div className="hidden min-w-0 flex-1 gap-0.5 sm:flex">
                <div className="relative flex min-w-0 flex-1">
                    {!atStart && (
                        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-2 bg-gradient-to-r from-muted to-transparent" />
                    )}
                    <div ref={tabContainerRef} className="flex min-w-0 flex-1 overflow-hidden">
                        {ids.map((id) => (
                            <SheetItem key={id} id={id} />
                        ))}
                    </div>
                    {atStart && overflows && (
                        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-2 bg-gradient-to-l from-muted to-transparent" />
                    )}
                </div>
                {overflows && (
                    <>
                        <button
                            type="button"
                            className={cn(iconButtonClass, 'w-5')}
                            onClick={() => scrollBy(-SCROLL_DELTA)}
                            aria-label="Scroll tabs left"
                        >
                            <ChevronsLeft width={12} height={12} aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            className={cn(iconButtonClass, 'w-5')}
                            onClick={() => scrollBy(SCROLL_DELTA)}
                            aria-label="Scroll tabs right"
                        >
                            <ChevronsRight width={12} height={12} aria-hidden="true" />
                        </button>
                    </>
                )}
            </div>

            <SelectionStats />
        </div>
    );
}

// The rows of All sheets, which read the book only while the menu is open.
function ShownSheetItems() {
    const { setContext } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    return (
        <ChoiceMenuItems
            value={currentSheetId}
            options={book
                .sheets()
                .filter(({ fields }) => fields.hide !== 1)
                .map(({ id, fields }) => ({
                    value: id,
                    label: (
                        <>
                            {!!fields.color && (
                                <span
                                    className="size-2.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: fields.color }}
                                    aria-hidden="true"
                                />
                            )}
                            {fields.name}
                        </>
                    ),
                }))}
            onChange={(id) =>
                setContext((ctx, apply) => {
                    selectSheet(ctx, apply, id);
                })
            }
        />
    );
}
