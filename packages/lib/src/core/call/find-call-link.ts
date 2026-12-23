// Finds the call an event's texts lead to, for a Join such as the one on its card: a call on this server, Google Meet,
// Microsoft Teams or Zoom. The texts may be a stranger's, such as an invitation's, so an address counts only by its
// parsed origin. It also gives an event's place without that call, for a view with room for one short line.

import { findWebLinks } from '@workspace/lib/validation';
import { withoutLinkLine } from './call-link';
import { callUrl, parseCallLink } from './open-call';

// The link as the text holds it, the address to open, and whose call it is when it isn't on this server.
export type CallLink = { written: string; href: string; service?: string };

const SERVICES: readonly { service: string; origin: RegExp; path: RegExp }[] = [
    { service: 'Google Meet', origin: /^https:\/\/meet\.google\.com$/, path: /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i },
    { service: 'Teams', origin: /^https:\/\/teams\.microsoft\.com$/, path: /^\/(l\/meetup-join|meet)\/./ },
    { service: 'Teams', origin: /^https:\/\/teams\.live\.com$/, path: /^\/meet\/./ },
    // A company has a subdomain of its own, such as us02web.zoom.us.
    { service: 'Zoom', origin: /^https:\/\/([a-z0-9-]+\.)*zoom\.us$/, path: /^\/(j|w|s|my|wc)\/./ },
];

export function findCallLink(location: string | null, description: string | null): CallLink | null {
    for (const { href: written } of [location, description].flatMap((text) => findWebLinks(text ?? ''))) {
        const meeting = parseCallLink(written);
        if (meeting) return { written, href: callUrl(meeting) };
        // A description another calendar wrote may be HTML, which escapes an address's &.
        const url = URL.parse(written.replaceAll('&amp;', '&'));
        const found = url && SERVICES.find(({ origin, path }) => origin.test(url.origin) && path.test(url.pathname));
        if (found) return { written, href: url.href, service: found.service };
    }
    return null;
}

// A location that is only a link gives the service's name, or nothing for a call on this server.
export function placeWithoutCall(location: string | null): string {
    const call = findCallLink(location, null);
    if (!call) return location ?? '';
    return withoutLinkLine(location, call.written).trim() || (call.service ?? '');
}
