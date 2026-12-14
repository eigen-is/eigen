// Who a person is and what the server is, as the browser asks it. Anyone may ask the /p/ routes, before a login too,
// for a member's or a team's name and photo and for the server's own config, such as its name and version. Someone
// signed in asks the lookup for who a stored reference is, such as the author of a message or a share entry.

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

// A number drawn from a person's id, address or name, for what Eigen picks for them, such as the color of their cursor
// and the picture they have without a photo.
export function personSeed(text: string): number {
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    return Math.abs(hash);
}

// What the public avatar route takes in place of an id for a person it has none of, such as a contact outside Eigen:
// their seed. The address itself never goes into a URL, where a log would keep it.
const SEED_ID = /^seed_(\d{1,10})$/;

export function seedAvatarId(text: string): string {
    return `seed_${personSeed(text)}`;
}

export function parseSeedAvatarId(id: string): number | null {
    const match = SEED_ID.exec(id);
    return match && Number(match[1]);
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
    demoMode: boolean;
    mailEnabled: boolean;
    publicLinks: boolean;
    // The domains whose people may sign in through a login system, once the domain is proven, sorted.
    ssoDomains: string[];
};

// The answer for an invite link's token: who the invite is for and where the new address will live, or only that
// the link is not valid, such as when it expired or was used.
export type InviteCheck = { valid: false } | { valid: true; email: string; orgName: string; mailDomain: string };
