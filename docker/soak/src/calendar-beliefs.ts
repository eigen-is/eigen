// What a soak user believes of its calendar events: each event's title, etag and guests, and what each guest's linked
// copy should show once the last write reached it, changed by each op as the server changes them. The Calendar domain
// compares them with each user's listing at the end, and judges what a grantee reads of a shared calendar by its level.

import type { CalendarEvent, FreeBusyBlock, SharedWithMeCalendar } from '@workspace/lib/types/calendar';
import type { CalendarLevel } from './access';
import type { OpClass, Problem, Window } from './harness';
import { CANARY_TOKEN, RELAY_LOST, UNCERTAIN } from './harness';

// What the last write to one guest should have left, a copy or none after a removal or a delete, and when its answer
// came, after which the home relay pushes it.
type Copy = { at: number; live: boolean };

export type Belief = {
    owner: number;
    marker: string;
    calendarId: string;
    recurring: boolean;
    id: string | null;
    title: string;
    etag: string;
    live: boolean;
    guests: number[];
    copies: Record<number, Copy>;
    // An op on it got no clear answer, so the final check accepts any title and its copies either way.
    uncertain?: boolean;
    // That op was a create or a delete, so the event may be missing too.
    mayBeGone?: boolean;
};

// One occurrence as a range read lists it; a copy names its organizer's event.
export type ListedEvent = { id: string; title: string; etag: string; organizerEventId: string | null };

export const OCCURRENCES = 3;
// How long after its answer a write's push to its guests may still be on its way.
const RELAY_SLACK_MS = 10_000;

export function calendarMarkerOf(title: string): string | undefined {
    return title.match(/\bevt-u\d+-\d+\b/)?.[0];
}

export function newEvent(owner: number, marker: string, calendarId: string, recurring: boolean): Belief {
    const title = `${marker} r0`;
    return { owner, marker, calendarId, recurring, id: null, title, etag: '', live: true, guests: [], copies: {} };
}

// Every guest the write reached, before or after it, now expects what this write sent them.
export function wrote(
    belief: Belief,
    at: number,
    change: Partial<Pick<Belief, 'id' | 'title' | 'etag' | 'live' | 'guests'>>,
): void {
    const before = belief.guests;
    Object.assign(belief, change);
    for (const guest of new Set([...before, ...belief.guests])) {
        belief.copies[guest] = { at, live: belief.live && belief.guests.includes(guest) };
    }
}

// The relay keeps no queue and a graceful restart drains its pushes, so only a kill can lose one.
function pushKilled(copy: Copy, windows: readonly Window[]): boolean {
    return windows.some((w) => w.kind === 'kill' && copy.at <= w.back && copy.at + RELAY_SLACK_MS >= w.start);
}

export function compareCalendar(
    user: number,
    beliefs: readonly Belief[],
    listed: readonly ListedEvent[],
    windows: readonly Window[],
): Problem[] {
    const problems: Problem[] = [];
    const add = (what: string, detail: string) => problems.push({ what, detail: `u${user} ${detail}` });
    const byMarker = Map.groupBy(listed, (l) => calendarMarkerOf(l.title));
    const found = (marker: string, copies: boolean) =>
        (byMarker.get(marker) ?? []).filter((l) => (l.organizerEventId !== null) === copies);
    for (const b of beliefs) {
        if (b.owner === user) {
            const here = found(b.marker, false);
            const ids = new Set(here.map((l) => l.id)).size;
            const want = b.recurring ? OCCURRENCES : 1;
            const [at] = here;
            let wrong: string | null = null;
            if (b.uncertain) {
                add(UNCERTAIN, `event ${b.marker}`);
                if (ids > 1 || (ids === 0 && !b.mayBeGone)) wrong = `listed as ${ids} events`;
            } else if (!b.live) wrong = here.length > 0 ? 'listed, believed deleted' : null;
            else if (ids !== 1) wrong = `listed as ${ids} events`;
            else if (here.length !== want) wrong = `has ${here.length} occurrences, believed ${want}`;
            else if (at.id !== b.id || at.title !== b.title || at.etag !== b.etag)
                wrong = `listed as "${at.title}" ${at.etag}, believed "${b.title}" ${b.etag}`;
            if (wrong) add('calendar events', `${b.marker} ${wrong}`);
        }
        const copy = b.copies[user];
        if (!copy) continue;
        const here = found(b.marker, true);
        const ids = new Set(here.map((l) => l.id)).size;
        let off: string | null = null;
        if (!copy.live) off = ids > 0 ? `copy of ${b.marker} listed, believed gone` : null;
        else if (ids !== 1) off = `${ids} copies of ${b.marker}`;
        else if (here[0].title !== b.title || here[0].organizerEventId !== b.id)
            off = `copy of ${b.marker} is "${here[0].title}", believed "${b.title}"`;
        if (ids <= 1 && off && pushKilled(copy, windows)) add(RELAY_LOST, off);
        else if (ids <= 1 && b.uncertain) add(UNCERTAIN, `copy of ${b.marker}`);
        else if (off) add('calendar copies', off);
    }
    const believed = new Map(beliefs.map((b) => [b.marker, b]));
    const strays = new Set<string>();
    for (const [marker, here] of byMarker) {
        if (marker === undefined) continue;
        const b = believed.get(marker);
        for (const l of here) {
            const known = b && (l.organizerEventId === null ? b.owner === user : user in b.copies);
            if (!known && !strays.has(l.id)) {
                strays.add(l.id);
                add('calendar events', `"${l.title}" listed, never believed`);
            }
        }
    }
    return problems;
}

// A wrong answer beside a 2xx the op's own row already counts.
type Wrong = { cls: OpClass; detail: string } | null;

// Under free-busy the grantee sees only blocks of time, so a title or a token is a LEAK; under read or write it sees
// every event the beliefs hold there.
export function rangeProblem(
    level: CalendarLevel,
    listed: readonly (Pick<CalendarEvent, 'title'> | FreeBusyBlock)[],
    titles: readonly string[],
): Wrong {
    if (level === 'free-busy') {
        const text = JSON.stringify(listed);
        if (!CANARY_TOKEN.test(text) && calendarMarkerOf(text) === undefined) return null;
        return { cls: 'LEAK', detail: `free-busy shows ${text.slice(0, 200)}` };
    }
    const shown = new Set(listed.flatMap((e) => ('title' in e ? [e.title] : [])));
    const missing = titles.filter((title) => !shown.has(title));
    return missing.length === 0 ? null : { cls: 'FAIL_OUTCOME', detail: `${level} read misses ${missing.join(', ')}` };
}

export function sharedWithMeProblem(
    level: CalendarLevel | 'none',
    listed: readonly SharedWithMeCalendar[],
    calId: string,
): Wrong {
    const entry = listed.find((c) => c.calendarId === calId);
    if (level === 'none')
        return entry ? { cls: 'LEAK', detail: `lists ${calId} as ${entry.permission}, revoked` } : null;
    if (entry?.permission === level) return null;
    return { cls: 'FAIL_OUTCOME', detail: `lists ${calId} as ${entry?.permission ?? 'absent'}, believed ${level}` };
}

// A refusal under a level that can't write means the event was never made; an answer that isn't clear may have made it.
export function settleSharedCreate(
    belief: Belief,
    cls: OpClass,
    made: Pick<CalendarEvent, 'id' | 'etag'> | null,
): void {
    if (cls === 'refused') belief.live = false;
    else if (made) wrote(belief, Date.now(), { id: made.id, etag: made.etag });
    else {
        belief.uncertain = true;
        belief.mayBeGone = true;
    }
}
