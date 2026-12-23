// The marks a user puts on an event that no column of the database holds, such as private, read from the text of a
// stored file. The calendar store reads them for each file its rows come from, and an export for the files it writes.
// It goes over the lines and builds no component, because a range read asks for every file it shows events of.

import { EIGEN } from './ical-parse';

// `isPrivate` answers for one row by its id: by its own VEVENT, or by its series' master.
export type EventMarks = { holdsPrivate: boolean; isPrivate: (eventId: string) => boolean };

const EVENT_ID = `${EIGEN.eventId.toUpperCase()}:`;
// A group prefix (`A.CLASS`) names the same property.
const CLASS_LINE = /^(?:[^:;]*\.)?CLASS[:;]/;
const PUBLIC_LINE = /^[^:;]*(?:;(?:[^":]|"[^"]*")*)?:PUBLIC$/i;

// The text is ical.js's own, so names are upper case and a line ends in CRLF alone: a bare CR or a U+2028 is text.
// What can't be read as public is private: another value (RFC 5545 § 3.8.1.3), and an id no VEVENT names.
export function readMarks(ics: string): EventMarks {
    const text = ics.replaceAll('\r\n ', '');
    if (!text.includes('CLASS')) return { holdsPrivate: false, isPrivate: () => false };

    const publicIds = new Set<string>();
    let holdsPrivate = false;
    let seriesPrivate = false;
    let vevent: { id: string; isPrivate: boolean; isDate: boolean } | null = null;
    let depth = 0;
    for (const line of text.split('\r\n')) {
        if (line.startsWith('BEGIN:')) {
            depth++;
            if (depth === 2 && line === 'BEGIN:VEVENT') vevent = { id: '', isPrivate: false, isDate: false };
        } else if (line.startsWith('END:')) {
            depth--;
            if (depth !== 1 || !vevent) continue;
            if (vevent.isPrivate) {
                holdsPrivate = true;
                seriesPrivate ||= !vevent.isDate;
            } else {
                publicIds.add(vevent.id);
            }
            vevent = null;
        } else if (vevent && depth === 2) {
            if (line.startsWith(EVENT_ID)) vevent.id = line.slice(EVENT_ID.length);
            else if (line.startsWith('RECURRENCE-ID')) vevent.isDate = true;
            else if (CLASS_LINE.test(line) && !PUBLIC_LINE.test(line)) vevent.isPrivate = true;
        }
    }
    return { holdsPrivate, isPrivate: (id) => holdsPrivate && (seriesPrivate || !publicIds.has(id)) };
}
