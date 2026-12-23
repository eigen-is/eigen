// The detail column that opens at the right when you click an event in a calendar view, such as the week grid. It shows
// the event's time, place, guests and calendar, and a guest of an invitation can reply to it here. Its bar edits,
// deletes or exports the event, and a delete or a reply on a repeating event first asks which occurrences it applies
// to. A save or a reply keeps the column open on the event as saved; a delete closes it. The view route mounts it for
// the event its URL names, and calls its `edit` when that event is clicked again.

import { useAuth, useIsGuest } from '@workspace/lib/auth';
import {
    isAttendee,
    isSeriesOccurrence,
    isTransferableCalendarHome,
    useDeleteEvent,
    useExportCalendar,
    useMyCalendarPerson,
    useRsvp,
    useSharedCalendarLabel,
} from '@workspace/lib/calendar';
import type {
    CalendarEventOccurrence,
    CalendarItem,
    RecurrenceScope,
    RsvpStatus,
    SharedCalendar,
} from '@workspace/lib/types/calendar';
import { Button } from '@workspace/ui/components/button';
import { EventDetailCard } from '@workspace/ui/components/calendar';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { ProgressDialog } from '@workspace/ui/components/drive';
import { DetailColumn, DetailSection } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { UserNameCard } from '@workspace/ui/components/user';
import { useDialogPending } from '@workspace/ui/hooks/use-dialog-pending';
import { Briefcase, Calendar, Check, Download, HelpCircle, Lock, Pencil, Trash2, X as XIcon } from 'lucide-react';
import type { Ref } from 'react';
import { useImperativeHandle, useMemo, useState } from 'react';
import { EditEventDialog } from './edit-event-dialog';
import type { EventSave } from './hooks/use-event-detail-state';
import { useMailsGuests } from './hooks/use-event-save-steps';
import { RecurringActionDialog } from './recurring-action-dialog';

// The replies to an invitation, in the order the column shows them.
const RSVP_CHOICES = [
    { status: 'accepted', icon: Check, label: 'Accept' },
    { status: 'tentative', icon: HelpCircle, label: 'Maybe' },
    { status: 'declined', icon: XIcon, label: 'Decline' },
] as const;

export type EventDetailHandle = { edit: () => void };

type EventDetailProps = {
    ref?: Ref<EventDetailHandle>;
    event: CalendarEventOccurrence;
    calendar: CalendarItem | null;
    sharedCalendar: SharedCalendar | null;
    // The Home the event is saved in: the viewer's, or the owner's of the calendar shared with them.
    ownerId: string;
    onClose: () => void;
    onSaved: (save: EventSave) => void;
};

export function EventDetail({ ref, event, calendar, sharedCalendar, ownerId, onClose, onSaved }: EventDetailProps) {
    const { user } = useAuth();
    const me = useMyCalendarPerson();
    const [showDeleteDialog, setShowDeleteDialog] = useState(false);
    const [showRecurringDeleteDialog, setShowRecurringDeleteDialog] = useState(false);
    const [showRsvpScopeDialog, setShowRsvpScopeDialog] = useState(false);
    const [rsvpAwaitingScope, setRsvpAwaitingScope] = useState<RsvpStatus | null>(null);
    const [sentRsvpStatus, setSentRsvpStatus] = useState<RsvpStatus>();
    const { pending: replying, run: runReply } = useDialogPending();
    const [editOpen, setEditOpen] = useState(false);
    // Each opening mounts Edit event anew, so nothing typed in the last one comes back.
    const [editMount, setEditMount] = useState(0);
    const deleteEvent = useDeleteEvent(ownerId);
    const mailsGuests = useMailsGuests(event, ownerId);
    const rsvp = useRsvp(user?.id || '');
    const { exportCalendar, isExporting } = useExportCalendar();
    const isGuest = useIsGuest();
    const sharedCalendars = useMemo(() => (sharedCalendar ? [sharedCalendar] : []), [sharedCalendar]);
    const sharedCalendarLabel = useSharedCalendarLabel(sharedCalendars);

    const isPartOfSeries = isSeriesOccurrence(event);
    const calendarName = calendar?.name || (sharedCalendar ? sharedCalendarLabel(sharedCalendar) : null);
    const isPrivate = event.visibility === 'private';
    const isFree = event.availability === 'free';
    const canEdit = !sharedCalendar || sharedCalendar.permission === 'write';
    const edit = () => {
        if (!canEdit) return;
        setEditMount((mount) => mount + 1);
        setEditOpen(true);
    };
    useImperativeHandle(ref, () => ({ edit }));
    const canExport = !isGuest && isTransferableCalendarHome(ownerId, user?.id ?? '');
    const attendees = event.data?.attendees ?? [];
    const myAttendeeStatus = attendees.find((a) => isAttendee(a, me))?.status;
    // A series' question comes before its scope, so it says what the widest scope tells.
    const deleteTells = event.invitation
        ? 'The organizer is told you declined.'
        : mailsGuests({}, isPartOfSeries ? 'all' : null)
          ? 'Its guests are told it was cancelled.'
          : '';

    // The column closes only after the delete is done. If it fails, the confirm dialog stays open for a retry.
    const handleDelete = async (scope?: RecurrenceScope) => {
        await deleteEvent.mutateAsync({
            id: event.parentEventId || event.id,
            calendarId: event.calendarId,
            etag: event.etag,
            ...(scope && { scope, occurrence: event.occurrenceDate }),
        });
        onClose();
    };

    const reply = (status: RsvpStatus, scope?: RecurrenceScope) =>
        rsvp.mutateAsync({
            calendarId: event.calendarId,
            eventId: event.parentEventId || event.id,
            status,
            ...(scope === 'this' && { scope, recurrenceDate: event.occurrenceDate }),
        });

    const handleRsvpScopeConfirm = async (scope: RecurrenceScope) => {
        if (!rsvpAwaitingScope) return;
        await reply(rsvpAwaitingScope, scope);
        setRsvpAwaitingScope(null);
    };

    const handleRsvp = (status: RsvpStatus) => {
        if (isPartOfSeries) {
            setRsvpAwaitingScope(status);
            setShowRsvpScopeDialog(true);
            return;
        }
        setSentRsvpStatus(status);
        void runReply(async () => {
            await reply(status);
        });
    };

    return (
        <>
            <DetailColumn
                width="detail"
                onClose={onClose}
                actions={
                    <>
                        {canEdit && (
                            <>
                                <TooltipButton icon={Pencil} tooltipText="Edit event" onClick={edit} />
                                <TooltipButton
                                    icon={Trash2}
                                    tooltipText="Delete event"
                                    onClick={() =>
                                        isPartOfSeries ? setShowRecurringDeleteDialog(true) : setShowDeleteDialog(true)
                                    }
                                />
                            </>
                        )}
                        {canExport && (
                            <TooltipButton
                                icon={Download}
                                tooltipText="Export event"
                                disabled={isExporting}
                                // An occurrence is drawn from its series, so the series is what leaves.
                                onClick={() =>
                                    void exportCalendar(ownerId, event.calendarId, [event.parentEventId || event.id])
                                }
                            />
                        )}
                    </>
                }
            >
                <EventDetailCard
                    title={event.title}
                    status={event.status}
                    start={event.startTime}
                    end={event.endTime}
                    allDay={event.allDay}
                    timezone={event.timezone}
                    rrule={event.rrule}
                    location={event.location}
                    description={event.description}
                    organizer={event.data?.organizer}
                    attendees={attendees}
                    meta={
                        (calendarName || isPrivate || isFree) && (
                            <div className="min-w-0 space-y-1">
                                {calendarName && (
                                    <div className="flex items-center gap-1.5">
                                        <Calendar className="h-3 w-3 shrink-0" />
                                        <span className="min-w-0 truncate">
                                            {calendarName}
                                            {sharedCalendar && !event.invitation && event.createByUserId && (
                                                <>
                                                    {' '}
                                                    · Created by <UserNameCard reference={event.createByUserId} />
                                                </>
                                            )}
                                        </span>
                                    </div>
                                )}
                                {isPrivate && (
                                    <div className="flex items-center gap-1.5">
                                        <Lock className="h-3 w-3 shrink-0" />
                                        <span>Private</span>
                                    </div>
                                )}
                                {isFree && (
                                    <div className="flex items-center gap-1.5">
                                        <Briefcase className="h-3 w-3 shrink-0" />
                                        <span>Free</span>
                                    </div>
                                )}
                            </div>
                        )
                    }
                >
                    {event.invitation && myAttendeeStatus && (
                        <DetailSection label="RSVP">
                            <div className="flex gap-2">
                                {RSVP_CHOICES.map(({ status, icon: Icon, label }) => (
                                    <Button
                                        key={status}
                                        size="sm"
                                        variant={myAttendeeStatus === status ? 'default' : 'outline'}
                                        pending={replying && sentRsvpStatus === status}
                                        disabled={replying && sentRsvpStatus !== status}
                                        onClick={() => handleRsvp(status)}
                                        className="gap-1"
                                    >
                                        <Icon className="h-3 w-3" /> {label}
                                    </Button>
                                ))}
                            </div>
                        </DetailSection>
                    )}
                </EventDetailCard>
            </DetailColumn>

            <ConfirmDialog
                open={showDeleteDialog}
                onOpenChange={setShowDeleteDialog}
                title="Delete event"
                description={
                    <>
                        Delete <strong>{event.title}</strong>? {deleteTells && `${deleteTells} `}This cannot be undone.
                    </>
                }
                onConfirm={() => handleDelete()}
                confirmText="Delete"
                destructive
            />

            <RecurringActionDialog
                open={showRecurringDeleteDialog}
                onOpenChange={setShowRecurringDeleteDialog}
                title="Delete recurring event"
                description={deleteTells}
                onConfirm={handleDelete}
            />

            <RecurringActionDialog
                open={showRsvpScopeDialog}
                onOpenChange={setShowRsvpScopeDialog}
                title="RSVP for recurring event"
                onConfirm={handleRsvpScopeConfirm}
                options={['this', 'all']}
            />

            <EditEventDialog
                key={editMount}
                open={editOpen}
                onOpenChange={setEditOpen}
                event={event}
                ownerId={ownerId}
                onSaved={onSaved}
            />

            <ProgressDialog open={isExporting} title="Exporting event" />
        </>
    );
}
