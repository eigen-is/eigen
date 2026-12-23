// The link of a call on this server as the browser knows it, and opening it in this tab. Opening is a page load, so the
// call page starts without Eigen's event stream, whichever app the person came from.

import { getMeetAppUrl } from '@workspace/lib/api';
import type { MeetingRef } from '@workspace/lib/types/call';
import { linkOfMeeting, meetingOfLink } from './call-link';

export function callUrl(meeting: MeetingRef): string {
    return linkOfMeeting(meetHome(), meeting);
}

export function parseCallLink(text: string): MeetingRef | null {
    return meetingOfLink(meetHome(), text);
}

export function openCall(meeting: MeetingRef): void {
    window.location.href = callUrl(meeting);
}

function meetHome(): string {
    return new URL(getMeetAppUrl('/'), window.location.origin).href;
}
