// Opens and finds the call window, a popup that keeps the call while the page that opened it moves on. Each place has a
// window name of its own, so a second call opens beside the first and asks there whether to leave it.

import { getMeetAppUrl } from '@workspace/lib/api';
import type { CallPlace } from '@workspace/lib/types/call';
import { callPlaceKey } from '@workspace/lib/types/call';

const WINDOW_FEATURES = 'popup,width=960,height=680';

export function callUrl(place: CallPlace): string {
    return new URL(getMeetAppUrl(`/${callPlaceKey(place)}`), window.location.origin).href;
}

// An empty address finds the window without loading it again, which would drop the call. From a tab the browser counts
// as unrelated it opens a blank one, which then loads the place and takes the call over.
export function openCallWindow(place: CallPlace): void {
    const opened = window.open('', `eigen-call-${callPlaceKey(place)}`, WINDOW_FEATURES);
    if (!opened) return;
    if (opened.location.href === 'about:blank') opened.location.href = callUrl(place);
    opened.focus();
}
