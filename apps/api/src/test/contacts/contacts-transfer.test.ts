import { describe, expect, test } from 'bun:test';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq } from 'drizzle-orm';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { CARD_BYTES_PER_CHUNK, CARDS_PER_CHUNK } from '../../lib/contacts/card-store';
import * as contactsSchema from '../../lib/contacts/schema';
import { eventLoopTurn } from '../../lib/core';
import { VCARD_IMPORT_MAX_CARDS } from '../../lib/core/transfer';
import { getHome } from '../../lib/home';
import { parseVCard, splitVCards } from '../../lib/vcard';
import { makeContacts, stageAvatar, validContact } from '../contacts-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { freshUser, getTestContext } from '../setup';
import { eventually, present } from '../wait-test-helpers';

// The fixtures are built as text, LF-terminated, the way every desktop client writes an export — the
// importer's own transcode/normalization is what the tests are pinning. The domain takes the file's
// bytes, as the mail and calendar imports do.
const fileBytes = (text: string) => new TextEncoder().encode(text);
const card30 = (fn: string, email: string, uid?: string, extra: string[] = []) =>
    `${[
        'BEGIN:VCARD',
        'VERSION:3.0',
        ...(uid ? [`UID:${uid}`] : []),
        `N:${fn.split(' ')[1] ?? ''};${fn.split(' ')[0]};;;`,
        `FN:${fn}`,
        `EMAIL;TYPE=INTERNET:${email}`,
        ...extra,
        'END:VCARD',
    ].join('\n')}\n`;

// A 1×1 PNG as a 4.0 data: URI PHOTO, plus the ISO-basic BDAY only 4.0 writes.
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const card40 = (fn: string, email: string, uid: string) =>
    `${[
        'BEGIN:VCARD',
        'VERSION:4.0',
        `UID:${uid}`,
        `N:${fn.split(' ')[1] ?? ''};${fn.split(' ')[0]};;;`,
        `FN:${fn}`,
        `EMAIL:${email}`,
        'BDAY:19061209',
        `PHOTO:data:image/png;base64,${PNG_1X1}`,
        'END:VCARD',
    ].join('\n')}\n`;

describe('Contacts export', () => {
    test('export of two ids returns two cards in id order, FN and PHOTO preserved', async () => {
        const { instance: contacts } = await makeContacts();
        const staged = await stageAvatar(contacts);
        const a = await contacts.addContact(validContact({ firstName: 'Ada', avatar: staged }));
        const b = await contacts.addContact(validContact({ firstName: 'Bob', email: ['bob@example.com'] }));

        const text = await contacts.exportCards([b, a]);
        const cards = splitVCards(text).map((c) => parseVCard(c));

        expect(cards.map((c) => c.firstName)).toEqual(['Bob', 'Ada']);
        expect(cards[1].photo?.kind).toBe('inline');
        expect(text.endsWith('\r\n')).toBe(true);
        expect(text.includes('\r\n\r\n')).toBe(false);
    });

    test('export without ids returns the whole book, in getContacts order', async () => {
        const { instance: contacts } = await makeContacts();
        await contacts.addContact(validContact({ firstName: 'Ada' }));
        await contacts.addContact(validContact({ firstName: 'Bob', email: ['bob@example.com'] }));

        const book = await contacts.getContacts();
        const cards = splitVCards(await contacts.exportCards()).map((c) => parseVCard(c));

        expect(cards.length).toBe(book.length);
        expect(cards.map((c) => c.firstName)).toEqual(book.map((c) => c.firstName));
    });

    test('an export skips an id already gone and writes an id named twice once', async () => {
        const { instance: contacts } = await makeContacts();
        const a = await contacts.addContact(validContact({ firstName: 'Ada' }));
        const b = await contacts.addContact(validContact({ firstName: 'Bob', email: ['bob@example.com'] }));

        const cards = splitVCards(await contacts.exportCards([a, crypto.randomUUID(), a, b])).map((c) => parseVCard(c));

        expect(cards.map((c) => c.firstName)).toEqual(['Ada', 'Bob']);
    });

    test('the self card exports without the server-owned X-EIGEN-ID', async () => {
        const { instance: contacts, user } = await makeContacts();
        const me = present(await contacts.getMe(), 'the own card');

        const text = await contacts.exportCards([me.id]);

        expect(text).toContain('BEGIN:VCARD');
        expect(text).not.toContain('X-EIGEN-ID');
        expect(text).not.toContain(user.id);
    });

    test('a card whose blob will not parse is skipped, and the rest of the book still exports', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const kept = await contacts.addContact(validContact({ firstName: 'Kept', email: ['kept@example.com'] }));
        const broken = await contacts.addContact(validContact({ firstName: 'Broken', email: ['broken@example.com'] }));
        db.update(contactsSchema.contacts)
            .set({ vcard: Buffer.from('this is not a vCard at all') })
            .where(eq(contactsSchema.contacts.id, broken))
            .run();

        const cards = splitVCards(await contacts.exportCards([kept, broken])).map((c) => parseVCard(c));

        expect(cards.map((c) => c.firstName)).toEqual(['Kept']);
    });
});

describe('Contacts import', () => {
    test('import three LF cards, one v4.0 with PHOTO, creates three rows', async () => {
        const { instance: contacts } = await makeContacts();
        const before = (await contacts.getContacts()).length;
        const text =
            card30('Grace Hopper', 'grace@example.com', crypto.randomUUID()) +
            card30('Alan Turing', 'alan@example.com', crypto.randomUUID()) +
            card40('Ada Lovelace', 'ada@example.com', crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 3, skipped: 0, failed: 0 });

        const book = await contacts.getContacts();
        expect(book.length).toBe(before + 3);
        const ada = book.find((c) => c.firstName === 'Ada' && c.lastName === 'Lovelace' && c.birthday);
        expect(ada?.birthday).toBe('1906-12-09');
        expect(ada?.avatar).toMatch(/\.webp$/);
    });

    test('re-import skips all three by UID', async () => {
        const { instance: contacts } = await makeContacts();
        const text =
            card30('Grace Hopper', 'grace@example.com', crypto.randomUUID()) +
            card30('Alan Turing', 'alan@example.com', crypto.randomUUID()) +
            card40('Ada Lovelace', 'ada@example.com', crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 3, skipped: 0, failed: 0 });
        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 0, skipped: 3, failed: 0 });
    });

    test('same first email under a fresh UID is skipped, case and padding folded', async () => {
        const { instance: contacts } = await makeContacts();
        await contacts.addContact(validContact({ firstName: 'Grace', email: ['grace@example.com'] }));

        const again = card30('Grace Hopper', '  GRACE@Example.COM  ', crypto.randomUUID());
        expect(await contacts.importCards(fileBytes(again))).toEqual({ imported: 0, skipped: 1, failed: 0 });
    });

    test('a card with the other spelling of an international domain is a duplicate, of the book and in one file', async () => {
        const { instance: contacts } = await makeContacts();
        await contacts.addContact(validContact({ firstName: 'Zoe', email: ['zoe@xn--mnchen-3ya.de'] }));
        const text =
            card30('Zoe Huber', 'zoe@münchen.de', crypto.randomUUID()) +
            card30('Max Huber', 'max@münchen.de', crypto.randomUUID()) +
            card30('Max Huber', 'max@XN--MNCHEN-3YA.de', crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 1, skipped: 2, failed: 0 });
        const emails = (await contacts.getContacts()).flatMap((contact) => contact.email);
        expect(emails).toEqual(expect.arrayContaining(['zoe@xn--mnchen-3ya.de', 'max@münchen.de']));
    });

    test('duplicate email inside one file imports once', async () => {
        const { instance: contacts } = await makeContacts();
        const text =
            card30('Grace Hopper', 'grace@example.com', crypto.randomUUID()) +
            card30('Grace Hopper', 'grace@example.com', crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 1, skipped: 1, failed: 0 });
    });

    // A group is no contact, and no duplicate either: the toast would call a skip "skipped 1 duplicate".
    test('a KIND:group card is left out, and counts as neither a duplicate nor a failure', async () => {
        const { instance: contacts } = await makeContacts();
        const text =
            card30('Colleagues', 'group@example.com', crypto.randomUUID(), ['X-ADDRESSBOOKSERVER-KIND:group']) +
            card30('Ada', 'ada@example.com', crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 1, skipped: 0, failed: 0 });
        const emails = (await contacts.getContacts()).flatMap((contact) => contact.email);
        expect(emails).toContain('ada@example.com');
        expect(emails).not.toContain('group@example.com');
    });

    test('a malformed card fails, the others import', async () => {
        const { instance: contacts } = await makeContacts();
        const text =
            card30('Grace Hopper', 'grace@example.com', crypto.randomUUID()) +
            'BEGIN:VCARD\nVERSION:3.0\nthis line carries no colon\nEND:VCARD\n' +
            card30('Alan Turing', 'alan@example.com', crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 2, skipped: 0, failed: 1 });
    });

    // 'too-large' is the other failure putCard returns rather than throws: the card parses, then loses at the
    // CARD_MAX_BYTES gate, and lands in the same `failed` bucket as a parse error.
    test('a card over the card ceiling fails, the other imports', async () => {
        const { instance: contacts } = await makeContacts();
        const text =
            card30('Grace Hopper', 'grace@example.com', crypto.randomUUID()) +
            card30('Fat Card', 'fat@example.com', crypto.randomUUID(), [`NOTE:${'n'.repeat(6 * 1024 * 1024)}`]);

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 1, skipped: 0, failed: 1 });
    });

    test('a card without UID imports with a minted UID', async () => {
        const { instance: contacts } = await makeContacts();
        const before = new Set((await contacts.getContacts()).map((c) => c.id));

        expect(await contacts.importCards(fileBytes(card30('Grace Hopper', 'grace@example.com')))).toEqual({
            imported: 1,
            skipped: 0,
            failed: 0,
        });

        const added = present(
            (await contacts.getContacts()).find((c) => !before.has(c.id)),
            'the imported card',
        );
        const card = parseVCard(await contacts.exportCards([added.id]));
        expect(card.uid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        expect(card.firstName).toBe('Grace');
    });

    // macOS Contacts exports no UID, and a card with no email has nothing else to match on, so its UID comes from its
    // content: the same card gets the same UID on every import, and the UID rule skips it.
    const phoneCard = (fn: string, tel: string, extra: string[] = []) =>
        `${['BEGIN:VCARD', 'VERSION:3.0', ...extra, `N:${fn.split(' ')[1] ?? ''};${fn.split(' ')[0]};;;`, `FN:${fn}`, `TEL;TYPE=CELL:${tel}`, 'END:VCARD'].join('\n')}\n`;

    test('a card with no UID and no email skips on re-import', async () => {
        const { instance: contacts } = await makeContacts();
        const text = phoneCard('Barbara Huysse', '+31 6 1234 5678') + phoneCard('Kees Jansen', '+31 6 8765 4321');

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 2, skipped: 0, failed: 0 });
        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 0, skipped: 2, failed: 0 });
    });

    test('a later export of the same card skips too, though its PRODID and REV changed', async () => {
        const { instance: contacts } = await makeContacts();
        const first = phoneCard('Barbara Huysse', '+31 6 1234 5678', [
            'PRODID:-//Apple Inc.//macOS 26.5.2//EN',
            'REV:2026-12-01T10:00:00Z',
        ]);
        const later = phoneCard('Barbara Huysse', '+31 6 1234 5678', [
            'PRODID:-//Apple Inc.//macOS 26.6//EN',
            'REV:2026-12-08T09:00:00Z',
        ]);

        expect(await contacts.importCards(fileBytes(first))).toEqual({ imported: 1, skipped: 0, failed: 0 });
        expect(await contacts.importCards(fileBytes(later))).toEqual({ imported: 0, skipped: 1, failed: 0 });
    });

    test('a card that changed imports as a new card', async () => {
        const { instance: contacts } = await makeContacts();

        expect(await contacts.importCards(fileBytes(phoneCard('Barbara Huysse', '+31 6 1234 5678')))).toEqual({
            imported: 1,
            skipped: 0,
            failed: 0,
        });
        expect(await contacts.importCards(fileBytes(phoneCard('Barbara Huysse', '+31 6 0000 0000')))).toEqual({
            imported: 1,
            skipped: 0,
            failed: 0,
        });
    });

    test('an imported card never claims the self-link, by X-EIGEN-ID or by owner email', async () => {
        const { instance: contacts, user } = await makeContacts();
        const db = contacts.db;
        // With no self row, a device PUT carrying either claim would take the link.
        db.delete(contactsSchema.contacts).where(eq(contactsSchema.contacts.eigenId, user.id)).run();
        const text =
            card30('Forged Id', 'forged@example.com', crypto.randomUUID(), [`X-EIGEN-ID:${user.id}`]) +
            card30('Owner Mail', user.email, crypto.randomUUID());

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 2, skipped: 0, failed: 0 });

        expect(
            db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.eigenId, user.id)).get(),
        ).toBeUndefined();
    });

    test('text that is not a vCard file throws 400', async () => {
        const { instance: contacts } = await makeContacts();
        expect(await statusOf(contacts.importCards(fileBytes('just some notes\n')))).toBe(400);
    });

    test('a whole file broadcasts one batched event, not one per card', async () => {
        const { instance: contacts, broadcasts } = await makeContacts();
        const text = Array.from({ length: 25 }, (_, i) =>
            card30(`Batch${i} Import`, `batch-${i}@example.com`, crypto.randomUUID()),
        ).join('');
        broadcasts.length = 0;

        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 25, skipped: 0, failed: 0 });
        expect(broadcasts.filter((e) => e.type === SSEventType.CONTACT_CREATED).length).toBe(0);
        expect(broadcasts.filter((e) => e.type === SSEventType.CONTACTS_CHANGED).length).toBe(1);

        // A re-import stores nothing, so there is nothing for the tabs to refetch.
        broadcasts.length = 0;
        expect(await contacts.importCards(fileBytes(text))).toEqual({ imported: 0, skipped: 25, failed: 0 });
        expect(broadcasts.length).toBe(0);
    });

    test("another request's card is announced while an import runs, and the import announces once at its end", async () => {
        const { instance: contacts, broadcasts } = await makeContacts();
        const text = Array.from({ length: 3 }, (_, i) =>
            card30(`During${i} Import`, `during-${i}@example.com`, crypto.randomUUID()),
        ).join('');
        broadcasts.length = 0;

        // With the lock held, the import's first card and then the other request queue, so the other card lands mid-import.
        const gate = Promise.withResolvers<void>();
        const held = contacts.writeLock.run(() => gate.promise);
        const imported = contacts.importCards(fileBytes(text));
        await eventually(() => contacts.writeLock.waiting === 1, 'the import to queue on the write lock');
        const other = contacts.putCard(
            `${crypto.randomUUID()}.vcf`,
            card30('Other Request', 'other@example.com', crypto.randomUUID()),
            { ifMatch: null, ifNoneMatch: '*' },
        );
        await eventually(() => contacts.writeLock.waiting === 2, 'the other request to queue behind it');
        gate.resolve();
        await held;

        const put = await other;
        if (!put.ok) throw new Error(`the other card was refused: ${put.error}`);
        expect(await imported).toEqual({ imported: 3, skipped: 0, failed: 0 });
        expect(broadcasts).toEqual([
            { type: SSEventType.CONTACT_CREATED, contactId: put.id },
            { type: SSEventType.CONTACTS_CHANGED },
        ]);
        const names = (await contacts.getContacts()).map((c) => c.firstName);
        expect(names).toEqual(expect.arrayContaining(['During0', 'During1', 'During2', 'Other']));
    });

    // Two notes of just over half the byte limit make two chunks.
    test.each([
        ['a hundred cards', CARDS_PER_CHUNK + 1, 10, CARDS_PER_CHUNK],
        ['one heavy card', 2, CARD_BYTES_PER_CHUNK / 2 + 1, 1],
    ])('another request gets a turn after %s, and reads the cards written so far', async (_, count, note, first) => {
        const { instance: contacts } = await makeContacts();
        const text = Array.from({ length: count }, (_, i) =>
            card30(`Turn${i} Import`, `turn-${i}@example.com`, crypto.randomUUID(), [`NOTE:${'n'.repeat(note)}`]),
        ).join('');
        const bookSize = () =>
            contacts.db.select({ id: contactsSchema.contacts.id }).from(contactsSchema.contacts).all().length;
        const before = bookSize();

        let running = true;
        const imported = contacts.importCards(fileBytes(text)).finally(() => {
            running = false;
        });
        const seen = new Set<number>();
        while (running) {
            seen.add(bookSize() - before);
            await eventLoopTurn();
        }

        expect(await imported).toEqual({ imported: count, skipped: 0, failed: 0 });
        expect([...seen]).toContain(first);
    });

    test('more than VCARD_IMPORT_MAX_CARDS throws 413', async () => {
        const { instance: contacts } = await makeContacts();
        const text = Array.from({ length: VCARD_IMPORT_MAX_CARDS + 1 }, (_, i) =>
            card30(`Card${i} Many`, `many-${i}@example.com`, crypto.randomUUID()),
        ).join('');

        expect(await statusOf(contacts.importCards(fileBytes(text)))).toBe(413);
    });
});

// makeContacts homes are deliberately unmetered (never registered, so atHome is false), so the quota result
// putCard returns is only reachable against a real registered home — the shape the CardDAV burst-cache test
// uses. Its own user keeps the squeezed ceiling away from the shared fixtures' books.
describe('Contacts import quota', () => {
    test('a quota refusal stops the import with a 507 naming the cards already committed', async () => {
        const MB = 1024 * 1024;
        await getTestContext();
        const user = await freshUser('VCard Import');
        const home = await getHome(user.id);
        const originalMaxMB = getServerSettings().quotas.homeDataMaxMB;

        try {
            const used = (await home.mail.size()) + (await home.contacts.size());
            // Between 1 and 2 MB of headroom: the small card fits, the fat one (under CARD_MAX_BYTES, so it
            // reaches the quota gate rather than the size ceiling) cannot.
            await updateServerSettings({ quotas: { homeDataMaxMB: Math.floor(used / MB) + 2 } });

            const text =
                card30('Small Card', 'small@example.com', crypto.randomUUID()) +
                card30('Fat Card', 'fat@example.com', crypto.randomUUID(), [`NOTE:${'n'.repeat(3 * MB)}`]);

            expect(await rejectionOf(home.contacts.importCards(fileBytes(text)))).toMatchObject({
                status: 507,
                message: 'Not enough storage left',
            });

            // The card committed before the refusal stays.
            const book = await home.contacts.getContacts();
            expect(book.some((c) => c.firstName === 'Small')).toBe(true);
            expect(book.some((c) => c.firstName === 'Fat')).toBe(false);
        } finally {
            await updateServerSettings({ quotas: { homeDataMaxMB: originalMaxMB } });
        }
    });
});
