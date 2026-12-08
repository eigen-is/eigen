// A contact card as the web apps, the API and the CardDAV import all see it, and the input shapes a client writes.
// It also spells a contact's name, picks the address to reach a contact at and finds the contact an address belongs
// to, the way every view of a person reads them, such as a guest list, a contact card or a self card pushed to the
// user's profile.

import type { Reference } from './owner';

export type Address = {
    street?: string;
    city?: string;
    state?: string;
    zipCode?: string;
    country?: string;
};

// The fields a card owns and a client may write in a POST body. The server assigns everything else: it mints the id
// and computes the etag from the card file's bytes.
export type CreateContactInput = {
    firstName: string;
    lastName: string;
    email: string[];
    phone: string[];
    company?: string;
    jobTitle?: string;
    address?: Address[];
    birthday?: string;
    notes?: string;
    avatar?: string;
    labels?: string[];
    eigenId?: string;
};

// A stored contact as every read serves it: the server-assigned id and the etag of the card it was read from.
export type Contact = CreateContactInput & {
    id: string;
    // sha256 of the card file's bytes.
    etag: string;
};

// A PUT echoes the etag it loaded, so a stale form gets a 412 instead of overwriting a card that changed meanwhile.
// The id travels in the path, not the body.
export type UpdateContactInput = CreateContactInput & {
    etag: string;
};

// One entry of the address suggestions: personal contacts and team members merged without duplicates. A team member
// carries its team, so the command palette can open the member's page in that team, and its reference, so a picker
// that shares hands on the person and not the address. A personal contact may carry its card's photo.
export type ContactSuggestion = { id: string; displayName: string; email: string; avatar?: string } & (
    | { kind: 'team'; teamId: string; ref: Reference }
    | { kind: 'personal'; ref?: Reference }
);

// A card may come from a phone or an import with a part padded or left empty, so each part is trimmed before the join.
export function contactFullName(contact: Pick<Contact, 'firstName' | 'lastName'>): string {
    return `${contact.firstName.trim()} ${contact.lastName.trim()}`.trim();
}

// An address on the server's own mail domain names a member, so mail and chat go there before an outside address
// listed first on the card.
export function contactAddress(contact: Pick<Contact, 'email'>, mailDomain: string | undefined): string {
    const addresses = contact.email.map((email) => email.trim()).filter((email) => email.length > 0);
    return addresses.find((email) => isOnMailDomain(email, mailDomain)) || addresses[0] || '';
}

// Mail domains compare without case. Before the config loads there is no domain, and no address is on it.
export function isOnMailDomain(address: string, mailDomain: string | undefined): boolean {
    return !!mailDomain && address.toLowerCase().endsWith(`@${mailDomain.toLowerCase()}`);
}

// Mail addresses compare without case, so a contact saved as Grace@example.com is grace@example.com. The user's own
// card, the one with a self-link, is theirs alone: another address on it never names someone else as the user.
export function findContactByEmail(contacts: readonly Contact[], email: string): Contact | undefined {
    return contactsByEmail(contacts).get(email.toLowerCase());
}

// A list of a whole book asks once per row, so each list is indexed once. A list is never changed in place: a change
// makes a new one, which gets its own index.
const indexes = new WeakMap<readonly Contact[], ReadonlyMap<string, Contact>>();

function contactsByEmail(contacts: readonly Contact[]): ReadonlyMap<string, Contact> {
    const cached = indexes.get(contacts);
    if (cached) return cached;
    const index = new Map<string, Contact>();
    for (const contact of contacts) {
        if (contact.eigenId) continue;
        for (const address of contact.email) {
            const key = address.toLowerCase();
            if (!index.has(key)) index.set(key, contact);
        }
    }
    indexes.set(contacts, index);
    return index;
}
