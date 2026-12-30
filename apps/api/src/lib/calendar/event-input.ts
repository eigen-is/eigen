// The rules a new event or occurrence must meet before the store writes it, the row its file is built from, and the
// person behind each address a save names. The event writes check and shape a create, a patch or an override here, and
// the invitation receiver shapes a filed copy the same way, so each new VEVENT starts from one row shape.

import { normalizeTimezone } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, EventData } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { cleanAddress, PERSON_REFUSALS, wireAddress } from '@workspace/lib/validation';
import ICAL from 'ical.js';
import { RRule } from 'rrule';
import { ApiError } from '../core';
import type { EventToBuild } from '../ical/ical-component';
import { clampStamp } from '../ical/ical-component';
import { isOutOfRangeRecurrenceStart, isTooCostlyRrule, MAX_LIST_VALUES } from '../ical/recurrence-limits';
import { acceptStamp, stampForGuest } from '../user/references';
import type { AttendeeInput, CreateEventArgs, EventDataInput } from './types';

// A file states a year in four digits, and a day of room keeps every zone's clock and an all-day end within them.
const LAST_END = Date.UTC(9999, 11, 31);

// What an event write refuses before it writes anything, so a refused one leaves the collection untouched.
export function validateEventInput(input: { rrule?: string | null; startTime: Date; endTime: Date }): void {
    const { rrule, startTime, endTime } = input;
    if (rrule) {
        // `new RRule` refuses what parseString lets through, such as BYSETPOS=0, and ical.js, which writes the file, values
        // rrule reads, such as a 40th day of the month.
        try {
            new RRule(RRule.parseString(rrule));
            ICAL.Recur.fromString(rrule);
        } catch {
            throw new ApiError(400, 'Invalid RRULE');
        }
        // Such a rule is never a real event, and walking it can hold the event loop for seconds or for ever.
        if (isTooCostlyRrule(rrule)) {
            throw new ApiError(
                400,
                `A repeat rule can't be sub-daily, list more than ${MAX_LIST_VALUES} values, state a DTSTART or have an INTERVAL other than 1 or a higher whole number`,
            );
        }
        if (isOutOfRangeRecurrenceStart(startTime)) {
            throw new ApiError(400, 'Recurring event start time is out of range');
        }
    }
    // Zero length stays legal: RFC 5545 §3.6.1 lets DTEND equal DTSTART.
    if (endTime < startTime) throw new ApiError(400, 'Event end time cannot be before start time');
    if (endTime.getTime() > LAST_END) throw new ApiError(400, 'An event must end before 31 December 9999');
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
        parentEventId: null,
        recurrenceDate: input.recurrenceDate ?? null,
        recurrenceId: input.recurrenceId,
        status: input.status ?? 'confirmed',
        visibility: input.visibility ?? 'public',
        availability: input.availability ?? 'busy',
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
// address takes a lookup's stamp or is refused, and a listed one keeps the stamp read before the lock.
export async function stampPeople(
    data: EventDataInput | null | undefined,
    held: ReadonlyMap<string, Reference | undefined>,
): Promise<EventData | null | undefined> {
    if (!data) return data;
    const { attendees, ...rest } = data;
    // A patch that names no guests must not carry the key, or it would clear the guests of what it is spread over.
    if (!attendees) return rest;
    const stamp = async ({ ref, ...row }: AttendeeInput): Promise<Attendee> => {
        const email = wireAddress(row.email);
        const address = cleanAddress(row.email);
        const stored = held.get(address);
        if (held.has(address) && (!ref || ref === stored)) return { ...row, email, ref: stored };
        if (!ref) return { ...row, email, ref: await stampForGuest(address) };
        const accepted = await acceptStamp(ref, email);
        if (!accepted) throw new ApiError(400, PERSON_REFUSALS.notTheirAddress);
        return { ...row, email, ref: accepted };
    };
    return { ...rest, attendees: await Promise.all(attendees.map(stamp)) };
}
