// The storage side of the CardDAV protocol for one address book. It lists, reads, writes and
// deletes cards by their uri, and reports what changed since a sync token such as a ctag. A write
// checks the client's preconditions, skips bytes already stored, and keeps the card's search index
// and photo in step. The CardDAV server and the contact import call it.

import { contactFullName } from '@workspace/lib/types/contact';
import { cleanAddress } from '@workspace/lib/validation';
import { eq, gt, inArray } from 'drizzle-orm';
import type { DeleteResourceResult, PutResourceResult, ResourceBody, ResourcePreconditions } from '../core';
import { ApiError, failsPreconditions, normalizeResourceUri } from '../core';
import { writeUserProfile } from '../user/profile';
import { mergeVCard, parseVCard, transcodeTo30 } from '../vcard';
import type { ParsedCard } from '../vcard/types';
import { deriveCardPhotoCache, downloadAvatar } from './avatars';
import { avatarNameOf, CARD_MAX_BYTES, cardBytes, PURGED_CARD, prepareCard, sanitizeCardUri } from './card-store';
import type { Contacts } from './contacts';
import * as schema from './schema';

// The size lets a REPORT weigh a row against its byte budget before reading the bytes at all; the id is what
// an announcement names.
export type CardRow = { id: string; uri: string; etag: string; size: number };

const CARD_ROW = {
    id: schema.contacts.id,
    uri: schema.contacts.uri,
    etag: schema.contacts.etag,
    size: cardBytes,
};

// A whole-file import never claims the self-link: nobody inspects an imported card one by one.
export type PutCardOptions = ResourcePreconditions & { import?: boolean };

// ctag advances on each change, syncGen rotates on a recreated book so stale sync tokens are refused.
export type CardBook = { ctag: number; syncGen: number };

export type DeleteCardResult = DeleteResourceResult | { ok: false; error: 'self-delete' };

// A uri is unique as written; only the Unicode form is folded, so an NFD href still finds its row.
const atUri = (uri: string) => eq(schema.contacts.uri, normalizeResourceUri(uri));

export async function getBook(contacts: Contacts): Promise<CardBook> {
    return contacts.db
        .select({ ctag: schema.book.ctag, syncGen: schema.book.syncGen })
        .from(schema.book)
        .where(eq(schema.book.id, 1))
        .all()[0];
}

// DAV serves the whole book, so group cards are included even though the app's list hides them.
export async function listCards(contacts: Contacts): Promise<CardRow[]> {
    return contacts.db.select(CARD_ROW).from(schema.contacts).all();
}

// The sync-collection delta: every change stamps cardCtag, so a row stamped after the token changed since.
export async function getChangedCardsSince(contacts: Contacts, sinceCtag: number): Promise<CardRow[]> {
    return contacts.db.select(CARD_ROW).from(schema.contacts).where(gt(schema.contacts.cardCtag, sinceCtag)).all();
}

// The sync-collection 404 rows. The tombstone table keeps one row per uri, so no href repeats.
export async function getDeletedCardsSince(contacts: Contacts, sinceCtag: number): Promise<{ uri: string }[]> {
    return contacts.db
        .select({ uri: schema.contactTombstones.uri })
        .from(schema.contactTombstones)
        .where(gt(schema.contactTombstones.deletedAtCtag, sinceCtag))
        .all();
}

// Body and validator are one row by construction: the etag was hashed from these very bytes at the write.
export async function getCard(contacts: Contacts, uri: string): Promise<ResourceBody | null> {
    const row = contacts.db
        .select({ vcard: schema.contacts.vcard, etag: schema.contacts.etag })
        .from(schema.contacts)
        .where(atUri(uri))
        .get();
    return row ? { bytes: row.vcard, etag: row.etag } : null;
}

// getCard for many cards in one read, keyed by id. A card deleted since it was listed is missing.
export function getCards(contacts: Contacts, ids: readonly string[]): Map<string, ResourceBody> {
    const rows = contacts.db
        .select({ id: schema.contacts.id, vcard: schema.contacts.vcard, etag: schema.contacts.etag })
        .from(schema.contacts)
        .where(inArray(schema.contacts.id, ids))
        .all();
    return new Map(rows.map((row) => [row.id, { bytes: row.vcard, etag: row.etag }]));
}

// A single-row lookup that leaves the blob alone: a PROPFIND never returns the bytes.
export function getCardMeta(contacts: Contacts, uri: string): CardRow | null {
    return contacts.db.select(CARD_ROW).from(schema.contacts).where(atUri(uri)).get() ?? null;
}

// A new card is the owner's own when it asserts our X-EIGEN-ID, or carries the owner's email and no X-EIGEN-ID at all.
function claimsSelf(contacts: Contacts, parsed: ParsedCard): boolean {
    if (parsed.eigenId) return parsed.eigenId === contacts.home.user.id;
    return parsed.email.map(cleanAddress).includes(cleanAddress(contacts.home.user.email));
}

// An update keeps the row's link, and a restored X-EIGEN-ID keeps the stored bytes and the row agreeing.
function resolveSelfLinkOnPut(
    contacts: Contacts,
    parsed: ParsedCard,
    bytes: Uint8Array,
    existing: { id: string; eigenId: string } | undefined,
    imported: boolean,
): { eigenId: string; bytes: Uint8Array; merged: boolean } {
    const me = contacts.home.user.id;
    let eigenId: string;
    if (existing) {
        eigenId = existing.eigenId;
    } else {
        const claim = !imported && claimsSelf(contacts, parsed);
        const heldElsewhere = !!contacts.db
            .select({ id: schema.contacts.id })
            .from(schema.contacts)
            .where(eq(schema.contacts.eigenId, me))
            .get();
        eigenId = claim && !heldElsewhere ? me : '';
    }
    if (eigenId === me && parsed.eigenId !== me) {
        return { eigenId, bytes: new TextEncoder().encode(mergeVCard(parsed, { eigenId: me })), merged: true };
    }
    return { eigenId, bytes, merged: false };
}

// Preconditions, UID rules, quota and the self-link are decided inside the lock, against the state the write
// overwrites.
export async function putCard(
    contacts: Contacts,
    uri: string,
    body: string,
    options: PutCardOptions,
): Promise<PutResourceResult> {
    if (sanitizeCardUri(uri) !== uri) return { ok: false, error: 'invalid' };

    // Bounded before any parse, so a hostile multi-MiB payload never reaches the AST unfolder.
    if (Buffer.byteLength(body) > CARD_MAX_BYTES) return { ok: false, error: 'too-large' };

    // The book is stored as 3.0, and anything that isn't one well-formed vCard is a client error, not a 500.
    let parsed: ParsedCard;
    let stored: string;
    try {
        stored = transcodeTo30(body);
        parsed = parseVCard(stored);
    } catch {
        return { ok: false, error: 'invalid' };
    }
    const uid = parsed.uid;
    if (!uid) return { ok: false, error: 'invalid', message: 'UID is required' };

    return contacts.writeLock.run(async (): Promise<PutResourceResult> => {
        const existing = contacts.db
            .select({
                id: schema.contacts.id,
                uid: schema.contacts.uid,
                eigenId: schema.contacts.eigenId,
                etag: schema.contacts.etag,
                data: schema.contacts.data,
                size: cardBytes,
            })
            .from(schema.contacts)
            .where(atUri(uri))
            .get();
        if (failsPreconditions(options, existing?.etag)) return { ok: false, error: 'precondition' };

        // A UID another resource owns is a conflict the client can act on, not a raw 500 on the UNIQUE index.
        const holder = contacts.db
            .select({ id: schema.contacts.id, uri: schema.contacts.uri })
            .from(schema.contacts)
            .where(eq(schema.contacts.uid, uid))
            .get();
        if (holder && holder.id !== existing?.id) return { ok: false, error: 'uid-conflict', conflictUri: holder.uri };
        if (existing && uid !== existing.uid) return { ok: false, error: 'uid-conflict' };

        // Before the quota check, so the meter and the stored etag both hash the exact bytes stored.
        const { eigenId, bytes, merged } = resolveSelfLinkOnPut(
            contacts,
            parsed,
            new TextEncoder().encode(stored),
            existing,
            !!options.import,
        );
        const id = existing?.id ?? crypto.randomUUID();
        const projection = prepareCard(bytes, parsed, '', uid);
        // A body the server rewrote is not the client's revision, so no validator goes back and the client re-reads
        // (RFC 4918 § 9.7.2).
        const etag = stored === body && !merged ? projection.etag : null;

        // Judged on the bytes by their hash: rewriting an unchanged card bumps the ctag and resyncs every client for
        // nothing.
        if (existing && projection.etag === existing.etag) {
            return { ok: true, id, etag, created: false, unchanged: true };
        }

        let avatarUrl: string;
        try {
            // sanitizeCardUri already accepted this spelling, so the stored uri is the NFC one.
            avatarUrl = await contacts.writeCard({
                row: { id, uri, eigenId, ...projection },
                categories: parsed.categories,
                creditBytes: existing?.size ?? 0,
                // Regenerated only when the hash-named file is missing, so an unchanged-photo re-PUT keeps its cache.
                cache: () => deriveCardPhotoCache(contacts, id, parsed.photo),
            });
        } catch (e) {
            if (e instanceof ApiError && e.status === 413) return { ok: false, error: 'too-large' };
            if (e instanceof ApiError && e.status === 507) return { ok: false, error: 'quota' };
            throw e;
        }

        // A self-card PUT renames the user org-wide; a DAV PUT stages no avatar, so the profile photo is the derived
        // webp cache.
        if (eigenId === contacts.home.user.id) {
            try {
                let photo: Buffer | null | undefined;
                if (avatarUrl !== existing?.data?.avatar) {
                    const webp = avatarUrl ? await downloadAvatar(contacts, avatarNameOf(avatarUrl)) : null;
                    photo = webp && Buffer.from(webp);
                }
                await writeUserProfile(contacts.home.user.id, contactFullName(parsed), photo);
            } catch (e) {
                console.error(`contacts: failed to propagate the profile of ${contacts.home.user.id}:`, e);
            }
        }

        return { ok: true, id, etag, created: !existing, unchanged: false };
    });
}

// An unknown uri is a 404, deliberately unlike REST's idempotent no-op.
export async function deleteCard(
    contacts: Contacts,
    uri: string,
    pre: Pick<ResourcePreconditions, 'ifMatch'>,
): Promise<DeleteCardResult> {
    return contacts.writeLock.run(async (): Promise<DeleteCardResult> => {
        const row = contacts.db.select(PURGED_CARD).from(schema.contacts).where(atUri(uri)).get();
        if (!row) return { ok: false, error: 'not-found' };
        // Self before etag: your own card can't be removed whatever the token.
        if (row.eigenId === contacts.home.user.id) {
            // Thunderbird drops the card from its view and ignores the 403: the next delta lists it again.
            contacts.db.transaction((tx) => {
                const ctag = contacts.bumpCtag(tx);
                tx.update(schema.contacts).set({ cardCtag: ctag }).where(eq(schema.contacts.id, row.id)).run();
            });
            return { ok: false, error: 'self-delete' };
        }
        if (failsPreconditions({ ...pre, ifNoneMatch: null }, row.etag)) return { ok: false, error: 'precondition' };
        await contacts.purgeCards([row]);
        return { ok: true, id: row.id };
    });
}
