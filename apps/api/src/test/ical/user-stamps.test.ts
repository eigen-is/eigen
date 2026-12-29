import { describe, expect, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Attendee, CalendarEvent } from '@workspace/lib/types/calendar';
import type ICAL from 'ical.js';
import {
    applyEdits,
    buildResource,
    keepOrganizers,
    parseIcs,
    parseResource,
    patchEvent,
    projectResource,
    restampResource,
    serializeEventForImip,
    serializeResource,
    spliceBlocks,
} from '../../lib/ical';
import { vcal } from '../ics-test-helpers';

const ALICE = testRef('Alice'.padEnd(32, '0'));
const ANNA = testRef('Anna'.padEnd(32, '0'));
const BOB = testRef('Bob'.padEnd(32, '0'));
const NEW_ANNA = testRef('NewAnna'.padEnd(32, '1'));
const TEAM = testRef(`team_${'Sales'.padEnd(32, '2')}`);

const CTX = { now: new Date('2026-06-01T10:00:00Z'), actorIsOrganizer: true };

const people = (stamped: boolean) => {
    const stamp = (ref: string) => (stamped ? `;X-EIGEN-USER=${ref}` : '');
    return [
        `ORGANIZER;CN=Alice${stamp(ALICE)}:mailto:alice@eigen.example`,
        `ATTENDEE;CN=Anna;PARTSTAT=ACCEPTED${stamp(ANNA)}:mailto:anna@eigen.example`,
        `ATTENDEE;CN=Bob;X-NUM-GUESTS=2${stamp(BOB)}:mailto:bob@eigen.example`,
        'ATTENDEE;CN=Olga:mailto:olga@outside.org',
    ];
};

const master = (...lines: string[]) => [
    'BEGIN:VEVENT',
    'UID:series@eigen',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Weekly sync',
    'SEQUENCE:3',
    'DTSTART:20260415T100000Z',
    'DTEND:20260415T110000Z',
    'RRULE:FREQ=WEEKLY;COUNT=8',
    ...lines,
    'END:VEVENT',
];

// The occurrence of 22 April, moved two hours later.
const moved = (...lines: string[]) => [
    'BEGIN:VEVENT',
    'UID:series@eigen',
    'RECURRENCE-ID:20260422T100000Z',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Weekly sync (moved)',
    'DTSTART:20260422T120000Z',
    'DTEND:20260422T130000Z',
    ...lines,
    'END:VEVENT',
];

// The occurrence of 29 April, moved an hour later.
const movedLater = (...lines: string[]) => [
    'BEGIN:VEVENT',
    'UID:series@eigen',
    'RECURRENCE-ID:20260429T100000Z',
    'DTSTAMP:20260101T000000Z',
    'SUMMARY:Weekly sync (later)',
    'DTSTART:20260429T110000Z',
    'DTEND:20260429T120000Z',
    ...lines,
    'END:VEVENT',
];

const STORED = vcal(master(...people(true)));

// Each VEVENT's person stamps, by the line's name and address, as the bytes carry them.
function stampsOf(resource: ICAL.Component): Array<Record<string, string | undefined>> {
    return parseResource(serializeResource(resource))
        .getAllSubcomponents('vevent')
        .map((vevent) =>
            Object.fromEntries(
                [...vevent.getAllProperties('organizer'), ...vevent.getAllProperties('attendee')].map((prop) => [
                    `${prop.name} ${String(prop.getFirstValue()).toLowerCase()}`,
                    prop.getFirstParameter('x-eigen-user') || undefined,
                ]),
            ),
        );
}

const EVERY_STAMP = {
    'organizer mailto:alice@eigen.example': ALICE,
    'attendee mailto:anna@eigen.example': ANNA,
    'attendee mailto:bob@eigen.example': BOB,
    'attendee mailto:olga@outside.org': undefined,
};

const row = (email: string, extra: Partial<Attendee> = {}): Attendee => ({
    email,
    status: 'pending',
    role: 'required',
    ...extra,
});

const SERIES: CalendarEvent = {
    id: 'evt-master',
    calendarId: 'cal-1',
    uid: 'series@eigen',
    uri: 'series.ics',
    title: 'Weekly sync',
    description: null,
    location: null,
    startTime: new Date('2026-04-15T10:00:00Z'),
    endTime: new Date('2026-04-15T11:00:00Z'),
    allDay: false,
    rrule: 'FREQ=WEEKLY;COUNT=8',
    timezone: null,
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed',
    visibility: 'public',
    availability: 'busy',
    sequence: 3,
    etag: 'e',
    data: {
        organizer: { email: 'alice@eigen.example', name: 'Alice', ref: ALICE },
        attendees: [row('anna@eigen.example', { ref: ANNA }), row('olga@outside.org')],
    },
    createByUserId: ALICE,
    invitation: false,
    createdAt: new Date('2026-01-02T03:04:05Z'),
    updatedAt: new Date('2026-02-03T04:05:06Z'),
};

const OCCURRENCE: CalendarEvent = {
    ...SERIES,
    id: 'evt-moved',
    parentEventId: SERIES.id,
    recurrenceDate: '2026-04-22',
    rrule: null,
    startTime: new Date('2026-04-22T12:00:00Z'),
    endTime: new Date('2026-04-22T13:00:00Z'),
};

describe('a CalDAV PUT', () => {
    test('a moved occurrence the phone sent without stamps inherits every stamp, and so does every block', () => {
        const incoming = parseResource(vcal(master(...people(false)), moved(...people(false))));
        restampResource(incoming, parseResource(STORED), {}, new Map());

        expect(stampsOf(incoming)).toEqual([EVERY_STAMP, EVERY_STAMP]);
    });

    test('a body with no stamps at all gets the stored ones back by address, whatever case it writes', () => {
        const bare = people(false).map((line) =>
            line.replace('mailto:anna@eigen.example', 'MAILTO:Anna@Eigen.example'),
        );
        const incoming = parseResource(vcal(master(...bare)));
        restampResource(incoming, parseResource(STORED), {}, new Map());

        expect(stampsOf(incoming)).toEqual([EVERY_STAMP]);
    });

    test("a client's own stamp loses to the stored one, and on a new address it keeps nothing", () => {
        const forged = people(false).map((line) =>
            line.replace(':mailto:anna@eigen.example', `;X-EIGEN-USER=${NEW_ANNA}:mailto:anna@eigen.example`),
        );
        const incoming = parseResource(
            vcal(master(...forged, `ATTENDEE;X-EIGEN-USER=${NEW_ANNA}:mailto:new@eigen.example`)),
        );
        restampResource(incoming, parseResource(STORED), {}, new Map());

        expect(stampsOf(incoming)).toStrictEqual([{ ...EVERY_STAMP, 'attendee mailto:new@eigen.example': undefined }]);
        expect(serializeResource(incoming)).not.toContain(NEW_ANNA);
    });

    test('a person found stamps only an address the stored event does not list, in every block', () => {
        const incoming = parseResource(
            vcal(
                master(...people(false), 'ATTENDEE:mailto:Carol@eigen.example'),
                moved(...people(false), 'ATTENDEE:mailto:dave@outside.org', 'ATTENDEE:mailto:carol@eigen.example'),
            ),
        );
        const found = new Map([
            ['carol@eigen.example', NEW_ANNA],
            ['anna@eigen.example', NEW_ANNA],
            ['olga@outside.org', BOB],
        ]);
        restampResource(incoming, parseResource(STORED), {}, found);

        const [series, occurrence] = stampsOf(incoming);
        expect(series).toEqual({ ...EVERY_STAMP, 'attendee mailto:carol@eigen.example': NEW_ANNA });
        expect(occurrence).toEqual({
            ...EVERY_STAMP,
            'attendee mailto:carol@eigen.example': NEW_ANNA,
            'attendee mailto:dave@outside.org': undefined,
        });
    });

    test('an address the stored event lists twice in one block gives its stamp to both lines', () => {
        const anna = 'ATTENDEE:mailto:anna@eigen.example';
        const stored = parseResource(vcal(master(anna, `ATTENDEE;X-EIGEN-USER=${ANNA}:mailto:anna@eigen.example`)));
        const incoming = parseResource(vcal(master(anna, anna)));
        restampResource(incoming, stored, {}, new Map());

        expect(serializeResource(incoming).split(`X-EIGEN-USER=${ANNA}`)).toHaveLength(3);
    });

    test('an organizer who joins as a guest takes the stamp the event holds for the address', () => {
        const incoming = parseResource(vcal(master(...people(false), 'ATTENDEE:mailto:alice@eigen.example')));
        restampResource(incoming, parseResource(STORED), {}, new Map([['alice@eigen.example', NEW_ANNA]]));

        expect(stampsOf(incoming)[0]['attendee mailto:alice@eigen.example']).toBe(ALICE);
    });

    test('a stamp on the imported organizer line survives a body that strips it', () => {
        const imported = (stamp: string) => `X-EIGEN-IMPORTED-ORGANIZER${stamp}:jan@other.org`;
        const stored = parseResource(vcal(master(...people(true), imported(`;X-EIGEN-USER=${NEW_ANNA}`))));
        const incoming = parseResource(vcal(master(...people(false), imported(''))));
        restampResource(incoming, stored, {}, new Map());

        const lines = parseResource(serializeResource(incoming))
            .getFirstSubcomponent('vevent')
            ?.getAllProperties('x-eigen-imported-organizer');
        expect(lines?.map((line) => [line.getFirstValue(), line.getFirstParameter('x-eigen-user')])).toEqual([
            ['jan@other.org', NEW_ANNA],
        ]);
    });

    test('a new resource has no stored event, so only the people found are stamped', () => {
        const incoming = parseResource(vcal(master(...people(true))));
        restampResource(incoming, null, {}, new Map([['anna@eigen.example', ANNA]]));

        expect(stampsOf(incoming)).toEqual([
            {
                'organizer mailto:alice@eigen.example': undefined,
                'attendee mailto:anna@eigen.example': ANNA,
                'attendee mailto:bob@eigen.example': undefined,
                'attendee mailto:olga@outside.org': undefined,
            },
        ]);
    });
});

describe('the web form', () => {
    const stored = () => parseResource(vcal(master(...people(true)), moved(...people(true))));

    test("a row's reference replaces the stored stamp in every block, and a row with none inherits it", () => {
        const resource = stored();
        const attendees = [
            row('anna@eigen.example', { ref: NEW_ANNA, status: 'accepted', name: 'Anna' }),
            row('bob@eigen.example', { name: 'Bob' }),
            row('olga@outside.org', { name: 'Olga' }),
        ];
        expect(patchEvent(resource, null, { data: { attendees } }, CTX)).toBe(true);

        const expected = { ...EVERY_STAMP, 'attendee mailto:anna@eigen.example': NEW_ANNA };
        expect(stampsOf(resource)).toEqual([expected, expected]);
    });

    test('the first reference of an event that held none reaches that guest in every block', () => {
        const resource = parseResource(vcal(master(...people(false)), moved(...people(false))));
        const attendees = [
            row('anna@eigen.example', { ref: ANNA, status: 'accepted', name: 'Anna' }),
            row('bob@eigen.example', { name: 'Bob' }),
            row('olga@outside.org', { name: 'Olga' }),
        ];
        patchEvent(resource, null, { data: { attendees } }, CTX);

        expect(stampsOf(resource).map((stamps) => stamps['attendee mailto:anna@eigen.example'])).toEqual([ANNA, ANNA]);
        expect(stampsOf(resource).map((stamps) => stamps['attendee mailto:bob@eigen.example'])).toEqual([
            undefined,
            undefined,
        ]);
    });

    test('a guest the save adds carries its reference into every block it joins', () => {
        const resource = stored();
        const attendees = [
            row('anna@eigen.example', { status: 'accepted', name: 'Anna' }),
            row('bob@eigen.example', { name: 'Bob' }),
            row('olga@outside.org', { name: 'Olga' }),
            row('carol@eigen.example', { ref: NEW_ANNA }),
        ];
        patchEvent(resource, null, { data: { attendees } }, CTX);

        const expected = { ...EVERY_STAMP, 'attendee mailto:carol@eigen.example': NEW_ANNA };
        expect(stampsOf(resource)).toEqual([expected, expected]);
    });

    test('an organizer the save writes carries its reference', () => {
        const resource = parseResource(vcal(master(...people(false).slice(1))));
        const organizer = { email: 'anna@eigen.example', name: 'Anna', ref: ANNA };
        patchEvent(resource, null, { data: { organizer } }, CTX);

        expect(stampsOf(resource)[0]['organizer mailto:anna@eigen.example']).toBe(ANNA);
    });

    test("an organizer row's reference replaces the stamp of the same address in every block", () => {
        const resource = stored();
        const organizer = { email: 'alice@eigen.example', name: 'Alice', ref: NEW_ANNA };
        expect(patchEvent(resource, null, { data: { organizer } }, CTX)).toBe(true);

        const expected = { ...EVERY_STAMP, 'organizer mailto:alice@eigen.example': NEW_ANNA };
        expect(stampsOf(resource)).toEqual([expected, expected]);
    });

    // A relayed update names the team organizer on every message, and a redelivery must patch to nothing.
    test('an organizer row naming the team the line already holds changes nothing', () => {
        const resource = parseResource(
            vcal(master(`ORGANIZER;CN=Sales;X-EIGEN-USER=${TEAM}:mailto:sales@eigen.example`)),
        );
        const organizer = { email: 'sales@eigen.example', name: 'Sales', ref: TEAM };

        expect(patchEvent(resource, null, { data: { organizer } }, CTX)).toBe(false);
    });

    test('an occurrence moved from rows with no references inherits every stamp', () => {
        const resource = parseResource(STORED);
        const bare = {
            ...OCCURRENCE,
            data: { organizer: { email: 'alice@eigen.example' }, attendees: [row('anna@eigen.example')] },
        };
        applyEdits(resource, new Map([[bare.recurrenceDate, { kind: 'override', event: bare, ctx: CTX }]]));

        expect(stampsOf(resource)[1]).toEqual({
            'organizer mailto:alice@eigen.example': ALICE,
            'attendee mailto:anna@eigen.example': ANNA,
        });
    });

    test('a guest added to one occurrence only gets no stamp, and every other line keeps its own', () => {
        const resource = stored();
        const attendees = [
            row('anna@eigen.example', { status: 'accepted', name: 'Anna' }),
            row('bob@eigen.example', { name: 'Bob' }),
            row('olga@outside.org', { name: 'Olga' }),
            row('carol@eigen.example'),
        ];
        expect(patchEvent(resource, '2026-04-22', { data: { attendees } }, CTX)).toBe(true);

        // Strict, so the guest's line must be there in the occurrence and absent from the series.
        expect(stampsOf(resource)).toStrictEqual([
            EVERY_STAMP,
            { ...EVERY_STAMP, 'attendee mailto:carol@eigen.example': undefined },
        ]);
    });

    test('an occurrence deleted from the series leaves every other block its stamps', () => {
        const resource = parseResource(
            vcal(master(...people(true)), moved(...people(true)), movedLater(...people(true))),
        );
        applyEdits(resource, new Map([['2026-04-22', { kind: 'exclusion', id: 'evt-moved', ctx: CTX }]]));

        expect(stampsOf(resource)).toEqual([EVERY_STAMP, EVERY_STAMP]);
    });

    test('an organizer line held in one block reaches a block that gains guests with its stamp', () => {
        const resource = parseResource(vcal(master(...people(true)), moved('ATTENDEE:mailto:olga@outside.org')));
        keepOrganizers(resource, { email: 'zed@eigen.example', name: 'Zed' }, CTX);

        expect(stampsOf(resource)[1]['organizer mailto:alice@eigen.example']).toBe(ALICE);
    });

    test("a saver who is a guest of the event takes the guest's stamp on the organizer line", () => {
        const anna = `ATTENDEE;X-EIGEN-USER=${ANNA}:mailto:anna@eigen.example`;
        const resource = parseResource(vcal(master(anna), moved('ATTENDEE:mailto:olga@outside.org')));
        keepOrganizers(resource, { email: 'anna@eigen.example', name: 'Anna' }, CTX);

        expect(stampsOf(resource).map((block) => block['organizer mailto:anna@eigen.example'])).toEqual([ANNA, ANNA]);
    });

    test("the saver's organizer line carries the saver's reference on every block that gains guests", () => {
        const resource = parseResource(
            vcal(master('ATTENDEE:mailto:olga@outside.org'), moved('ATTENDEE:mailto:olga@outside.org')),
        );
        keepOrganizers(resource, { email: 'anna@eigen.example', name: 'Anna', ref: ANNA }, CTX);

        expect(stampsOf(resource).map((block) => block['organizer mailto:anna@eigen.example'])).toEqual([ANNA, ANNA]);
    });
});

describe('a resource built from rows', () => {
    test("a new series, its override and a filed copy carry the rows' stamps", () => {
        const expected = {
            'organizer mailto:alice@eigen.example': ALICE,
            'attendee mailto:anna@eigen.example': ANNA,
            'attendee mailto:olga@outside.org': undefined,
        };
        expect(stampsOf(buildResource([SERIES, OCCURRENCE]))).toEqual([expected, expected]);
        // A filed copy of one date holds no master.
        expect(stampsOf(buildResource([OCCURRENCE]))).toEqual([expected]);
    });
});

describe('what leaves the Home', () => {
    const storedBytes = serializeResource(buildResource([SERIES, OCCURRENCE]));

    test('an iMIP body carries no person stamp, whatever the method', () => {
        for (const method of ['REQUEST', 'REPLY', 'CANCEL'] as const) {
            expect(serializeEventForImip(SERIES, method)).not.toContain('X-EIGEN-');
            expect(serializeEventForImip(OCCURRENCE, method, SERIES)).not.toContain('X-EIGEN-');
        }
    });

    test('the .ics export drops the stamp and keeps the rest of the line', () => {
        const long = `ATTENDEE;CN=A name long enough to fold the line;X-NUM-GUESTS=2;X-EIGEN-USER=${BOB}:mailto:bob@eigen.example`;
        const zones = new Map<string, string[]>();
        const events: string[][] = [];
        spliceBlocks(storedBytes, zones, events);
        spliceBlocks(vcal(master(long)), zones, events);
        const exported = events.flat().join('\r\n');

        expect(exported).not.toContain('X-EIGEN-');
        const [attendee] = parseResource(vcal(events[2])).getAllSubcomponents('vevent')[0].getAllProperties('attendee');
        expect(attendee?.toJSON()).toEqual([
            'attendee',
            { cn: 'A name long enough to fold the line', 'x-num-guests': '2' },
            'cal-address',
            'mailto:bob@eigen.example',
        ]);
    });

    test("a CalDAV GET's stored bytes keep the stamps for the owner's own devices", () => {
        expect(storedBytes).toContain(`X-EIGEN-USER=${ANNA}`);
    });
});

describe('the projection', () => {
    test('the trusted projection gives the reference on each stamped attendee and on the organizer', () => {
        const [series] = projectResource(parseResource(STORED)).events;

        expect(series.data?.organizer?.ref).toBe(ALICE);
        expect(series.data?.attendees?.map((attendee) => attendee.ref)).toEqual([ANNA, BOB, undefined]);
    });

    test('a stamp that is no reference gives none', () => {
        const odd = vcal(
            master(
                'ORGANIZER;X-EIGEN-USER=external_ada@outside.org:mailto:ada@outside.org',
                'ATTENDEE;X-EIGEN-USER=not a reference:mailto:anna@eigen.example',
                'ATTENDEE;X-EIGEN-USER=Bob@Eigen.example:mailto:bob@eigen.example',
            ),
        );
        const [series] = projectResource(parseResource(odd)).events;

        expect(series.data?.organizer?.ref).toBeUndefined();
        expect(series.data?.attendees?.map((attendee) => attendee.ref)).toEqual([undefined, undefined]);
    });

    test('a stamp names a member, so a team on a guest, an org or an address gives no reference', () => {
        const id = 'a'.repeat(32);
        const odd = vcal(
            master(
                'ORGANIZER;X-EIGEN-USER=bob@eigen.example:mailto:bob@eigen.example',
                `ATTENDEE;X-EIGEN-USER=team_${id}:mailto:anna@eigen.example`,
                `ATTENDEE;X-EIGEN-USER=org_${id}:mailto:olga@outside.org`,
            ),
        );
        const [series] = projectResource(parseResource(odd)).events;

        expect(series.data?.organizer?.ref).toBeUndefined();
        expect(series.data?.attendees?.map((attendee) => attendee.ref)).toEqual([undefined, undefined]);
    });

    // A team with a mailbox organizes its calendar's events, so its own stamp names it; a guest is always a person.
    test("an organizer line may name a team, and a guest's line never does", () => {
        const team = vcal(
            master(
                `ORGANIZER;CN=Sales;X-EIGEN-USER=${TEAM}:mailto:sales@eigen.example`,
                `ATTENDEE;X-EIGEN-USER=${TEAM}:mailto:anna@eigen.example`,
            ),
        );
        const [series] = projectResource(parseResource(team)).events;

        expect(series.data?.organizer?.ref).toBe(TEAM);
        expect(series.data?.attendees?.map((attendee) => attendee.ref)).toEqual([undefined]);
    });

    test('a quoted id reads as one, and a list or an empty value reads as none', () => {
        const odd = vcal(
            master(
                `ORGANIZER;X-EIGEN-USER="${ALICE}":mailto:alice@eigen.example`,
                `ATTENDEE;X-EIGEN-USER=${ANNA},${BOB}:mailto:anna@eigen.example`,
                'ATTENDEE;X-EIGEN-USER=:mailto:bob@eigen.example',
            ),
        );
        const [series] = projectResource(parseResource(odd)).events;

        expect(series.data?.organizer?.ref).toBe(ALICE);
        expect(series.data?.attendees?.map((attendee) => attendee.ref)).toEqual([undefined, undefined]);
    });

    test("a client's bytes read before the restamp give no reference", () => {
        const [series] = parseIcs(STORED).events;

        expect(series.data?.organizer).toEqual({ email: 'alice@eigen.example', name: 'Alice' });
        expect(series.data?.attendees?.some((attendee) => 'ref' in attendee)).toBe(false);
    });
});
