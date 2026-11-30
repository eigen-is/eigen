// Types the calendar store's own modules share, such as the arguments of an event write, and the link the home relay
// and inbound mail vouch for when a REQUEST arrives. The types the web app reads live with the shared calendar types.

import type { Attendee, CreateEventInput, EventData, Organizer } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import type { EventPatch } from '../ical/ical-component';
import type { ParsedEvent, RecurrenceId } from '../ical/ical-parse';

// What the transport vouches for about an inbound REQUEST: the relay envelope, or a verified mail sender. None of it
// comes from the message body.
// `organizerUserId` is where the answer goes: the organizer's Home, a person's or a team's, or the sender's mailbox as an
// email reference. `createByUserId` is who wrote the event, as its creator stamp names them.
export type InvitationLink = {
    organizerEmail: string;
    organizerEventId: string;
    organizerUserId: Reference;
    createByUserId: Reference;
};

// Who answers an invitation: a member over the relay, by the stamp on their line, a sender by mail by their address,
// or the owner of a copy, by whichever their own line carries.
export type Answerer = { ref?: Reference; email?: string };

// A REQUEST from one Home to another: one series' events, or one occurrence's, and the link its envelope vouches for.
export type InvitationRequest = { events: readonly ParsedEvent[]; link: InvitationLink };

// One occurrence a message names: its sender's key, and the RECURRENCE-ID a mailed message states, null from the relay,
// which the receiver keys again in the series it holds.
export type OccurrenceRef = { recurrenceDate: string; recurrenceId: RecurrenceId | null };

// The wire shape minus the positional calendarId, plus the fields only the server sets, which the web app never sends.
export type CreateEventArgs = Omit<CreateEventInput, 'calendarId'> & {
    sequence?: number;
    // Set only by an invitation receiver. The organizer's stamp replaces the local clock, so the next message can be
    // ordered against it, and a copy of one date keeps the organizer's RECURRENCE-ID.
    dtstamp?: Date | null;
    recurrenceId?: RecurrenceId | null;
    createByUserId?: string | null;
    uid?: string | null;
};

// An event's people as a request sends them: a picked member's `ref` is only a claim until the write checks it.
export type EventDataInput = Omit<EventData, 'attendees' | 'organizer'> & {
    attendees?: (Omit<Attendee, 'ref'> & { ref?: string })[];
    organizer?: Omit<Organizer, 'ref'> & { ref?: string };
};

// A create and a patch as they reach the store, before their people are stamped.
export type CreateEventRequest = Omit<CreateEventArgs, 'data'> & { data?: EventDataInput | null };
export type EventPatchRequest = Omit<EventPatch, 'data'> & { data?: EventDataInput | null };
