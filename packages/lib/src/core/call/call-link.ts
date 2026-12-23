// The link of a call as text: making one of a Meeting, reading which Meeting one names, and leaving it out of a text
// that holds it. The browser and the API both use it, so it imports nothing of React and takes the address of Meet's
// start page, such as https://eigen.example/meet/ with the slash at its end.

import type { MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';

export function linkOfMeeting(home: string, meeting: MeetingRef): string {
    return `${home}${meetingKey(meeting)}`;
}

// Null for anything but the link of a call there, so what somebody pasted is never opened as it is.
export function meetingOfLink(home: string, text: string): MeetingRef | null {
    const meet = new URL(home);
    const typed = text.trim();
    const url = URL.parse(typed.startsWith(`${meet.host}/`) ? `${meet.protocol}//${typed}` : typed);
    if (url?.origin !== meet.origin || !url.pathname.startsWith(meet.pathname)) return null;
    const [ownerId, meetingId, ...rest] = url.pathname.slice(meet.pathname.length).replace(/\/$/, '').split('/');
    return ownerId && meetingId && rest.length === 0 ? { ownerId, meetingId } : null;
}

// The text without a line that holds only the link. A sentence around it stays whole.
export function withoutLinkLine(text: string | null, link: string): string {
    const lines = text?.split('\n') ?? [];
    return lines.filter((line) => line.trim() !== link).join('\n');
}
