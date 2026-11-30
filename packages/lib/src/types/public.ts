// Who a person is and what the server is, as the browser asks it. Anyone may ask the /p/ routes, before a login too,
// for a user's or a team's name and photo and for the server's own config, such as its name and version. Someone
// signed in asks the lookup for who a stored reference is, such as the author of a message or a share entry.

import type { LandingLink } from './settings';

export type PublicUser = {
    name: string;
    email: string;
    avatar: string;
};

// The signed-in lookup's answer for one reference. A former member keeps a name and never an address, and an
// address names only itself, never the member who holds it today.
export type Person =
    | { kind: 'member'; name: string; email: string; avatar: string }
    | { kind: 'former'; name: string }
    | { kind: 'team'; name: string; avatar: string }
    | { kind: 'email'; email: string; memberDomain: boolean }
    | { kind: 'nobody' };

// A person the caller already holds as plain values, such as a contact card or a typed address. It is drawn as it is
// and never looked up, so an address in it never takes the name or photo of whoever holds it now.
export type PlainPerson = { name: string; email: string; imageUrl?: string };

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
    demoMode: boolean;
    mailEnabled: boolean;
    publicLinks: boolean;
};
