// Labels group contacts, like "Family" or "Work". A label is a row with a name and a color, but the card itself
// holds the truth: each member card lists its labels in CATEGORIES. So a rename or a delete rewrites every member
// card in one transaction, and labeling a selection rewrites the chosen cards a chunk at a time. The Contacts
// facade calls these functions for routes such as the label routes.

import { LABEL_NAME_MAX_LENGTH } from '@workspace/lib/constants/contact';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Label } from '@workspace/lib/types/label';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq, sql } from 'drizzle-orm';
import { ApiError, computeResourceEtag, inChunks } from '../core';
import { mergeVCard, parseVCard } from '../vcard';
import type { ParsedCard } from '../vcard/types';
import type { CardRowInput, Tx } from './card-store';
import { CARD_MAX_BYTES, CARDS_PER_CHUNK, indexCard, normalizeLabelName } from './card-store';
import type { Contacts } from './contacts';
import * as schema from './schema';

const LABEL_NAME_TOO_LONG = `A label name takes at most ${LABEL_NAME_MAX_LENGTH} characters`;
const UNREADABLE = "This contact couldn't be read";
const CHANGE_FAILED = "This contact couldn't be changed";
const TOO_LARGE = 'This contact would grow too large';
const NO_ROOM = 'Not enough storage left for this change';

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

// The cards a rename or a delete rewrites.
function labelMemberIds(contacts: Contacts, labelId: string): string[] {
    return contacts.db
        .select({ contactId: schema.contactsToLabels.contactId })
        .from(schema.contactsToLabels)
        .where(eq(schema.contactsToLabels.labelId, labelId))
        .all()
        .map((r) => r.contactId);
}

// A member card with its CATEGORIES rewritten, and the size of the bytes it replaces.
type Rewrite = { row: CardRowInput; was: number; categories: string[] };

// What the caller settles once the transaction it lent has committed: the byte delta and the events.
type FanOut = { bytes: number; changed: boolean; createdLabelIds: string[] };
const NO_FAN_OUT: FanOut = { bytes: 0, changed: false, createdLabelIds: [] };

// Reads each card and rewrites its CATEGORIES in memory. The caller holds the write lock, so the bytes are still the
// stored ones when its transaction commits them. A card that won't parse stays as it is.
function planRewrites(
    contacts: Contacts,
    contactIds: readonly string[],
    transform: (names: string[]) => string[],
): { rewrites: Rewrite[]; unreadableIds: string[] } {
    const rewrites: Rewrite[] = [];
    const unreadableIds: string[] = [];
    for (const contactId of contactIds) {
        const row = contacts.db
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
    return { rewrites, unreadableIds };
}

// Commits the rewrites inside the caller's transaction, so a label row and its members move together. One ctag for
// the whole fan-out: a rename is one change to the book.
function commitRewrites(contacts: Contacts, tx: Tx, rewrites: readonly Rewrite[]): FanOut {
    if (rewrites.length === 0) return NO_FAN_OUT;
    const createdLabelIds: string[] = [];
    const ctag = contacts.bumpCtag(tx);
    let bytes = 0;
    for (const { row, was, categories } of rewrites) {
        bytes += row.vcard.byteLength - was;
        createdLabelIds.push(...indexCard(tx, row, categories, ctag));
    }
    return { bytes, changed: true, createdLabelIds };
}

// Everything a fan-out owes the world once its transaction has committed, but the one contacts:changed its caller
// sends, since a bulk label change commits many fan-outs.
function settleFanOut(contacts: Contacts, fanout: FanOut): void {
    contacts.cardsBytes += fanout.bytes;
    for (const id of fanout.createdLabelIds) contacts.emitLabel(SSEventType.LABEL_CREATED, id);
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
        // A rename is unmetered by decision, because a typed name is capped. Only a typed one: keeping a long name a
        // card's CATEGORIES minted must still save.
        if (renamed && newName.length > LABEL_NAME_MAX_LENGTH) throw new ApiError(422, LABEL_NAME_TOO_LONG);
        // Matched case-insensitively: CATEGORIES may carry a different case than the label's stored name.
        const rewrites = renamed
            ? planRewrites(contacts, labelMemberIds(contacts, id), (names) =>
                  names.map((n) => (normalizeLabelName(n) === before.nameKey ? newName : n)),
              ).rewrites
            : [];

        let fanout = NO_FAN_OUT;
        try {
            fanout = contacts.db.transaction((tx) => {
                tx.update(schema.labels)
                    .set({ name: newName, nameKey, color: label.color, updatedAt: sql`unixepoch()` })
                    .where(eq(schema.labels.id, id))
                    .run();
                return commitRewrites(contacts, tx, rewrites);
            });
        } catch (e) {
            rethrowDuplicateLabelName(e);
        }
        settleFanOut(contacts, fanout);
        if (fanout.changed) contacts.announceChanged();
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
        const { rewrites } = planRewrites(contacts, labelMemberIds(contacts, id), (names) =>
            names.filter((n) => normalizeLabelName(n) !== label.nameKey),
        );

        const fanout = contacts.db.transaction((tx) => {
            const rewritten = commitRewrites(contacts, tx, rewrites);
            // The junction rows cascade with the label row (FK ON DELETE CASCADE).
            tx.delete(schema.labels).where(eq(schema.labels.id, id)).run();
            return rewritten;
        });
        settleFanOut(contacts, fanout);
        if (fanout.changed) contacts.announceChanged();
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
    const failed: BulkResult['failed'] = [];
    let changed = false;
    await contacts.writeLock.run(async () => {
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

        for await (const chunk of inChunks([...new Set(contactIds)], CARDS_PER_CHUNK)) {
            const { rewrites, unreadableIds } = planRewrites(contacts, chunk, transform);
            failed.push(...unreadableIds.map((id) => ({ id, message: UNREADABLE })));
            // A label minted from a card's CATEGORIES keeps any length, so an added one is metered as a card edit is.
            const fitting: Rewrite[] = [];
            let bytes = 0;
            let was = 0;
            for (const rewrite of rewrites) {
                if (rewrite.row.vcard.byteLength > CARD_MAX_BYTES) {
                    failed.push({ id: rewrite.row.id, message: TOO_LARGE });
                    continue;
                }
                fitting.push(rewrite);
                bytes += rewrite.row.vcard.byteLength;
                was += rewrite.was;
            }
            if (fitting.length === 0) continue;

            let fanout: FanOut;
            try {
                await contacts.enforceQuota(bytes, was);
                fanout = contacts.db.transaction((tx) => commitRewrites(contacts, tx, fitting));
            } catch (e) {
                const full = e instanceof ApiError && e.status === 507;
                if (!full) console.error('contacts: labeling a chunk of cards failed', e);
                failed.push(...fitting.map((r) => ({ id: r.row.id, message: full ? NO_ROOM : CHANGE_FAILED })));
                continue;
            }
            settleFanOut(contacts, fanout);
            changed = true;
        }
    });
    if (changed) contacts.announceChanged();
    return { failed };
}
