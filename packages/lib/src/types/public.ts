// Who a person is and what the server is, as the browser asks it. Anyone may ask the /p/ routes, before a login too,
// for a member's or a team's name and photo and for the server's own config, such as its name and version. Someone
// signed in asks the lookup for who a stored reference is, such as the author of a message or a share entry. A person
// without a photo has a picture drawn here, in their own color.

import { lightenColor, userColor } from '../constants/colors';
import type { LandingLink } from './settings';

// The lookup's answer for one reference. A former member keeps a name and never an address, and an address names
// only itself, never the member who holds it today. A visitor without a login gets only a member's or a team's name
// and photo, and nobody for the rest.
export type Person =
    | { kind: 'member'; name: string; email: string; avatar: string }
    | { kind: 'former'; name: string }
    | { kind: 'team'; name: string; avatar: string }
    | { kind: 'email'; email: string; memberDomain: boolean }
    | { kind: 'nobody' };

// The picture of a person without a photo: a square in their color, a little lighter toward the top, round where it
// shows.
export function colorSquareSvg(color: string): string {
    const gradient = `<linearGradient id="g" x2="0" y2="1"><stop stop-color="${lightenColor(color, 0.25)}"/><stop offset="1" stop-color="${color}"/></linearGradient>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">${gradient}<rect width="256" height="256" fill="url(#g)"/></svg>`;
}

// That picture drawn in the browser, so an address or a name never goes into a URL, where a log would keep it.
export function drawnAvatar(text: string): string {
    return `data:image/svg+xml,${encodeURIComponent(colorSquareSvg(userColor(text)))}`;
}

const DELETED_ACCOUNT_LABEL = 'Deleted account';

// A person in words, such as in a history row or a notification's text.
export function personLabel(person: Person): string {
    switch (person.kind) {
        case 'member':
        case 'team':
            return person.name;
        case 'former':
            return `${person.name} (deleted)`;
        case 'email':
            return person.email;
        case 'nobody':
            return DELETED_ACCOUNT_LABEL;
    }
}

export type PublicConfig = {
    domain: string;
    mailDomain: string;
    orgName: string;
    orgId: string;
    defaultTeamId?: string;
    version: string;
    commit?: string;
    builtAt?: Date;
    waitlistEnabled: boolean;
    landingLinks: LandingLink[];
    showInstall: boolean;
    // What the server calls itself, "eigen" unless its owner set a name or a logo.
    brandName: string;
    demoMode: boolean;
    mailEnabled: boolean;
    publicLinks: boolean;
    // The domains whose people may sign in through a login system, once the domain is proven, sorted.
    ssoDomains: string[];
};

// The answer for an invite link's token: who the invite is for and where the new address will live, or only that
// the link is not valid, such as when it expired or was used.
export type InviteCheck = { valid: false } | { valid: true; email: string; orgName: string; mailDomain: string };
