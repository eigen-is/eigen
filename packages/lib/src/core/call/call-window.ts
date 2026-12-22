// Opens a call in this tab. It is a page load, so the call page starts without Eigen's event stream, whichever app the
// person came from.

import { getMeetAppUrl } from '@workspace/lib/api';
import type { CallPlace } from '@workspace/lib/types/call';
import { callPlaceKey } from '@workspace/lib/types/call';

export function callUrl(place: CallPlace): string {
    return new URL(getMeetAppUrl(`/${callPlaceKey(place)}`), window.location.origin).href;
}

export function openCallWindow(place: CallPlace): void {
    window.location.href = callUrl(place);
}
