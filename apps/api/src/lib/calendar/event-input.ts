// The rules a new event or occurrence must meet before the store writes it, the row its file is built from, and the
// person behind each address a save names. The event writes check and shape a create, a patch or an override here, and
// the invitation receiver shapes a filed copy the same way, so each new VEVENT starts from one row shape.

import { normalizeTimezone } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, EventData } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { memberAddress, PERSON_REFUSALS } from '@workspace/lib/validation';
import { RRule } from 'rrule';
import { getMailDomain, isMemberDomainAddress } from '../config/server-config';
import { ApiError } from '../core';
import type { EventToBuild } from '../ical/ical-component';
import { clampStamp } from '../ical/ical-component';
import { isOutOfRangeRecurrenceStart, isSubDailyRrule } from '../ical/recurrence-limits';
import { acceptStamp, stampForGuest } from '../user/references';
import type { AttendeeInput, CreateEventArgs, EventDataInput } from './types';

// What a create refuses before it writes anything, so a refused event leaves the collection untouched.
export function validateEventInput(input: { rrule?: string | null; startTime: Date; endTime: Date }): void {
    const rruleStr = input.rrule ?? null;
    if (rruleStr) {
        try {
            RRule.parseString(rruleStr);
        } catch {
            throw new ApiError(400, 'Invalid RRULE');
        }
        // Sub-daily recurrence is never a real event and lets one range query block the event loop.
        if (isSubDailyRrule(rruleStr)) throw new ApiError(400, 'Sub-daily recurrence is not supported');
        // Same DoS class: an out-of-range recurring dtstart makes rrule iterate dtstart→window.
        if (isOutOfRangeRecurrenceStart(input.startTime)) {
            throw new ApiError(400, 'Recurring event start time is out of range');
        }
    }
    // Zero length stays legal: RFC 5545 §3.6.1 lets DTEND equal DTSTART.
    if (input.endTime < input.startTime) throw new ApiError(400, 'Event end time cannot be before start time');
}

// The shape of a row about to be written; the VCALENDAR buildResource makes of it is what the projection re-derives.
export function eventForResource(args: {
    id: string;
    calendarId: string;
    uid: string;
    input: CreateEventArgs;
    now: Date;
}): EventToBuild {
    const { id, calendarId, uid, input, now } = args;
    return {
        id,
        calendarId,
        uid,
        uri: '',
        title: input.title.trim(),
        description: input.description ?? null,
        location: input.location ?? null,
        startTime: input.startTime,
        endTime: input.endTime,
        allDay: input.allDay,
        rrule: input.rrule ?? null,
        timezone: normalizeTimezone(input.timezone),
        parentEventId: input.parentEventId ?? null,
        recurrenceDate: input.recurrenceDate ?? null,
        recurrenceId: input.recurrenceId,
        status: input.status ?? 'confirmed',
        sequence: input.sequence ?? 0,
        etag: '',
        data: input.data ?? null,
        createByUserId: input.createByUserId ?? null,
        createdAt: now,
        // A receiver states the organizer's stamp, so the stored DTSTAMP is the revision the next message beats.
        updatedAt: clampStamp(input.dtstamp, now) ?? now,
    };
}

// Each guest of a save with the person behind its address: a newly picked stamp must be one the line may carry, a new
// address takes a lookup's stamp or is refused, and a listed one keeps the stamp read before the lock. A newly
// added member's line gets the address their account has, since a copy compares the two; a listed line keeps its
// spelling, which the other dates of its series are compared with.
export async function stampPeople(
    data: EventDataInput | null | undefined,
    held: ReadonlyMap<string, Reference | undefined>,
): Promise<EventData | null | undefined> {
    if (!data) return data;
    const stamp = async ({ ref, ...row }: AttendeeInput): Promise<Attendee> => {
        const typed = row.email.trim().toLowerCase();
        const stored = held.get(typed);
        if (held.has(typed) && (!ref || ref === stored)) return { ...row, ref: stored };
        const isMember = isMemberDomainAddress(typed);
        const address = isMember ? memberAddress(typed, getMailDomain()) : typed;
        const email = isMember ? address : row.email;
        if (!ref) return { ...row, email, ref: await stampForGuest(address) };
        const accepted = await acceptStamp(ref, address);
        if (!accepted) throw new ApiError(400, PERSON_REFUSALS.notTheirAddress);
        return { ...row, email, ref: accepted };
    };
    return { ...data, attendees: data.attendees && (await Promise.all(data.attendees.map(stamp))) };
}
