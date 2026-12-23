// The question a live call asks of the Home that keeps its Meeting: the Meeting as it is now, or null once it is
// deleted, and whether one person is a guest of its calendar event. Callers ask through the home relay. This file
// imports types only, which `bun run check` gates.

import type { CalendarPerson } from '@workspace/lib/types/calendar';
import type { Meeting } from '@workspace/lib/types/call';
import type { Answerers } from '../home/home-relay';

// `title` is the event's while the Meeting has one.
export type AskedMeeting = Pick<Meeting, 'title' | 'access'> & { invited: boolean };

export type CallQueries = {
    'call:meeting': { ask: { meetingId: string; who: CalendarPerson | null }; answer: AskedMeeting | null };
};

export const answerCall: Answerers<CallQueries> = {
    'call:meeting': async (home, { meetingId, who }) => {
        const meeting = await home.calls.getMeeting(meetingId);
        if (!meeting) return null;
        const event = home.hasCalendar ? home.calendar.getEventOfCall(meetingId, who) : null;
        return { access: meeting.access, title: event?.title ?? meeting.title, invited: event?.invited ?? false };
    },
};
