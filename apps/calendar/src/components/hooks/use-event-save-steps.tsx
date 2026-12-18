// The questions a save of an event asks before its one write, which Edit event and a drop in a calendar view share:
// which dates of a series it changes, then whether to send update emails when guests of those dates hear of it. Cancel
// at either writes nothing. The write names the series and the date the user opened, and sends only what changed, for
// the server to apply at that scope. A move to another calendar is always the whole series, so it asks only the
// second. The host holds the etag it answers to and decides what a refusal does.

import {
    isAttendee,
    isSeriesOccurrence,
    useEvent,
    useMoveEvent,
    useMyCalendarPerson,
    useUpdateEvent,
} from '@workspace/lib/calendar';
import type {
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarOption,
    EventChanges,
    RecurrenceScope,
} from '@workspace/lib/types/calendar';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import type { HeldEtag } from '@workspace/lib/use-held-etag';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import type { ReactNode } from 'react';
import { RecurringActionDialog } from '../recurring-action-dialog';

// `scope` is null until the user picks one, and stays null for an event that doesn't repeat. A move names its target.
type Question = {
    changes: EventChanges;
    scope: RecurrenceScope | null;
    target?: CalendarOption;
    answer: (saved: CalendarEvent | false) => void;
};

type EventSaveSteps = {
    // Resolves once written, with the stored event, or false when the user cancelled a question.
    save: (changes: EventChanges) => Promise<CalendarEvent | false>;
    // The same for a move to another calendar. Another owner's has asked its host's own question already.
    move: (changes: EventChanges, target: CalendarOption) => Promise<CalendarEvent | false>;
    asking: boolean;
    cancel: () => void;
    // The caller mounts them, beside its own form or view.
    dialogs: ReactNode;
};

export function useEventSaveSteps(event: CalendarEventOccurrence, ownerId: string, held: HeldEtag): EventSaveSteps {
    const me = useMyCalendarPerson();
    const updateEvent = useUpdateEvent(ownerId);
    const moveEvent = useMoveEvent(ownerId);
    // A date with its own guest list holds the series' list only on the series' own row.
    const { data: series } = useEvent(ownerId, event.calendarId, event.parentEventId);
    const { open, value: question, setOpen, openDialog } = useDialogValue<Question>();
    const repeats = isSeriesOccurrence(event);

    // The server tells every guest of the dates the save changes, before and after it, but the calendar's owner, or on
    // a team's calendar the organizer. The opened date's guests hear every scope, since it changes at each.
    const mailsGuests = (changes: EventChanges, scope: RecurrenceScope | null) => {
        // A series not loaded, or failed to, may have guests, so the save asks.
        if (scope !== 'this' && event.parentEventId && !series) return true;
        const owner = ownerId === me.ref ? me : { ref: parseReference(ownerId)?.ref };
        const self = parseOwnerId(ownerId).type === 'team' ? (event.data?.organizer ?? me) : owner;
        const told = [
            ...(event.data?.attendees ?? []),
            ...(changes.data?.attendees ?? []),
            ...(scope === 'this' ? [] : (series?.data?.attendees ?? [])),
        ];
        return told.some((guest) => !isAttendee(guest, self));
    };

    // The one write, at a scope or, for an event that doesn't repeat, null, or the move to `target`.
    const write = ({ changes, scope, target }: Omit<Question, 'answer'>) =>
        held.saveHeld(() => {
            const at = { calendarId: event.calendarId, id: event.parentEventId || event.id, etag: held.heldEtag };
            const occurrence = scope && { occurrence: event.occurrenceDate };
            return target
                ? moveEvent.mutateAsync({
                      ...at,
                      ...occurrence,
                      targetCalendarId: target.id,
                      targetOwnerId: target.ownerId,
                      ...changes,
                  })
                : updateEvent.mutateAsync({ ...at, ...(scope && { scope, ...occurrence }), ...changes });
        });

    const cancel = () => {
        setOpen(false);
        question?.answer(false);
    };
    const closed = (isOpen: boolean) => {
        if (!isOpen) cancel();
    };

    return {
        save: (changes) => {
            if (!repeats && !mailsGuests(changes, null)) return write({ changes, scope: null });
            return new Promise((answer) => openDialog({ changes, scope: null, answer }));
        },
        move: (changes, target) => {
            const scope = repeats ? 'all' : null;
            const asks = target.ownerId === ownerId && Object.keys(changes).length > 0 && mailsGuests(changes, scope);
            if (!asks) return write({ changes, scope, target });
            return new Promise((answer) => openDialog({ changes, scope, target, answer }));
        },
        asking: open,
        cancel,
        dialogs: question && (
            <>
                <RecurringActionDialog
                    open={open && repeats && !question.scope}
                    onOpenChange={closed}
                    title="Edit recurring event"
                    onConfirm={async (scope) => {
                        if (!mailsGuests(question.changes, scope)) {
                            question.answer(await write({ ...question, scope }));
                            return;
                        }
                        openDialog({ ...question, scope });
                        return false;
                    }}
                />
                <ConfirmDialog
                    open={open && (!repeats || !!question.scope)}
                    onOpenChange={closed}
                    title="Send update emails to guests?"
                    description="Your guests will get the event's new time."
                    confirmText="Send"
                    onConfirm={async () => question.answer(await write(question))}
                />
            </>
        ),
    };
}
