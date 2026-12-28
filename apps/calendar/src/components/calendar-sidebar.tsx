// Calendar's sidebar: the Create event button, the calendar lists, such as the user's own and those shared with them,
// with a checkbox each that shows or hides its events, and parts such as a phone's view links and the mini month at its
// foot. The lists scroll, so the month stays in view however many calendars there are.

import { useMatch } from '@tanstack/react-router';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import {
    CALENDAR_VIEW_LABELS,
    toLocalDateString,
    useCalendars,
    useCalendarViewPreference,
    useExportCalendar,
    useImportCalendar,
    useImportCalendarFromDevice,
    useSharedCalendarLabel,
    useSharedCalendars,
    useUpdateCalendar,
    useUpdateSharedCalendar,
} from '@workspace/lib/calendar';
import { readableTextColor, softMark } from '@workspace/lib/constants/colors';
import { parseOwnerId } from '@workspace/lib/types';
import type { CalendarItem, CalendarViewMode, SharedCalendar } from '@workspace/lib/types/calendar';
import { CALENDAR_VIEW_MODES } from '@workspace/lib/types/calendar';
import { ICS_ACCEPT, isIcsFile } from '@workspace/lib/types/file-kinds';
import { MenuSections } from '@workspace/ui/components/context-menu';
import { FileImportPicker, ProgressDialog } from '@workspace/ui/components/drive';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { StorageUsage } from '@workspace/ui/components/home';
import { useLayout } from '@workspace/ui/components/layout/app';
import { SidebarBody, SidebarItem, SidebarSection } from '@workspace/ui/components/layout/sidebar';
import { SidebarPrimaryButton } from '@workspace/ui/components/layout/sidebar/sidebar-primary-button';
import { KebabTrigger, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn, SOFT_HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import {
    Calendar1,
    CalendarDays,
    CalendarRange,
    Check,
    Columns3,
    Download,
    List,
    Pencil,
    Plus,
    Upload,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { CalendarConfigDialog } from './calendar-config-dialog';
import { CreateEventDialog } from './create-event-dialog';
import { MiniMonth } from './mini-month';
import { SharedCalendarConfigDialog } from './shared-calendar-config-dialog';

const VIEW_ICONS: Record<CalendarViewMode, LucideIcon> = {
    day: Calendar1,
    '3day': Columns3,
    week: CalendarRange,
    month: CalendarDays,
    schedule: List,
};

type CalendarSidebarProps = {
    condensed?: boolean;
};

export function CalendarSidebar({ condensed = false }: CalendarSidebarProps) {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';
    const {
        data: calendars = [],
        isLoading: calendarsLoading,
        isLoadingError: calendarsFailed,
    } = useCalendars(ownerId);
    const { data: sharedCalendars = [] } = useSharedCalendars(ownerId);
    const updateCalendar = useUpdateCalendar(ownerId);
    const updateSharedCalendar = useUpdateSharedCalendar(ownerId);
    const { exportCalendar, isExporting } = useExportCalendar();
    const importCalendar = useImportCalendar();
    const importFromDevice = useImportCalendarFromDevice();
    const isGuest = useIsGuest();
    const { isMobile } = useLayout();
    const { setMode } = useCalendarViewPreference();
    // Outside a view, such as on the not-found page, the views open on today.
    const view = useMatch({ from: '/_auth/view/$mode/$date', shouldThrow: false })?.context;
    const focus = view?.focus ?? new Date();
    const focusKey = toLocalDateString(focus);

    const [configCalendar, setConfigCalendar] = useState<CalendarItem | null>(null);
    const [configDialogOpen, setConfigDialogOpen] = useState(false);
    const [createCalendarOpen, setCreateCalendarOpen] = useState(false);

    const [configSharedCalendar, setConfigSharedCalendar] = useState<SharedCalendar | null>(null);
    const [sharedConfigDialogOpen, setSharedConfigDialogOpen] = useState(false);
    const [createEventOpen, setCreateEventOpen] = useState(false);
    // The calendar the picked file goes into; null while no import dialog is open.
    const [importTarget, setImportTarget] = useState<{ ownerId: string; calendarId: string } | null>(null);

    const { personalShared, teamShared } = useMemo(() => {
        const personal: SharedCalendar[] = [];
        const team: SharedCalendar[] = [];
        for (const shared of sharedCalendars) {
            const parsed = parseOwnerId(shared.ownerUserId);
            if (parsed.type === 'team') {
                team.push(shared);
            } else {
                personal.push(shared);
            }
        }
        return { personalShared: personal, teamShared: team };
    }, [sharedCalendars]);

    const sharedCalendarLabel = useSharedCalendarLabel(teamShared);

    const handleEditCalendar = (calendar: CalendarItem) => {
        setConfigCalendar(calendar);
        setConfigDialogOpen(true);
    };

    const handleEditSharedCalendar = (shared: SharedCalendar) => {
        setConfigSharedCalendar(shared);
        setSharedConfigDialogOpen(true);
    };

    return (
        <>
            <SidebarBody>
                <SidebarPrimaryButton
                    label="Create event"
                    condensed={condensed}
                    onClick={() => setCreateEventOpen(true)}
                />

                {isMobile && (
                    <SidebarSection condensed={condensed}>
                        {CALENDAR_VIEW_MODES.map((mode) => {
                            const Icon = VIEW_ICONS[mode];
                            return (
                                <SidebarItem
                                    key={mode}
                                    icon={<Icon className="h-4 w-4" />}
                                    label={CALENDAR_VIEW_LABELS[mode]}
                                    to="/view/$mode/$date"
                                    params={{ mode, date: focusKey }}
                                    keepSearch
                                    onClick={() => {
                                        if (mode !== view?.mode) setMode(mode);
                                    }}
                                    condensed={condensed}
                                />
                            );
                        })}
                    </SidebarSection>
                )}

                <div className="app-gutter-bleed overflow-auto flex-1">
                    <SidebarSection
                        condensed={condensed}
                        title="My calendars"
                        loading={calendarsLoading}
                        error={calendarsFailed ? 'Could not load calendars.' : undefined}
                        action={
                            <TooltipButton
                                icon={Plus}
                                tooltipText="Add new calendar"
                                onClick={() => setCreateCalendarOpen(true)}
                            />
                        }
                    >
                        {calendars.map((calendar) => (
                            <CalendarRow
                                key={calendar.id}
                                color={calendar.color}
                                label={calendar.name}
                                checked={calendar.visible}
                                condensed={condensed}
                                onToggle={() => updateCalendar.mutate({ id: calendar.id, visible: !calendar.visible })}
                                onEdit={() => handleEditCalendar(calendar)}
                                onImport={
                                    isGuest ? undefined : () => setImportTarget({ ownerId, calendarId: calendar.id })
                                }
                                onExport={isGuest ? undefined : () => void exportCalendar(ownerId, calendar.id)}
                            />
                        ))}
                    </SidebarSection>

                    {personalShared.length > 0 && (
                        <SidebarSection condensed={condensed} title="Shared with me">
                            {personalShared.map((shared) => (
                                <CalendarRow
                                    key={shared.id}
                                    color={shared.color || shared.calendarColor}
                                    label={shared.calendarName}
                                    checked={shared.visible}
                                    condensed={condensed}
                                    onToggle={() =>
                                        updateSharedCalendar.mutate({ id: shared.id, visible: !shared.visible })
                                    }
                                    onEdit={() => handleEditSharedCalendar(shared)}
                                />
                            ))}
                        </SidebarSection>
                    )}

                    {teamShared.length > 0 && (
                        <SidebarSection condensed={condensed} title="Team calendars">
                            {teamShared.map((shared) => {
                                const label = sharedCalendarLabel(shared);
                                return (
                                    <CalendarRow
                                        key={shared.id}
                                        color={shared.color || shared.calendarColor}
                                        label={label}
                                        checked={shared.visible}
                                        condensed={condensed}
                                        onToggle={() =>
                                            updateSharedCalendar.mutate({ id: shared.id, visible: !shared.visible })
                                        }
                                        onEdit={() => handleEditSharedCalendar({ ...shared, calendarName: label })}
                                        onImport={
                                            isGuest || shared.permission !== 'write'
                                                ? undefined
                                                : () =>
                                                      setImportTarget({
                                                          ownerId: shared.ownerUserId,
                                                          calendarId: shared.calendarId,
                                                      })
                                        }
                                        onExport={
                                            isGuest
                                                ? undefined
                                                : () => void exportCalendar(shared.ownerUserId, shared.calendarId)
                                        }
                                    />
                                );
                            })}
                        </SidebarSection>
                    )}
                </div>

                {/* Keyed by the focused day, so a view that moves brings the month it shows back to its focus. */}
                {!condensed && (
                    <div className="app-gutter-bleed border-t pt-2">
                        <MiniMonth key={focusKey} mode={view?.mode} focus={focus} />
                    </div>
                )}

                <StorageUsage className="mt-auto" condensed={condensed} onlyWhenNearlyFull />
            </SidebarBody>

            <CalendarConfigDialog
                open={configDialogOpen}
                onOpenChange={setConfigDialogOpen}
                calendar={configCalendar}
            />

            <CalendarConfigDialog
                open={createCalendarOpen}
                onOpenChange={setCreateCalendarOpen}
                calendar={null}
                calendarCount={calendars.length + sharedCalendars.length}
            />

            <SharedCalendarConfigDialog
                open={sharedConfigDialogOpen}
                onOpenChange={setSharedConfigDialogOpen}
                sharedCalendar={configSharedCalendar}
            />

            <CreateEventDialog open={createEventOpen} onOpenChange={setCreateEventOpen} />

            {/* Always mounted: closing the picker on a pick must not unmount the progress dialog it owns. */}
            <FileImportPicker
                open={!!importTarget}
                onOpenChange={(open) => {
                    if (!open) setImportTarget(null);
                }}
                title="Import events"
                accept={ICS_ACCEPT}
                canPick={(item) => isIcsFile(item.mimeType, item.name)}
                onDeviceFile={(file) => {
                    if (importTarget) importFromDevice.mutate({ file, ...importTarget });
                }}
                onDrivePick={(item) => {
                    if (!importTarget) return;
                    importCalendar.mutate({
                        drive: { sourceOwnerId: item.ownerId, sourceMountId: item.mountId, sourcePathId: item.id },
                        ...importTarget,
                    });
                }}
                pending={importCalendar.isPending || importFromDevice.isPending}
                progressTitle="Importing events"
            />
            <ProgressDialog open={isExporting} title="Exporting calendar" />
        </>
    );
}

function CalendarCheckbox({
    color,
    label,
    checked,
    onChange,
}: {
    color: string;
    label: string;
    checked: boolean;
    onChange: () => void;
}) {
    const mark = softMark(color);
    return (
        <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            aria-label={label}
            className={cn(
                'h-4 w-4 rounded-sm border-2 flex items-center justify-center shrink-0 transition-colors',
                checked ? 'border-transparent' : 'border-muted-foreground/40',
            )}
            style={{ backgroundColor: checked ? mark : 'transparent' }}
            onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onChange();
            }}
        >
            {checked && <Check className="h-3 w-3" style={{ color: readableTextColor(mark) }} />}
        </button>
    );
}

function CalendarRow({
    color,
    label,
    checked,
    condensed,
    onToggle,
    onEdit,
    onImport,
    onExport,
}: {
    color: string;
    label: string;
    checked: boolean;
    condensed: boolean;
    onToggle: () => void;
    onEdit: () => void;
    onImport?: () => void;
    onExport?: () => void;
}) {
    return (
        <div
            className={cn(
                'flex items-center gap-2 px-3 py-1.5 rounded-md group relative',
                !condensed && 'pr-8 hover:bg-accent',
            )}
        >
            <CalendarCheckbox color={color} label={label} checked={checked} onChange={onToggle} />
            {!condensed && (
                <>
                    <span className="text-sm truncate flex-1">{label}</span>
                    <div className={cn(SOFT_HOVER_REVEAL_CLASS, 'absolute right-2')}>
                        <DropdownMenu>
                            <KebabTrigger title="Calendar options" />
                            <DropdownMenuContent align="end">
                                <MenuSections
                                    create={
                                        <DropdownMenuItem onClick={onEdit}>
                                            <Pencil className="h-4 w-4" /> Edit calendar
                                        </DropdownMenuItem>
                                    }
                                    output={
                                        <>
                                            {onImport && (
                                                <DropdownMenuItem onClick={onImport}>
                                                    <Upload className="h-4 w-4" /> Import events…
                                                </DropdownMenuItem>
                                            )}
                                            {onExport && (
                                                <DropdownMenuItem onClick={onExport}>
                                                    <Download className="h-4 w-4" /> Export calendar
                                                </DropdownMenuItem>
                                            )}
                                        </>
                                    }
                                />
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </>
            )}
        </div>
    );
}
