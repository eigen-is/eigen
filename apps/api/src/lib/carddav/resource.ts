// The CardDAV reads and writes of one contact card, a GET, PUT or DELETE the CardDAV router hands on. Each is a thin
// adapter: the contacts store owns the preconditions, the UID rules, the size ceiling and the quota. A PUT parses the
// card before the write lock and decides inside it.

import { VCARD_CONTENT_TYPE } from '@workspace/lib/constants/contact';
import type { Contacts } from '../contacts/contacts';
import { davDeleteResponse, davPutResponse, davResourceResponse } from '../dav/write-result';
import { bookHref } from './discovery';

// GET /dav/addressbooks/:ownerId/contacts/:uri — the stored bytes ARE the resource.
export async function handleGetCard(contacts: Contacts, uri: string): Promise<Response> {
    const card = await contacts.getCard(uri);
    if (!card) return new Response('Not Found', { status: 404 });
    return davResourceResponse(card.bytes, card.etag, VCARD_CONTENT_TYPE);
}

// PUT /dav/addressbooks/:ownerId/contacts/:uri
export async function handlePutCard(
    contacts: Contacts,
    ownerId: string,
    uri: string,
    body: string,
    ifMatch: string | null,
    ifNoneMatch: string | null,
): Promise<Response> {
    const result = await contacts.putCard(uri, body, { ifMatch, ifNoneMatch });
    return davPutResponse(result, 'CARD', bookHref(ownerId), uri);
}

// DELETE /dav/addressbooks/:ownerId/contacts/:uri — your own card is a 403, where a bulk delete lists it as failed.
export async function handleDeleteCard(contacts: Contacts, uri: string, ifMatch: string | null): Promise<Response> {
    const result = await contacts.deleteCard(uri, { ifMatch });
    if (!result.ok && result.error === 'self-delete') return new Response('Forbidden', { status: 403 });
    return davDeleteResponse(result);
}
