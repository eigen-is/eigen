// Labels group contacts, like "Family" or "Work". A label is a row with a name and a color, but the card itself
// holds the truth: each member card lists its labels in CATEGORIES. So a rename or a delete rewrites every member
// card in one transaction, and labeling a selection rewrites the chosen cards a chunk at a time. The Contacts
// facade calls these functions for routes such as the label routes.

import { LABEL_NAME_MAX_LENGTH } from '@workspace/lib/constants/contact';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Label } from '@workspace/lib/types/label';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq, inArray, sql } from 'drizzle-orm';
import { ApiError, computeResourceEtag, inChunks } from '../core';
import { mergeVCard, parseVCard } from '../vcard';
import type { ParsedCard } from '../vcard/types';
import type { CardRowInput, Tx } from './card-store';
import { CARDS_PER_CHUNK, indexCard, normalizeLabelName } from './card-store';
import type { Contacts } from './contacts';
import * as schema from './schema';

const LABEL_NAME_TOO_LONG = `A label name takes at most ${LABEL_NAME_MAX_LENGTH} characters`;
const UNREADABLE = "This contact couldn't be read";
const CHANGE_FAILED = "This contact couldn't be changed";

// bun:sqlite names the column in the violation ("UNIQUE constraint failed: labels.nameKey"), so an id collision still surfaces as a real error.
function rethrowDuplicateLabelName(e: unknown): never {
    if (e instanceof Error && e.message.includes('labels.nameKey')) {
        throw new ApiError(409, 'A label with this name already exists');
    }
    throw e;
}

export function labelNamesFor(contacts: Contacts, labelIds: string[]): string[] {
    if (labelIds.length === 0) return [];
    const byId = new Map(
        contacts.db
            .select({ id: schema.labels.id, name: schema.labels.name })
            .from(schema.labels)
            .all()
            .map((l) => [l.id, l.name] as const),
    );
    return labelIds.map((id) => byId.get(id)).filter((name): name is string => name !== undefined);
}

// Projected to the DTO: nameKey and the timestamps are index bookkeeping, not part of the wire contract.
export function getLabels(contacts: Contacts): Label[] {
    return contacts.db
        .select({ id: schema.labels.id, name: schema.labels.name, color: schema.labels.color })
        .from(schema.labels)
        .all();
}

// The contacts linked to any of these labels, deduped — the fan-out set for a rename or a delete.
function labelMemberIds(contacts: Contacts, labelIds: string[]): string[] {
    const rows = contacts.db
        .select({ contactId: schema.contactsToLabels.contactId })
        .from(schema.contactsToLabels)
        .where(inArray(schema.contactsToLabels.labelId, labelIds))
        .all();
    return [...new Set(rows.map((r) => r.contactId))];
}

// What the caller settles once the transaction it lent has committed: the byte delta and the events. The cards
// that could not be read stayed as they were.
type FanOut = { bytes: number; contactIds: string[]; createdLabelIds: string[]; unreadableIds: string[] };
const NO_FAN_OUT: FanOut = { bytes: 0, contactIds: [], createdLabelIds: [], unreadableIds: [] };

// Rewrites every member card's CATEGORIES inside the caller's transaction, so the label row and its members
// move together. One ctag for the whole fan-out: a rename is one change to the book.
function rewriteCardCategories(
    contacts: Contacts,
    tx: Tx,
    contactIds: readonly string[],
    transform: (names: string[]) => string[],
): FanOut {
    const rewrites: { row: CardRowInput; was: number; categories: string[] }[] = [];
    const unreadableIds: string[] = [];
    for (const contactId of contactIds) {
        const row = tx
            .select({
                id: schema.contacts.id,
                uri: schema.contacts.uri,
                uid: schema.contacts.uid,
                vcard: schema.contacts.vcard,
                firstName: schema.contacts.firstName,
                lastName: schema.contacts.lastName,
                eigenId: schema.contacts.eigenId,
                isGroup: schema.contacts.isGroup,
                data: schema.contacts.data,
            })
            .from(schema.contacts)
            .where(eq(schema.contacts.id, contactId))
            .get();
        if (!row) continue;

        // One corrupt card is skipped and logged rather than failing every later label write.
        let card: ParsedCard;
        try {
            card = parseVCard(new TextDecoder().decode(row.vcard));
        } catch (e) {
            console.warn(`contacts: skipping unreadable card ${row.uri} in the label fan-out: ${e}`);
            unreadableIds.push(row.id);
            continue;
        }
        const categories = transform(card.categories);
        // Unchanged bytes keep their etag, so clients are given nothing to refetch.
        const unchanged =
            categories.length === card.categories.length && categories.every((n, i) => n === card.categories[i]);
        if (unchanged) continue;

        const bytes = new TextEncoder().encode(mergeVCard(card, { categories }));
        rewrites.push({
            // The stored projection, not the fresh parse: only CATEGORIES changed here.
            row: { ...row, vcard: Buffer.from(bytes), etag: computeResourceEtag(bytes) },
            was: row.vcard.byteLength,
            categories,
        });
    }
    if (rewrites.length === 0) return { ...NO_FAN_OUT, unreadableIds };

    const createdLabelIds: string[] = [];
    const ctag = contacts.bumpCtag(tx);
    let bytes = 0;
    for (const { row, was, categories } of rewrites) {
        bytes += row.vcard.byteLength - was;
        createdLabelIds.push(...indexCard(tx, row, categories, ctag));
    }
    return { bytes, contactIds: rewrites.map((r) => r.row.id), createdLabelIds, unreadableIds };
}

// Everything a fan-out owes the world once its transaction has committed.
function settleFanOut(contacts: Contacts, fanout: FanOut): void {
    // Unmetered by decision: each member card grows by one typed label name at most. See docs/QUOTA.md.
    contacts.cardsBytes += fanout.bytes;
    for (const id of fanout.createdLabelIds) contacts.emitLabel(SSEventType.LABEL_CREATED, id);
    for (const id of fanout.contactIds) contacts.announce(SSEventType.CONTACT_UPDATED, id);
}

export async function addLabel(contacts: Contacts, label: Omit<Label, 'id'>): Promise<string> {
    // indexCard skips an empty key, so such a label would drop every membership while the save reported success.
    const nameKey = normalizeLabelName(label.name);
    if (!nameKey) throw new ApiError(400, 'Label name is required');
    const name = label.name.trim();
    if (name.length > LABEL_NAME_MAX_LENGTH) throw new ApiError(422, LABEL_NAME_TOO_LONG);

    return contacts.writeLock.run(async () => {
        const labelId = crypto.randomUUID();

        try {
            await contacts.db.insert(schema.labels).values({
                id: labelId,
                name,
                nameKey,
                color: label.color,
                createdAt: sql`unixepoch()`,
                updatedAt: sql`unixepoch()`,
            });
        } catch (e) {
            rethrowDuplicateLabelName(e);
        }

        contacts.emitLabel(SSEventType.LABEL_CREATED, labelId);

        return labelId;
    });
}

export async function updateLabel(contacts: Contacts, id: string, label: Omit<Label, 'id'>): Promise<Label> {
    // An empty name would rewrite every member card's CATEGORIES to a value the junction cannot resolve.
    const nameKey = normalizeLabelName(label.name);
    if (!nameKey) throw new ApiError(400, 'Label name is required');

    return contacts.writeLock.run(async () => {
        const before = contacts.db
            .select({ name: schema.labels.name, nameKey: schema.labels.nameKey })
            .from(schema.labels)
            .where(eq(schema.labels.id, id))
            .get();
        if (!before) throw new ApiError(404, 'Label not found');
        // Only a display-name change touches cards — the color never appears in a vCard.
        const newName = label.name.trim();
        const renamed = before.name !== newName;
        // Only a typed name is capped: keeping a long name a card's CATEGORIES minted must still save.
        if (renamed && newName.length > LABEL_NAME_MAX_LENGTH) throw new ApiError(422, LABEL_NAME_TOO_LONG);
        const members = renamed ? labelMemberIds(contacts, [id]) : [];

        let fanout = NO_FAN_OUT;
        try {
            fanout = contacts.db.transaction((tx) => {
                tx.update(schema.labels)
                    .set({ name: newName, nameKey, color: label.color, updatedAt: sql`unixepoch()` })
                    .where(eq(schema.labels.id, id))
                    .run();

                // The label row and every member card move together, so no card is ever left on the old name.
                // Matched case-insensitively: CATEGORIES may carry a different case than the label's stored name.
                if (!renamed) return NO_FAN_OUT;
                return rewriteCardCategories(contacts, tx, members, (names) =>
                    names.map((n) => (normalizeLabelName(n) === before.nameKey ? newName : n)),
                );
            });
        } catch (e) {
            rethrowDuplicateLabelName(e);
        }
        settleFanOut(contacts, fanout);
        contacts.emitLabel(SSEventType.LABEL_UPDATED, id);
        // The row committed this exact name and color, so the DTO is assembled rather than read back.
        return { id, name: newName, color: label.color };
    });
}

export async function deleteLabel(contacts: Contacts, id: string): Promise<void> {
    return contacts.writeLock.run(async () => {
        const label = contacts.db
            .select({ nameKey: schema.labels.nameKey })
            .from(schema.labels)
            .where(eq(schema.labels.id, id))
            .get();
        if (!label) return;
        const members = labelMemberIds(contacts, [id]);

        const fanout = contacts.db.transaction((tx) => {
            const rewritten = rewriteCardCategories(contacts, tx, members, (names) =>
                names.filter((n) => normalizeLabelName(n) !== label.nameKey),
            );
            // The junction rows cascade with the label row (FK ON DELETE CASCADE).
            tx.delete(schema.labels).where(eq(schema.labels.id, id)).run();
            return rewritten;
        });
        settleFanOut(contacts, fanout);
        contacts.emitLabel(SSEventType.LABEL_DELETED, id);
    });
}

// Adds the label to the cards that lack it, or strips it from those that carry it, matched by normalized name. A card
// already so keeps its bytes and etag. A chunk that can't commit fails its cards, and the chunks before it stay changed.
export async function setContactLabel(
    contacts: Contacts,
    contactIds: readonly string[],
    labelId: string,
    labeled: boolean,
): Promise<BulkResult> {
    return contacts.writeLock.run(async () => {
        const label = contacts.db
            .select({ name: schema.labels.name, nameKey: schema.labels.nameKey })
            .from(schema.labels)
            .where(eq(schema.labels.id, labelId))
            .get();
        if (!label) throw new ApiError(404, 'Label not found');
        const isLabel = (name: string) => normalizeLabelName(name) === label.nameKey;
        const transform = labeled
            ? (names: string[]) => (names.some(isLabel) ? names : [...names, label.name])
            : (names: string[]) => names.filter((name) => !isLabel(name));

        const failed: BulkResult['failed'] = [];
        for await (const chunk of inChunks([...new Set(contactIds)], CARDS_PER_CHUNK)) {
            let fanout: FanOut;
            try {
                fanout = contacts.db.transaction((tx) => rewriteCardCategories(contacts, tx, chunk, transform));
            } catch (e) {
                console.error('contacts: labeling a chunk of cards failed', e);
                failed.push(...chunk.map((id) => ({ id, message: CHANGE_FAILED })));
                continue;
            }
            settleFanOut(contacts, fanout);
            failed.push(...fanout.unreadableIds.map((id) => ({ id, message: UNREADABLE })));
        }
        return { failed };
    });
}
