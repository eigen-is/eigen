// Who hears what after the organizer's own write, decided from the series before and after it, as sabre/vobject's
// iTIP broker does. A guest on the series hears the whole series when it changed for them, and otherwise each of its
// dates that changed, as a guest of single dates does. The event writes hand the result to tellGuests after the commit.

import { guestKey } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, CalendarEvent } from '@workspace/lib/types/calendar';
import { cleanAddress } from '@workspace/lib/validation';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import { dateOf } from './series';
import type { GuestMessage, Series } from './types';

// One guest hears a CANCEL before a REQUEST, so a date that moved to a new slot is gone before it comes back.
export function guestMessages(before: Series | null, after: Series): GuestMessage[] {
    const held = before?.master.status === 'cancelled' ? null : before;
    if (after.master.status === 'cancelled') {
        if (!held) return [];
        const master = slotSeen(held.master, after.master);
        return firstLines([held.master, ...held.dates].flatMap(guestsOf)).map((guest) => cancel(guest, null, master));
    }

    const cancels: GuestMessage[] = [];
    const requests: GuestMessage[] = [];
    const wasOnSeries = keysOf(held?.master);
    const isOnSeries = keysOf(after.master);
    const seriesChanged = !held || viewOf(held.master) !== viewOf(after.master);
    if (seriesChanged) {
        for (const guest of firstLines(guestsOf(after.master))) {
            requests.push(request(guest, !wasOnSeries.has(guestKey(guest)), null, after.master));
        }
        if (held) {
            const master = slotSeen(held.master, after.master);
            for (const guest of firstLines(guestsOf(held.master))) {
                if (!isOnSeries.has(guestKey(guest))) cancels.push(cancel(guest, null, master));
            }
        }
    }

    // Whoever the series' own messages reach hears nothing more about its dates.
    const onSeries = new Set(seriesChanged ? [...wasOnSeries, ...isOnSeries] : []);
    // A line spelled as a series line is on the series, so only the rest are cleaned: a series of thousands of guests
    // lists them on every date.
    const seriesLines = new Set([held?.master, after.master].flatMap(guestsOf).map((g) => g.ref ?? g.email));
    const holdsOthers = (date: CalendarEvent | undefined) =>
        guestsOf(date).some((g) => !seriesLines.has(g.ref ?? g.email) && !onSeries.has(guestKey(g)));
    const days = new Set([...(held?.dates ?? []), ...after.dates].flatMap((date) => date.recurrenceDate ?? []));
    for (const day of days) {
        const is = dateOf(after, day);
        const was = held && { date: dateOf(held, day), master: held.master };
        if (seriesChanged && !holdsOthers(was?.date) && !holdsOthers(is)) continue;
        // Dates pair by their original instant, so a series moved to another time holds new dates, not moved ones.
        const paired =
            was && (!seriesChanged || instantOf(was.master, day) === instantOf(after.master, day)) ? was : null;
        if (paired && viewOf(paired.date) === viewOf(is)) continue;
        const wasOn = keysOf(paired?.date);
        const isOn = paired ? keysOf(is) : new Set<string>();
        for (const guest of firstLines(guestsOf(is))) {
            const key = guestKey(guest);
            if (!onSeries.has(key)) requests.push(request(guest, !wasOn.has(key), is, after.master));
        }
        if (!was) continue;
        for (const guest of firstLines(guestsOf(was.date))) {
            const key = guestKey(guest);
            if (!onSeries.has(key) && !isOn.has(key)) cancels.push(cancel(guest, slotSeen(was.date, is), was.master));
        }
    }
    return [...cancels, ...requests];
}

function request(guest: Attendee, isNew: boolean, date: CalendarEvent | null, master: CalendarEvent): GuestMessage {
    return { guest, method: 'REQUEST', isNew, date, master };
}

function cancel(guest: Attendee, date: CalendarEvent | null, master: CalendarEvent): GuestMessage {
    return { guest, method: 'CANCEL', isNew: false, date, master };
}

// A CANCEL names the slot the guest last saw, at the revision the write gave it.
function slotSeen(seen: CalendarEvent, now: CalendarEvent): CalendarEvent {
    return { ...seen, sequence: now.sequence, updatedAt: now.updatedAt };
}

// A cancelled event is held by nobody.
function guestsOf(event: CalendarEvent | null | undefined): readonly Attendee[] {
    return event && event.status !== 'cancelled' ? (event.data?.attendees ?? []) : [];
}

function keysOf(event: CalendarEvent | null | undefined): ReadonlySet<string> {
    return new Set(guestsOf(event).map(guestKey));
}

// Two lines can name one mailbox, and that guest hears once.
function firstLines(lines: readonly Attendee[]): Attendee[] {
    return [...Map.groupBy(lines, guestKey).values()].flatMap((group) => group.slice(0, 1));
}

function instantOf(master: CalendarEvent, key: string): number {
    return computeOccurrenceTimes(master, key).startTime.getTime();
}

// What a guest gets of an event, minus its revision and ORGANIZER, which no save changes for them. A zone counts only
// beside a rule, which steps in it, and each guest by its key, so a swapped stamp reaches its new person.
function viewOf(event: CalendarEvent): string {
    const { title, description, location, startTime, endTime, allDay, rrule, status, data } = event;
    const guests = data?.attendees?.map((a) => [guestKey(a), cleanAddress(a.email), a.name, a.status, a.role]);
    const timezone = rrule && event.timezone;
    return JSON.stringify([
        title,
        description,
        location,
        startTime,
        endTime,
        allDay,
        rrule,
        timezone,
        status,
        data?.url,
        guests,
    ]);
}
