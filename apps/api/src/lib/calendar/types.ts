// Types the calendar store's own modules share, such as the arguments of an event write, and the link the home relay
// and inbound mail vouch for when a REQUEST arrives. The types the web app reads live with the shared calendar types.

import type {
    Attendee,
    CalendarEvent,
    CalendarShare,
    CreateEventInput,
    EventAvailability,
    EventChanges,
    EventData,
    SeriesScope,
} from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';

// Who may import or export: a Free/busy share holds no event to put in a file.
export type TransferPermission = Exclude<CalendarShare['permission'], 'free-busy'>;

// What the relay envelope or a verified mail sender vouches for about an inbound REQUEST, never its body. The answer
// goes to `organizerUserId`, a Home or the sender's mailbox, and `createByUserId` is who wrote the event.
export type InvitationLink = {
    // In the form cleanAddress gives.
    organizerEmail: string;
    organizerEventId: string;
    organizerUserId: Reference;
    createByUserId: Reference;
    // The organizer's id of the series this one was split from. A relayed message alone names it.
    splitFrom?: string;
};

// A REQUEST from one Home to another: one series' events, or one occurrence's, and the link its envelope vouches for.
export type InvitationRequest = { events: readonly ParsedEvent[]; link: InvitationLink };

// One occurrence a message names: its sender's key, and the RECURRENCE-ID a mailed message states, null from the relay,
// which the receiver keys again in the series it holds.
export type OccurrenceRef = { recurrenceDate: string; recurrenceId: RecurrenceId | null };

// A master and its exceptions, cancelled ones included. An event that doesn't repeat is a master with no dates.
export type Series = { master: CalendarEvent; dates: readonly CalendarEvent[] };

// One series an organizer's write changed, `before` null when it is new. `splitFrom` is the organizer's id of the series
// a new one was split from.
export type SeriesChange = { before: Series | null; after: Series; splitFrom?: string };

// What one guest hears after an organizer's write: `date` null is the whole series, and `master` is the series the
// message names its date through, as the guest last saw it for a CANCEL and as it is now for a REQUEST.
export type GuestMessage = {
    guest: Attendee;
    method: 'REQUEST' | 'CANCEL';
    isNew: boolean;
    date: CalendarEvent | null;
    master: CalendarEvent;
};

// The wire shape minus the positional calendarId, plus the fields only the server sets, which the web app never sends.
export type CreateEventArgs = Omit<CreateEventInput, 'calendarId'> & {
    // A date of a series, which a series edit or an inbound message adds as its own VEVENT. A cancelled one is an
    // exclusion.
    recurrenceDate?: string | null;
    status?: CalendarEvent['status'];
    availability?: EventAvailability;
    sequence?: number;
    // Set only by an invitation receiver. The organizer's stamp replaces the local clock, so the next message can be
    // ordered against it, and a copy of one date keeps the organizer's RECURRENCE-ID.
    dtstamp?: Date | null;
    recurrenceId?: RecurrenceId | null;
    createByUserId?: Reference | null;
    uid?: string | null;
};

// A guest as a request sends them: a picked member's `ref` is only a claim until the write checks it.
export type AttendeeInput = Omit<Attendee, 'ref'> & { ref?: string };
export type EventDataInput = Omit<EventData, 'attendees'> & { attendees?: AttendeeInput[] };

// A create and a patch as they reach the store, before their people are stamped. A create is an event of its own,
// never one date of a series.
export type CreateEventRequest = Omit<CreateEventArgs, 'data' | 'recurrenceDate' | 'status' | 'availability'> & {
    data?: EventDataInput | null;
};
export type EventPatchRequest = Omit<EventChanges, 'data'> & {
    data?: EventDataInput | null;
} & SeriesScope;
