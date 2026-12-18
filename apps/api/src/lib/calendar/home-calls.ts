// The questions another home may ask of a calendar, such as which calendars a home has, each with the handler that
// answers it on the owner's Home. Callers ask through the home relay, and first leave out every owner without a home
// folder, so asking never creates a home. This file imports types only, which `bun run check` gates.

import type { CalendarEvent, CalendarItem, SharedWithMeCalendar } from '@workspace/lib/types/calendar';
import type { Caller } from '@workspace/lib/types/drive-access';
import type { Answerers } from '../home/home-relay';
import type { User } from '../user';

export type CalendarQueries = {
    // Null when the home has no calendar, such as a guest's, or a team's while it is off.
    'calendar:calendars': { ask: null; answer: CalendarItem[] | null };
    'calendar:shared-with': {
        ask: Caller;
        answer: SharedWithMeCalendar[];
    };
    // A series another home moves here, as its file, stored as new. The route checked `mover` may write `calendarId`.
    'calendar:moved-in': { ask: { calendarId: string; ics: string; mover: User }; answer: CalendarEvent };
};

// The share kinds answer only what the home's own share rows give the asker. The calendars kind lists every calendar
// of the home, and its callers ask only the user's own teams.
export const answerCalendar: Answerers<CalendarQueries> = {
    'calendar:calendars': async (home) => (home.hasCalendar ? home.calendar.getCalendars() : null),
    'calendar:shared-with': async (home, ask) => (home.hasCalendar ? home.calendar.getSharedWith(ask) : []),
    'calendar:moved-in': async (home, { calendarId, ics, mover }) =>
        home.calendar.storeMovedEvent(calendarId, ics, mover),
};
