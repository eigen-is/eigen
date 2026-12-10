// The CardDAV REPORT on the address book: an addressbook-multiget of named cards, an addressbook-query that
// matches every card against a filter, and a sync-collection of what changed since a token. The CardDAV router
// calls it for one owner's book, and the shared DAV code builds the rows and keeps the byte budget.

import { VCARD_CONTENT_TYPE } from '@workspace/lib/constants/contact';
import { CARD_BYTES_PER_CHUNK, CARDS_PER_CHUNK } from '../contacts/card-store';
import type { Contacts } from '../contacts/contacts';
import type { CardRow } from '../contacts/dav-store';
import type { ResourceBody } from '../core';
import { inChunks, normalizeResourceUri } from '../core';
import { MULTIGET_HREF_LIMIT, resolveMultigetHrefs } from '../dav/href';
import { UnsupportedFilterError } from '../dav/report-request';
import type { DataBudget } from '../dav/report-row';
import { multigetRows, REPORT_DATA_BUDGET_BYTES, resourceDataRow } from '../dav/report-row';
import { handleSyncCollection } from '../dav/sync-collection';
import { davError, multistatusResponse, notFoundRow, removedRow } from '../dav/xml';
import { parseVCardLines } from '../vcard';
import type { VCardLine } from '../vcard/types';
import { projectAddressData } from './address-data';
import { bookHref, cardHref } from './discovery';
import { matchCard, UnsupportedCollationError } from './query-filter';
import { addressDataProp } from './xml-builder';
import type { CardReportRequest } from './xml-parser';
import { parseCardReport } from './xml-parser';

// Caps a query result set so a book of any size cannot assemble an unbounded response.
const QUERY_RESULT_CAP = 1000;

export async function handleCardReport(contacts: Contacts, ownerId: string, body: Uint8Array): Promise<Response> {
    let report: CardReportRequest;
    try {
        report = parseCardReport(body);
    } catch (e) {
        // RFC 6352 § 8.6 requires match-only responses, so an unevaluable filter is refused, never answered with a
        // superset.
        if (e instanceof UnsupportedCollationError) return davError(403, '<CARD:supported-collation/>');
        if (e instanceof UnsupportedFilterError) return davError(403, '<CARD:supported-filter/>');
        throw e;
    }

    const budget = { left: REPORT_DATA_BUDGET_BYTES };
    switch (report.type) {
        case 'addressbook-multiget':
            return handleMultiget(contacts, ownerId, report, budget);
        case 'sync-collection':
            return handleSyncCollection(report.syncToken, {
                state: await contacts.getBook(),
                list: () => contacts.listCards(),
                changedSince: (ctag) => contacts.getChangedCardsSince(ctag),
                deletedSince: (ctag) => contacts.getDeletedCardsSince(ctag),
                href: (uri) => cardHref(ownerId, uri),
                row: (card) => cardRow(contacts, ownerId, card, report.wantsData, null, budget, removedRow),
            });
        case 'addressbook-query':
            return handleQuery(contacts, ownerId, report, budget);
    }
}

// A stored card that will not parse cannot be projected, so it is served whole rather than failing the REPORT.
function resolveAddressData(text: string, partialProps: string[] | null): string {
    if (!partialProps) return text;
    try {
        return projectAddressData(text, partialProps);
    } catch {
        return text;
    }
}

async function handleMultiget(
    contacts: Contacts,
    ownerId: string,
    report: Extract<CardReportRequest, { type: 'addressbook-multiget' }>,
    budget: DataBudget,
): Promise<Response> {
    if (report.hrefs.length > MULTIGET_HREF_LIMIT) return new Response('Too many hrefs', { status: 400 });

    // Only the Unicode form is folded, so an NFD href and its NFC twin yield one row.
    return multistatusResponse(
        await multigetRows(
            resolveMultigetHrefs(report.hrefs, bookHref(ownerId), normalizeResourceUri),
            (uri) => contacts.getCardMeta(uri),
            (uri) => cardHref(ownerId, uri),
            (card) => cardRow(contacts, ownerId, card, report.wantsData, report.partialProps, budget),
        ),
    );
}

// Matching runs in memory over the whole book (RFC 6352 § 8.6 is match-only), a chunk of cards per read with a
// turn of the event loop between chunks.
async function handleQuery(
    contacts: Contacts,
    ownerId: string,
    report: Extract<CardReportRequest, { type: 'addressbook-query' }>,
    budget: DataBudget,
): Promise<Response> {
    // RFC 6352 § 8.6 requires a CARDDAV:filter in the report; a body without one is malformed.
    if (!report.filter) return new Response('Bad Request: addressbook-query requires a filter', { status: 400 });

    // Matching stops at the cap, so the assembly is bounded too, not just the response.
    const cap = Math.min(report.limit ?? QUERY_RESULT_CAP, QUERY_RESULT_CAP);
    const matched: { row: CardRow; served: ResourceBody }[] = [];
    const cards = await contacts.listCards();
    const chunks = inChunks(cards, CARDS_PER_CHUNK, { max: CARD_BYTES_PER_CHUNK, of: (card) => card.size });
    for await (const chunk of chunks) {
        if (matched.length >= cap) break;
        const stored = await contacts.getCards(chunk.map((card) => card.id));
        for (const card of chunk) {
            if (matched.length >= cap) break;
            // Missing when it was deleted between the listing and this read.
            const got = stored.get(card.id);
            if (!got) continue;
            let lines: VCardLine[];
            try {
                lines = parseVCardLines(new TextDecoder().decode(got.bytes));
            } catch {
                continue; // a stored card that won't parse can't match a filter
            }
            if (matchCard(lines, report.filter)) matched.push({ row: card, served: got });
        }
    }
    if (matched.length === QUERY_RESULT_CAP) {
        console.warn(`carddav: addressbook-query hit the ${QUERY_RESULT_CAP}-result cap, truncating`);
    }

    const responses: string[] = [];
    for (const { row, served } of matched) {
        // The bytes matching read are the bytes this row serves, so the budget spends them without a re-read.
        responses.push(
            await cardRow(
                contacts,
                ownerId,
                row,
                report.wantsData,
                report.partialProps,
                budget,
                notFoundRow,
                async () => served,
            ),
        );
    }
    return multistatusResponse(responses);
}

// A row normally reads its own blob; the query passes the bytes it already matched, so its cards are read once.
async function cardRow(
    contacts: Contacts,
    ownerId: string,
    card: CardRow,
    wantsData: boolean,
    partialProps: string[] | null,
    budget: DataBudget,
    vanished: (href: string) => string = notFoundRow,
    read: () => Promise<ResourceBody | null> = () => contacts.getCard(card.uri),
): Promise<string> {
    return resourceDataRow({
        href: cardHref(ownerId, card.uri),
        row: card,
        contentType: VCARD_CONTENT_TYPE,
        wantsData,
        dataElement: '<CARD:address-data/>',
        dataProp: (text) => addressDataProp(resolveAddressData(text, partialProps)),
        read,
        vanished,
        budget,
    });
}
