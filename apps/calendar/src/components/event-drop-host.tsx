// Saves an event a drag dropped in a calendar view, such as the time grid or the month. A view mounts it for one drop,
// bound to the event's owner as Edit event is. A series first asks which events move, and an event with guests asks
// before its new time is sent to them; a cancel at either puts the event back. A drop with nothing to ask saves at
// once, and a save hands the stored event back to the view. A refused save reloads and toasts through the save's own
// error path, and an open question stays for a retry.

import { rethrowUntoasted } from '@workspace/lib/api-error';
import type { EventTimes } from '@workspace/lib/calendar';
import { isAttendee, occurrenceScopes, useMyCalendarPerson, useSaveOccurrence } from '@workspace/lib/calendar';
import type { CalendarEventOccurrence, CalendarPerson, RecurrenceScope } from '@workspace/lib/types/calendar';
import { referenceKind } from '@workspace/lib/types/owner';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { useEffect, useEffectEvent, useState } from 'react';
import type { EventSave } from './hooks/use-event-detail-state';
import { RecurringActionDialog } from './recurring-action-dialog';

export type EventDropHostProps = {
    // As the list has it now, so a retry answers to the reloaded etag.
    event: CalendarEventOccurrence;
    moved: EventTimes;
    ownerId: string;
    onSaved: (save: EventSave) => void;
    onDone: () => void;
};

export function EventDropHost({ event, moved, ownerId, onSaved, onDone }: EventDropHostProps) {
    const me = useMyCalendarPerson();
    const held = useHeldEtag(event.etag, false);
    const save = useSaveOccurrence(ownerId, held);
    // Asked of the event as it was dropped, so a reload under an open question doesn't change it. The server tells
    // every guest but the organizer and, unless the team organizes, the saver.
    const [asks] = useState(() => {
        const organizer: CalendarPerson = event.data?.organizer ?? {};
        const selves = organizer.ref && referenceKind(organizer.ref) === 'team' ? [organizer] : [me, organizer];
        return {
            scopes: occurrenceScopes(event),
            guests: (event.data?.attendees ?? []).some((guest) => !selves.some((self) => isAttendee(guest, self))),
        };
    });
    const [scope, setScope] = useState<RecurrenceScope | null>(null);

    // The absolute slot it was dropped on, so a retry after a reload lands there too.
    const write = (picked: RecurrenceScope) =>
        held.saveHeld(async () => {
            const saved = await save({ occurrence: event, scope: picked, edited: { ...event, ...moved } });
            onSaved({ occurrence: event, saved, startTime: moved.startTime });
        });

    const saveAtOnce = useEffectEvent(() => {
        if (asks.scopes.length > 0 || asks.guests) return;
        void write('all').catch(rethrowUntoasted).finally(onDone);
    });
    useEffect(() => {
        saveAtOnce();
    }, []);

    const close = (open: boolean) => {
        if (!open) onDone();
    };

    return (
        <>
            <RecurringActionDialog
                open={asks.scopes.length > 0 && !scope}
                onOpenChange={close}
                title="Edit recurring event"
                options={asks.scopes}
                onConfirm={async (picked) => {
                    if (!asks.guests) {
                        await write(picked);
                        return;
                    }
                    setScope(picked);
                    return false;
                }}
            />
            <ConfirmDialog
                open={asks.guests && (asks.scopes.length === 0 || !!scope)}
                onOpenChange={close}
                title="Send update emails to guests?"
                description="Your guests will get the event's new time."
                confirmText="Send"
                onConfirm={() => write(scope ?? 'all')}
            />
        </>
    );
}
