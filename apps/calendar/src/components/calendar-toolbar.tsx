// The toolbar above Calendar's views. The URL holds the view and its focused day, so each control navigates to a new one,
// and switching the view keeps the day. It also binds Google's keys for the same moves, and c for New event, while no
// dialog or menu is open and the focus is not in the event's column. On a phone the sidebar picks the view.

import { CALENDAR_VIEW_LABELS, stepFocus, useCalendarShortcuts, viewTitle } from '@workspace/lib/calendar';
import type { CalendarViewMode } from '@workspace/lib/types/calendar';
import { CALENDAR_VIEW_MODES } from '@workspace/lib/types/calendar';
import { DateToolbar } from '@workspace/ui/components/calendar';
import { useDialogOpen, useMenuOpen } from '@workspace/ui/hooks/use-dialog-open';
import { useFocusInDetail } from '@workspace/ui/hooks/use-focus-in-detail';
import { useShowView } from './hooks/use-show-view';

const VIEW_OPTIONS = CALENDAR_VIEW_MODES.map((value) => ({ value, label: CALENDAR_VIEW_LABELS[value] }));

type CalendarToolbarProps = {
    mode: CalendarViewMode;
    focus: Date;
    onCreateEvent: () => void;
};

export function CalendarToolbar({ mode, focus, onCreateEvent }: CalendarToolbarProps) {
    const show = useShowView();
    // Today is read at the press, so a tab left open past midnight doesn't go to yesterday.
    const showToday = () => show(mode, new Date());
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
        <DateToolbar
            title={viewTitle(mode, focus)}
            view={mode}
            views={VIEW_OPTIONS}
            onView={(picked) => show(picked, focus)}
            onToday={showToday}
            onStep={(direction) => show(mode, stepFocus(mode, focus, direction))}
        />
    );
}
