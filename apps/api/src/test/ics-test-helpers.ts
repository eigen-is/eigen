// Calendar files as another client writes them, for the tests that hand Eigen an `.ics` through CalDAV, an import or
// an invitation by mail: the file around the blocks, one event, and the time zone most of those tests travel through.
// The lines of a `.vcf`, the same format for a card, and a picture inside one stand here too. It loads no app.

// One `.ics` the way a client writes one to disk: CRLF, one VCALENDAR, a PRODID, and whatever blocks the
// test hands over in the order it hands them over (VTIMEZONEs first, then the VEVENTs that name them).
export const vcal = (...blocks: string[][]): string =>
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Another Client//EN', ...blocks.flat(), 'END:VCALENDAR'].join('\r\n');

// One VEVENT holding `lines` after its UID.
export const veventOf = (uid: string, lines: string[]): string[] => [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    ...lines,
    'END:VEVENT',
];

// New York's daylight-saving rules since 2007.
export const VTIMEZONE_NEW_YORK = [
    'BEGIN:VTIMEZONE',
    'TZID:America/New_York',
    'BEGIN:DAYLIGHT',
    'TZOFFSETFROM:-0500',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'DTSTART:20070311T020000',
    'TZNAME:EDT',
    'TZOFFSETTO:-0400',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:-0400',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'DTSTART:20071104T020000',
    'TZNAME:EST',
    'TZOFFSETTO:-0500',
    'END:STANDARD',
    'END:VTIMEZONE',
];

// A card's lines as they stand in a `.vcf`, each closed by CRLF.
export const vcard = (lines: string[]): string => `${lines.join('\r\n')}\r\n`;

export const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
