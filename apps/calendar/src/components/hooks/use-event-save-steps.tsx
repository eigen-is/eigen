// The questions a save of an event asks before its one write, which Edit event and a drop in a calendar view share:
// what a move to another calendar does beyond the move, which dates of a series it changes, then whether to send update
// emails when guests of those dates hear of it. Cancel at any writes nothing. The write names the series and the date
// the user opened and sends only what changed, for the server to apply at that scope; a move is the whole series. The
// host holds the etag it answers to and decides what a refusal does.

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
import { RECURRENCE_SCOPES } from '@workspace/lib/types/calendar';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import type { HeldEtag } from '@workspace/lib/use-held-etag';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import type { ReactNode } from 'react';
import { RecurringActionDialog } from '../recurring-action-dialog';

const SERIES_SCOPES = RECURRENCE_SCOPES.filter((scope) => scope !== 'this');
// Only the organizer splits a series.
const GUEST_SCOPES = RECURRENCE_SCOPES.filter((scope) => scope !== 'this-and-following');

// `scope` is null until the user picks one, and stays null for an event that doesn't repeat. A move names its target,
// and `notes` say what it does beyond the move.
type Write = {
    changes: EventChanges;
    scope: RecurrenceScope | null;
    target?: CalendarOption;
    notes: readonly string[];
};
type Question = Write & {
    step: 'move' | 'scope' | 'send';
    answer: (saved: CalendarEvent | false) => void;
    answered: Promise<CalendarEvent | false>;
};

type EventSaveSteps = {
    // Resolves once written, with the stored event, or false when the user cancelled a question. With a `target` it
    // moves the event there.
    save: (changes: EventChanges, target?: CalendarOption) => Promise<CalendarEvent | false>;
    asking: boolean;
    cancel: () => void;
    // The caller mounts them, beside its own form or view.
    dialogs: ReactNode;
};

// Whether a write at `scope` tells anyone: the server tells every guest of the dates it changes, before and after it,
// but the calendar's owner, or on a team's calendar the organizer. The opened date's guests hear every scope.
export function useMailsGuests(
    event: CalendarEventOccurrence,
    ownerId: string,
): (changes: EventChanges, scope: RecurrenceScope | null) => boolean {
    const me = useMyCalendarPerson();
    // A date with its own guest list holds the series' list only on the series' own row.
    const { data: series } = useEvent(ownerId, event.calendarId, event.parentEventId);

    return (changes, scope) => {
        // A series not loaded, or failed to, may have guests.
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
}

export function useEventSaveSteps(event: CalendarEventOccurrence, ownerId: string, held: HeldEtag): EventSaveSteps {
    const updateEvent = useUpdateEvent(ownerId);
    const moveEvent = useMoveEvent(ownerId);
    const mailsGuests = useMailsGuests(event, ownerId);
    const { open, value: question, setOpen, openDialog } = useDialogValue<Question>();
    const repeats = isSeriesOccurrence(event);

    // A date holds no rule of its own and private is for a series: both are for this and the following dates, or all.
    const scopesFor = (changes: EventChanges) => {
        if (event.invitation) return GUEST_SCOPES;
        return 'rrule' in changes || changes.visibility ? SERIES_SCOPES : undefined;
    };

    // A move to another owner is a new event there, so the user hears first what each side is told.
    const moveNotes = (changes: EventChanges, target: CalendarOption, scope: RecurrenceScope | null) => {
        const crossHome = target.ownerId !== ownerId;
        return [
            ...(crossHome && event.invitation
                ? ['It becomes your own event there: the invitation loses its link, and the organizer sees a decline.']
                : []),
            ...(crossHome && !event.invitation && mailsGuests(changes, scope)
                ? ['It becomes a new event there: its guests are told it was cancelled and get a new invitation.']
                : []),
            ...(repeats && Object.keys(changes).length > 0 ? ['Your changes apply to every date of the series.'] : []),
        ];
    };

    // A move to another owner asks no send question: its notes said what each side hears. A change to an invitation is
    // the guest's own. Free alone is no news to guests, unless it splits the series and invites them to a new one.
    const sends = ({ changes, scope, target }: Write) =>
        !event.invitation &&
        (!target || target.ownerId === ownerId) &&
        (scope === 'this-and-following' || Object.keys(changes).some((field) => field !== 'availability')) &&
        mailsGuests(changes, scope);

    // The one write, at a scope or, for an event that doesn't repeat, null, or the move to `target`.
    const write = ({ changes, scope, target }: Write) =>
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

    // After the move or scope question, the send question or the write. The answered dialog waits for the save's
    // answer, since its own close afterwards is a cancel.
    const next = async (asked: Question) => {
        if (!sends(asked)) return asked.answer(await write(asked));
        openDialog({ ...asked, step: 'send' });
        await asked.answered;
    };

    const cancel = () => {
        setOpen(false);
        question?.answer(false);
    };
    const closed = (isOpen: boolean) => {
        if (!isOpen) cancel();
    };

    return {
        save: (changes, target) => {
            // A guest's copy of a series is private as a whole.
            const whole = target || (event.invitation && changes.visibility);
            const scope = whole && repeats ? ('all' as const) : null;
            const saving = { changes, scope, target, notes: target ? moveNotes(changes, target, scope) : [] };
            const step = saving.notes.length ? 'move' : repeats && !scope ? 'scope' : sends(saving) && 'send';
            if (!step) return write(saving);
            const { promise, resolve } = Promise.withResolvers<CalendarEvent | false>();
            openDialog({ ...saving, step, answer: resolve, answered: promise });
            return promise;
        },
        asking: open,
        cancel,
        dialogs: question && (
            <>
                <ConfirmDialog
                    open={open && question.step === 'move'}
                    onOpenChange={closed}
                    title={
                        question.target?.ownerId === ownerId
                            ? 'Move to another calendar?'
                            : 'Move to another calendar owner?'
                    }
                    description={question.notes.join(' ')}
                    confirmText="Move"
                    size={question.notes.length > 1 ? 'lg' : 'sm'}
                    onConfirm={() => next(question)}
                />
                <RecurringActionDialog
                    open={open && question.step === 'scope'}
                    onOpenChange={closed}
                    title="Edit recurring event"
                    onConfirm={(scope) => next({ ...question, scope })}
                    options={scopesFor(question.changes)}
                />
                <ConfirmDialog
                    open={open && question.step === 'send'}
                    onOpenChange={closed}
                    title="Send update emails to guests?"
                    description="Guests get an email about this change. Cancel keeps the event as it was."
                    confirmText="Send"
                    onConfirm={async () => question.answer(await write(question))}
                />
            </>
        ),
    };
}
