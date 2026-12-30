// The toolbar above Calendar's views: Today and the title with the view's days at the left, previous and next with the
// view choice at the right, away from a phone's back. On a phone, Today folds into a kebab menu, the sidebar picks the
// view and a + creates an event. The URL holds the view and its focused day, so each control navigates to a new one,
// and switching the view keeps the day. It also binds Google's keys for the same moves, and c for New event, while no
// dialog or menu is open and the focus is not in the event's column.

import { CALENDAR_VIEW_LABELS, stepFocus, useCalendarShortcuts, viewTitle } from '@workspace/lib/calendar';
import type { CalendarViewMode } from '@workspace/lib/types/calendar';
import { CALENDAR_VIEW_MODES } from '@workspace/lib/types/calendar';
import { Button } from '@workspace/ui/components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { useLayout } from '@workspace/ui/components/layout/app';
import { KebabTrigger, Toolbar, ToolbarTitle, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { PrimaryActionButton } from '@workspace/ui/components/primary-action-button';
import { useDialogOpen, useMenuOpen } from '@workspace/ui/hooks/use-dialog-open';
import { useFocusInDetail } from '@workspace/ui/hooks/use-focus-in-detail';
import { cn } from '@workspace/ui/lib/utils';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useShowView } from './hooks/use-show-view';

const VIEW_OPTIONS = CALENDAR_VIEW_MODES.map((value) => ({ value, label: CALENDAR_VIEW_LABELS[value] }));

type CalendarToolbarProps = {
    mode: CalendarViewMode;
    focus: Date;
    onCreateEvent: () => void;
};

export function CalendarToolbar({ mode, focus, onCreateEvent }: CalendarToolbarProps) {
    const { isMobile } = useLayout();
    const show = useShowView();
    // Today is read at the press, so a tab left open past midnight doesn't go to yesterday.
    const showToday = () => show(mode, new Date());
    const step = CALENDAR_VIEW_LABELS[mode].toLowerCase();
    const dialogOpen = useDialogOpen();
    const menuOpen = useMenuOpen();
    const focusInDetail = useFocusInDetail();
    useCalendarShortcuts({
        mode,
        focus,
        show,
        showToday,
        create: onCreateEvent,
        enabled: !dialogOpen && !menuOpen && !focusInDetail,
    });

    return (
        <Toolbar>
            <div className="flex min-w-0 items-center gap-2">
                {!isMobile && (
                    <Button variant="outline" size="sm" onClick={showToday}>
                        Today
                    </Button>
                )}
                <ToolbarTitle>{viewTitle(mode, focus, isMobile)}</ToolbarTitle>
            </div>

            <div className={cn('flex shrink-0 items-center', isMobile ? 'gap-1' : 'gap-2')}>
                <div className="flex items-center">
                    <TooltipButton
                        icon={ChevronLeft}
                        tooltipText={`Previous ${step}`}
                        onClick={() => show(mode, stepFocus(mode, focus, -1))}
                    />
                    <TooltipButton
                        icon={ChevronRight}
                        tooltipText={`Next ${step}`}
                        onClick={() => show(mode, stepFocus(mode, focus, 1))}
                    />
                </div>
                {isMobile ? (
                    <>
                        <DropdownMenu>
                            <KebabTrigger title="View options" />
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={showToday}>Today</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <PrimaryActionButton label="Create event" condensed onClick={onCreateEvent} />
                    </>
                ) : (
                    <OptionSelect
                        aria-label="View"
                        value={mode}
                        onChange={(value) => show(value, focus)}
                        options={VIEW_OPTIONS}
                        size="sm"
                        className="w-28"
                    />
                )}
            </div>
        </Toolbar>
    );
}
