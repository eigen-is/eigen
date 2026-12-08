// The contact limits and values the app and the API share, such as the largest vCard file the server reads and the
// longest label name, so the app refuses what the server would refuse.

import type { Contact } from '../types/contact';
import { VCARD_MIMES } from '../types/file-kinds';

// The blank card the new contact form starts from. The server assigns the id and the etag, so a create sends neither
// and both stay empty here.
export const emptyContact: Contact = {
    id: '',
    etag: '',
    firstName: '',
    lastName: '',
    email: [''],
    phone: [''],
    address: [{}],
    labels: [],
};

// The largest vCard file the server reads, such as for an import or a preview: a larger one is refused unread.
export const VCARD_MAX_BYTES = 20 * 1024 * 1024;

// The media type every vCard the server sends goes out under, over CardDAV and in an export alike.
export const VCARD_CONTENT_TYPE = `${VCARD_MIMES[0]}; charset=utf-8`;

// A label name a user types. A rename writes it into every member card past the per-card size check, so it stays short;
// a label minted from a card's CATEGORIES keeps whatever length the card spells.
export const LABEL_NAME_MAX_LENGTH = 100;
