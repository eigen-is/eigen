// Who hears what after the organizer's own write, decided from the series before and after it, as sabre/vobject's
// iTIP broker does. A guest on the series hears the whole series when it changed for them, and otherwise each of its
// dates that changed, as a guest of single dates does. tellGuests calls it once the write is committed and delivers the
// result.

import { guestKey } from '@workspace/lib/calendar/calendar-utils';
import type { Attendee, CalendarEvent } from '@workspace/lib/types/calendar';
import { cleanAddress } from '@workspace/lib/validation';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import { yieldedDate } from './series';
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
    // Whoever the series' own messages reach hears nothing more about its dates.
    const onSeries = new Set<string>();
    if (!held || !sameView(held.master, after.master)) {
        const wasOn = keysOf(held?.master);
        for (const guest of firstLines(guestsOf(after.master))) {
            const key = guestKey(guest);
            requests.push(request(guest, !wasOn.has(key), null, after.master));
            onSeries.add(key);
        }
        for (const guest of firstLines(guestsOf(held?.master))) {
            const key = guestKey(guest);
            if (held && !onSeries.has(key)) cancels.push(cancel(guest, null, slotSeen(held.master, after.master)));
            onSeries.add(key);
        }
    }

    const holdsOthers = (date: CalendarEvent | null) => guestsOf(date).some((guest) => !onSeries.has(guestKey(guest)));
    // Grouped once, since a series can hold thousands of deleted dates.
    const heldRows = Map.groupBy(held?.dates ?? [], (date) => date.recurrenceDate);
    const afterRows = Map.groupBy(after.dates, (date) => date.recurrenceDate);
    const days = new Set([...heldRows.keys(), ...afterRows.keys()].filter((day) => day !== null));
    for (const day of days) {
        const is = afterRows.get(day)?.[0] ?? yieldedDate(after.master, day);
        const was = held && (heldRows.get(day)?.[0] ?? yieldedDate(held.master, day));
        if (!holdsOthers(was) && !holdsOthers(is)) continue;
        // Dates pair by their original instant, so a series moved to another time holds new dates, not moved ones.
        const paired = !!held && slotOf(held, day) === slotOf(after, day);
        if (paired && was && sameView(was, is)) continue;
        const wasOn = keysOf(paired ? was : null);
        const isOn = keysOf(paired ? is : null);
        for (const guest of firstLines(guestsOf(is))) {
            const key = guestKey(guest);
            if (!onSeries.has(key)) requests.push(request(guest, !wasOn.has(key), is, after.master));
        }
        for (const guest of firstLines(guestsOf(was))) {
            const key = guestKey(guest);
            if (held && was && !onSeries.has(key) && !isOn.has(key)) {
                cancels.push(cancel(guest, slotSeen(was, is), held.master));
            }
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

function slotOf({ master }: Series, key: string): number {
    return computeOccurrenceTimes(master, key).startTime.getTime();
}

// Whether a guest gets the same event, its revision and ORGANIZER aside, which no save changes for them. A date mostly
// repeats the lines of its series, so the addresses are cleaned only where the lines differ.
function sameView(a: CalendarEvent, b: CalendarEvent): boolean {
    return viewOf(a) === viewOf(b) || viewOf(a, cleanAddress) === viewOf(b, cleanAddress);
}

// A zone counts only beside a rule, which steps in it.
function viewOf(event: CalendarEvent, spell = (email: string) => email): string {
    const { title, description, location, startTime, endTime, allDay, rrule, status, data } = event;
    const when = [startTime, endTime, allDay, rrule, rrule && event.timezone, status];
    const guests = data?.attendees?.map((guest) => ({ ...guest, email: spell(guest.email) }));
    return JSON.stringify([title, description, location, event.visibility, when, data?.url, guests]);
}
