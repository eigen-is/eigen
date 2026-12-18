// Saves an event a drag dropped in a calendar view, such as the time grid or the month. A view mounts it for one drop,
// bound to the event's owner as Edit event is, and it asks what a save of an event asks, such as which events of a
// series move; a cancel puts the event back. A drop with nothing to ask saves at once, and a save hands the stored
// event back to the view. A refused save reloads and toasts through the save's own error path, and an open question
// stays for a retry.

import { rethrowUntoasted } from '@workspace/lib/api-error';
import type { EventTimes } from '@workspace/lib/calendar';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { useEffect, useEffectEvent } from 'react';
import type { EventSave } from './hooks/use-event-detail-state';
import { useEventSaveSteps } from './hooks/use-event-save-steps';

export type EventDropHostProps = {
    // As the list has it now, so a retry answers to the reloaded etag.
    event: CalendarEventOccurrence;
    moved: EventTimes;
    ownerId: string;
    onSaved: (save: EventSave) => void;
    onDone: () => void;
};

export function EventDropHost({ event, moved, ownerId, onSaved, onDone }: EventDropHostProps) {
    const saveSteps = useEventSaveSteps(event, ownerId, useHeldEtag(event.etag, false));

    // The absolute slot it was dropped on, so a retry after a reload lands there too.
    const save = useEffectEvent(() => {
        void saveSteps
            .save(moved)
            .then((saved) => saved && onSaved({ occurrence: event, saved, startTime: moved.startTime }))
            .catch(rethrowUntoasted)
            .finally(onDone);
    });
    useEffect(() => {
        save();
    }, []);

    return saveSteps.dialogs;
}
