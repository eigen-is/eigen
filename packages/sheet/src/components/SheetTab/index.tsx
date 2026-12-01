// The sheet tab strip below the grid: the add-sheet button, the list of all sheets, the tabs themselves, the scroll
// buttons that bring a tab into view and the selection's count and sum.

import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { cn } from '@workspace/ui/lib/utils';
import { ChevronsLeft, ChevronsRight, LayoutGrid, Plus } from 'lucide-react';
import type React from 'react';
import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { WorkbookContext } from '../../context';
import { calcSelectionInfo, cancelNormalSelected, changeSheet, deselectFloatingObject, notYet } from '../../state';
import { SheetItem } from './SheetItem';

const SCROLL_DELTA = 150;

const iconButtonClass =
    'inline-flex w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground';

export const SheetTab: React.FC = () => {
    const { context, setContext } = useContext(WorkbookContext);
    const tabContainerRef = useRef<HTMLDivElement>(null);
    const [isShowScrollBtn, setIsShowScrollBtn] = useState(false);
    const [isShowBoundary, setIsShowBoundary] = useState(true);

    // biome-ignore lint/correctness/useExhaustiveDependencies: the sum reads the selection's cells, which only these two change
    const calInfo = useMemo(() => calcSelectionInfo(context), [context.selections, context.book]);

    const scrollBy = useCallback((amount: number) => {
        const container = tabContainerRef.current;
        if (!container) return;

        const { scrollLeft } = container;
        if (scrollLeft + amount <= 0) setIsShowBoundary(true);
        else if (scrollLeft > 0) setIsShowBoundary(false);

        container.scrollBy({
            left: amount,
            behavior: 'smooth',
        });
    }, []);

    // The buttons show while the tabs overflow the strip: the strip resizes with the window and the stats beside it, and
    // a tab with its name. A version of the book can add a tab, which is then observed too.
    // biome-ignore lint/correctness/useExhaustiveDependencies: a new book can hold a tab element not yet observed
    useEffect(() => {
        const container = tabContainerRef.current;
        if (!container) return;
        const observer = new ResizeObserver(() =>
            setIsShowScrollBtn(container.scrollWidth - 2 > container.clientWidth),
        );
        observer.observe(container);
        for (const tab of container.children) observer.observe(tab);
        return () => observer.disconnect();
    }, [context.book]);

    const onAddSheetClick = () => setContext((draftCtx) => notYet(draftCtx, 'Adding a sheet'));

    const stats = [
        calInfo.count ? `Count: ${calInfo.count}` : null,
        calInfo.numberC && calInfo.sum ? `Sum: ${calInfo.sum}` : null,
        calInfo.numberC && calInfo.average ? `Average: ${calInfo.average}` : null,
        calInfo.numberC && calInfo.max ? `Max: ${calInfo.max}` : null,
        calInfo.numberC && calInfo.min ? `Min: ${calInfo.min}` : null,
    ].filter((s): s is string => s !== null);

    return (
        <div
            className="flex h-8 select-none items-stretch gap-1 border-t bg-muted app-gutter-x text-xs text-muted-foreground"
            onContextMenu={(e) => e.preventDefault()}
        >
            {context.allowEdit && (
                <button type="button" className={iconButtonClass} onClick={onAddSheetClick} aria-label="New sheet">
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
                    <ChoiceMenuItems
                        value={context.currentSheetId}
                        options={context.book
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
                            setContext((draftCtx) => {
                                changeSheet(draftCtx, id);
                                deselectFloatingObject(draftCtx);
                                cancelNormalSelected(draftCtx);
                            })
                        }
                    />
                </DropdownMenuContent>
            </DropdownMenu>

            <div className="hidden min-w-0 flex-1 gap-0.5 sm:flex">
                <div className="relative flex min-w-0 flex-1">
                    {!isShowBoundary && (
                        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-2 bg-gradient-to-r from-muted to-transparent" />
                    )}
                    <div ref={tabContainerRef} className="flex min-w-0 flex-1 overflow-hidden">
                        {context.book.sheets().map((sheet) => (
                            <SheetItem key={sheet.id} sheet={sheet} />
                        ))}
                    </div>
                    {isShowBoundary && isShowScrollBtn && (
                        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-2 bg-gradient-to-l from-muted to-transparent" />
                    )}
                </div>
                {isShowScrollBtn && (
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

            {stats.length > 0 && (
                <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap pl-2 text-xs text-muted-foreground">
                    {stats.map((s, i) => (
                        <Fragment key={s}>
                            {i > 0 && (
                                <span aria-hidden="true" className="text-muted-foreground/40">
                                    ·
                                </span>
                            )}
                            <span>{s}</span>
                        </Fragment>
                    ))}
                </div>
            )}
        </div>
    );
};
