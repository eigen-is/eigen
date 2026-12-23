// The link of a call: what it looks like, which Meeting a pasted one names, and opening it in this tab. Opening is a
// page load, so the call page starts without Eigen's event stream, whichever app the person came from.

import { getMeetAppUrl } from '@workspace/lib/api';
import type { MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';

export function callUrl(meeting: MeetingRef): string {
    return new URL(getMeetAppUrl(`/${meetingKey(meeting)}`), window.location.origin).href;
}

// Null for anything but the link of a call on this server, so what somebody pasted is never opened as it is.
export function parseCallLink(text: string): MeetingRef | null {
    const home = new URL(getMeetAppUrl('/'), window.location.origin);
    const typed = text.trim();
    const url = URL.parse(typed.startsWith(`${home.host}/`) ? `${home.protocol}//${typed}` : typed);
    if (url?.origin !== home.origin || !url.pathname.startsWith(home.pathname)) return null;
    const [ownerId, meetingId, ...rest] = url.pathname.slice(home.pathname.length).replace(/\/$/, '').split('/');
    return ownerId && meetingId && rest.length === 0 ? { ownerId, meetingId } : null;
}

export function openCall(meeting: MeetingRef): void {
    window.location.href = callUrl(meeting);
}
