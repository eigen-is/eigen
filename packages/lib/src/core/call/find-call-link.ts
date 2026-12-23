// Finds the call an event's texts lead to, for a Join such as the one on its card: a call on this server, Google Meet or
// Microsoft Teams. The texts may be a stranger's, such as an invitation's, so an address counts only by its parsed origin.
// It also gives an event's place without that call, for a view with room for one short line.

import { findWebLinks } from '@workspace/lib/validation';
import { withoutLinkLine } from './call-link';
import { callUrl, parseCallLink } from './open-call';

// The link as the text holds it, and the address to open.
type CallLink = { written: string; href: string };

const CALL_PATHS: Record<string, RegExp> = {
    'https://meet.google.com': /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i,
    'https://teams.microsoft.com': /^\/(l\/meetup-join|meet)\/./,
    'https://teams.live.com': /^\/meet\/./,
};

export function findCallLink(location: string | null, description: string | null): CallLink | null {
    for (const { href: written } of [location, description].flatMap((text) => findWebLinks(text ?? ''))) {
        const meeting = parseCallLink(written);
        if (meeting) return { written, href: callUrl(meeting) };
        // A description another calendar wrote may be HTML, which escapes an address's &.
        const url = URL.parse(written.replaceAll('&amp;', '&'));
        if (url && CALL_PATHS[url.origin]?.test(url.pathname)) return { written, href: url.href };
    }
    return null;
}

// Empty when the location is only the call's link.
export function placeWithoutCall(location: string | null): string {
    const call = findCallLink(location, null);
    return call ? withoutLinkLine(location, call.written).trim() : (location ?? '');
}
