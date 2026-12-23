// Opens a call in this tab. It is a page load, so the call page starts without Eigen's event stream, whichever app the
// person came from.

import { getMeetAppUrl } from '@workspace/lib/api';
import type { MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';

export function callUrl(meeting: MeetingRef): string {
    return new URL(getMeetAppUrl(`/${meetingKey(meeting)}`), window.location.origin).href;
}

export function openCall(meeting: MeetingRef): void {
    window.location.href = callUrl(meeting);
}
