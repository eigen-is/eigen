// A contact card as the web apps, the API and the CardDAV import all see it, and the input shapes a client writes.
// It also spells a contact's name, picks the address to reach a contact at and finds the contact an address belongs
// to, the way every view of a person reads them, such as a guest list, a contact card or a self card pushed to the
// user's profile.

import { addressDomain, cleanAddress } from '../validation';
import type { Reference } from './owner';
import { emailReference } from './owner';
import { drawnAvatar } from './public';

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

// A team member carries its team, so the command palette can open the member's page there, and its reference, so a
// picker that shares hands on the person and not the address.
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
    return addresses.find((email) => addressDomain(email) === mailDomain) ?? addresses[0] ?? '';
}

// The card's photo, or the picture drawn for whoever it is of: the user's own in the color of their id, as everyone sees
// them, and anyone else's in the color of their address, as their mail shows it.
export function contactPicture(contact: Contact, mailDomain: string | undefined): string {
    if (contact.avatar) return contact.avatar;
    const drawnFrom =
        contact.eigenId || emailReference(contactAddress(contact, mailDomain)) || contactFullName(contact);
    return drawnFrom ? drawnAvatar(drawnFrom) : '';
}

// A list of a whole book asks once per row, so each list is indexed once. A list is never changed in place: a change
// makes a new one, which gets its own index.
const indexes = new WeakMap<readonly Contact[], ReadonlyMap<string, Contact>>();

// A card keeps an address as written, so both sides are cleaned first. The user's own card, the one with a self-link, is
// theirs alone: another address on it never names someone else as the user.
export function findContactByEmail(contacts: readonly Contact[], email: string): Contact | undefined {
    let index = indexes.get(contacts);
    if (!index) {
        const byEmail = new Map<string, Contact>();
        for (const contact of contacts) {
            if (contact.eigenId) continue;
            for (const address of contact.email) {
                const key = cleanAddress(address);
                if (!byEmail.has(key)) byEmail.set(key, contact);
            }
        }
        indexes.set(contacts, byEmail);
        index = byEmail;
    }
    return index.get(cleanAddress(email));
}
