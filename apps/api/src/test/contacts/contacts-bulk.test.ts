import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Contact } from '@workspace/lib/types/contact';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq } from 'drizzle-orm';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { CARD_MAX_BYTES, CARDS_PER_CHUNK } from '../../lib/contacts/card-store';
import type { Contacts } from '../../lib/contacts/contacts';
import * as contactsSchema from '../../lib/contacts/schema';
import { ApiError } from '../../lib/core';
import { getHome } from '../../lib/home';
import { createVCard } from '../../lib/vcard';
import {
    avatarsDirOf,
    CONTACTS_TEST_ROOT,
    cardTextOf,
    makeContacts,
    stageAvatar,
    validContact,
} from '../contacts-test-helpers';
import { breakTransaction } from '../db-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, freshUser, getTestContext } from '../setup';

// One import, which writes in chunked transactions, rather than an addContact per card: a book of hundreds
// of cards is seeded in a fraction of the time.
async function addMany(contacts: Contacts, count: number, prefix: string): Promise<string[]> {
    const cards = Array.from({ length: count }, (_, i) =>
        createVCard(
            { firstName: `${prefix} ${i}`, lastName: '', email: [`${prefix}${i}@x.io`], phone: [] },
            crypto.randomUUID(),
        ),
    );
    expect(await contacts.importCards(new TextEncoder().encode(cards.join('')))).toEqual({
        imported: count,
        skipped: 0,
        failed: 0,
    });
    return (await contacts.getContacts()).filter((c) => c.firstName.startsWith(`${prefix} `)).map((c) => c.id);
}

const ctagOf = (contacts: Contacts) => contacts.db.select().from(contactsSchema.book).get()?.ctag ?? -1;
const uriOf = (contacts: Contacts, id: string) =>
    contacts.db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.id, id)).get()?.uri ?? '';
const cardBytesOf = (contacts: Contacts, id: string) =>
    contacts.db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.id, id)).get()?.vcard
        .byteLength ?? 0;
const changedEvents = (broadcasts: { type: string }[]) =>
    broadcasts.filter((e) => e.type === SSEventType.CONTACTS_CHANGED).length;
const cardEvents = (broadcasts: { type: string }[]) =>
    broadcasts.filter((e) => e.type === SSEventType.CONTACT_UPDATED || e.type === SSEventType.CONTACT_DELETED).length;
const meId = async (contacts: Contacts) => (await contacts.getMe())?.id ?? '';

async function labelId(contacts: Contacts, name: string): Promise<string> {
    const label = (await contacts.getLabels()).find((l) => l.name === name);
    if (!label) throw new Error(`no label ${name}`);
    return label.id;
}

beforeAll(() => {
    rmSync(CONTACTS_TEST_ROOT, { recursive: true, force: true });
});

describe('a bulk delete', () => {
    test('deletes every card it names and tombstones each, so a CardDAV sync sees them go', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 5, 'gone');
        const uris = ids.map((id) => uriOf(contacts, id));
        const ctagBefore = ctagOf(contacts);

        expect(await contacts.deleteContacts(ids)).toEqual({ failed: [] });

        const left = (await contacts.getContacts()).map((c) => c.id);
        expect(ids.filter((id) => left.includes(id))).toEqual([]);
        const tombstoned = (await contacts.getDeletedCardsSince(ctagBefore)).map((t) => t.uri);
        expect(tombstoned.toSorted()).toEqual(uris.toSorted());
    });

    test('skips an id already gone, and refuses only the own card while the rest go', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 3, 'mixed');
        const self = await meId(contacts);

        const result = await contacts.deleteContacts([ids[0], 'no-such-contact', self, ids[1], ids[2]]);

        expect(result).toEqual({ failed: [{ id: self, message: "You can't delete your own card" }] });
        const left = (await contacts.getContacts()).map((c) => c.id);
        expect(left).toContain(self);
        expect(ids.filter((id) => left.includes(id))).toEqual([]);
    });

    test('removes the avatars of deleted cards and the book size drops by them', async () => {
        const { instance: contacts, dir } = await makeContacts();
        const id = await contacts.addContact(
            validContact({ firstName: 'Pictured', avatar: await stageAvatar(contacts) }),
        );
        const kept = await contacts.addContact(
            validContact({ firstName: 'Kept', avatar: await stageAvatar(contacts) }),
        );
        const avatarOf = async (contactId: string) =>
            join(avatarsDirOf(dir), (await contacts.getContactById(contactId))?.avatar?.split('/').pop() ?? '');
        const avatarPath = await avatarOf(id);
        const keptPath = await avatarOf(kept);
        expect(existsSync(avatarPath)).toBe(true);
        const sizeBefore = await contacts.size();
        const cardSize =
            contacts.db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.id, id)).get()?.vcard
                .byteLength ?? 0;
        const avatarSize = Bun.file(avatarPath).size;

        expect(await contacts.deleteContacts([id])).toEqual({ failed: [] });

        expect(existsSync(avatarPath)).toBe(false);
        expect(existsSync(keptPath)).toBe(true);
        expect(await contacts.size()).toBe(sizeBefore - cardSize - avatarSize);
    });

    test('a chunk whose transaction fails is reported and changes nothing', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 2, 'stuck');
        const sizeBefore = await contacts.size();
        const ctagBefore = ctagOf(contacts);
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

        const restore = breakTransaction(contacts);
        let result: BulkResult;
        try {
            result = await contacts.deleteContacts(ids);
        } finally {
            restore();
            errorSpy.mockRestore();
        }

        expect(result.failed.map((f) => f.id).toSorted()).toEqual(ids.toSorted());
        expect(result.failed.every((f) => f.message === "This contact couldn't be deleted")).toBe(true);
        expect((await contacts.getContacts()).filter((c) => ids.includes(c.id))).toHaveLength(2);
        expect(ctagOf(contacts)).toBe(ctagBefore);
        expect(await contacts.size()).toBe(sizeBefore);
    });

    test('a later chunk that fails is reported alone, and the chunk before it stays deleted', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, CARDS_PER_CHUNK + 50, 'split');
        const [first, second] = [ids.slice(0, CARDS_PER_CHUNK), ids.slice(CARDS_PER_CHUNK)];
        const ctagBefore = ctagOf(contacts);
        const firstUris = first.map((id) => uriOf(contacts, id));
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

        const restore = breakTransaction(contacts, 1);
        let result: BulkResult;
        try {
            result = await contacts.deleteContacts(ids);
        } finally {
            restore();
            errorSpy.mockRestore();
        }

        expect(result.failed.map((f) => f.id).toSorted()).toEqual(second.toSorted());
        const left = (await contacts.getContacts()).map((c) => c.id);
        expect(first.filter((id) => left.includes(id))).toEqual([]);
        expect(second.every((id) => left.includes(id))).toBe(true);
        expect(ctagOf(contacts)).toBeGreaterThan(ctagBefore);
        const tombstoned = (await contacts.getDeletedCardsSince(ctagBefore)).map((t) => t.uri);
        expect(tombstoned.toSorted()).toEqual(firstUris.toSorted());
    });

    test('an id named twice is deleted once, its bytes counted once', async () => {
        const { instance: contacts } = await makeContacts();
        const [id] = await addMany(contacts, 1, 'twice');
        const sizeBefore = await contacts.size();
        const bytes = cardBytesOf(contacts, id);

        expect(await contacts.deleteContacts([id, id])).toEqual({ failed: [] });

        expect(await contacts.size()).toBe(sizeBefore - bytes);
    });

    test('sends one contacts:changed for more cards than one chunk holds, and no event per card', async () => {
        const { instance: contacts, broadcasts } = await makeContacts();
        const ids = await addMany(contacts, CARDS_PER_CHUNK + 1, 'event');
        broadcasts.length = 0;

        expect(await contacts.deleteContacts(ids)).toEqual({ failed: [] });

        expect(changedEvents(broadcasts)).toBe(1);
        expect(cardEvents(broadcasts)).toBe(0);
    });

    test('sends no event when nothing was deleted', async () => {
        const { instance: contacts, broadcasts } = await makeContacts();
        broadcasts.length = 0;

        expect(await contacts.deleteContacts(['no-such-contact'])).toEqual({ failed: [] });

        expect(broadcasts).toEqual([]);
    });

    test('deletes more cards than one chunk holds', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 600, 'many');

        expect(await contacts.deleteContacts(ids)).toEqual({ failed: [] });

        expect(await contacts.getContacts()).toHaveLength(1);
    });
});

describe('a bulk label change', () => {
    test('adds the label to every card it names, in CATEGORIES and in the list', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 3, 'add');
        const work = await labelId(contacts, 'Work');

        expect(await contacts.setContactLabel(ids, work, true)).toEqual({ failed: [] });

        for (const contact of (await contacts.getContacts()).filter((c) => ids.includes(c.id))) {
            expect(contact.labels).toEqual([work]);
            expect(await cardTextOf(contacts, uriOf(contacts, contact.id))).toContain('CATEGORIES:Work');
        }
    });

    test('removes the label from every card it names', async () => {
        const { instance: contacts } = await makeContacts();
        const work = await labelId(contacts, 'Work');
        const family = await labelId(contacts, 'Family');
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
            ids.push(await contacts.addContact(validContact({ firstName: `rm ${i}`, labels: [work, family] })));
        }

        expect(await contacts.setContactLabel(ids, work, false)).toEqual({ failed: [] });

        for (const contact of (await contacts.getContacts()).filter((c) => ids.includes(c.id))) {
            expect(contact.labels).toEqual([family]);
            expect(await cardTextOf(contacts, uriOf(contacts, contact.id))).not.toContain('Work');
        }
    });

    test('leaves a card that already matches unchanged, etag included, and skips an id already gone', async () => {
        const { instance: contacts } = await makeContacts();
        const work = await labelId(contacts, 'Work');
        const labeled = await contacts.addContact(validContact({ firstName: 'Already', labels: [work] }));
        const bare = await contacts.addContact(validContact({ firstName: 'Bare' }));
        const etagOf = async (id: string) => (await contacts.getContactById(id))?.etag;
        const labeledEtag = await etagOf(labeled);
        const bareEtag = await etagOf(bare);

        expect(await contacts.setContactLabel([labeled, 'no-such-contact'], work, true)).toEqual({ failed: [] });
        expect(await contacts.setContactLabel([bare], work, false)).toEqual({ failed: [] });

        expect(await etagOf(labeled)).toBe(labeledEtag);
        expect(await etagOf(bare)).toBe(bareEtag);
    });

    test('an unknown label is a 404 for the whole call', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 1, 'nolabel');

        const error = await rejectionOf(contacts.setContactLabel(ids, 'no-such-label', true));

        expect(error).toBeInstanceOf(ApiError);
        expect(error instanceof ApiError && error.status).toBe(404);
    });

    test('a card that cannot be read is reported, and the rest still get the label', async () => {
        const { instance: contacts } = await makeContacts();
        const [broken, fine] = await addMany(contacts, 2, 'unreadable');
        contacts.db
            .update(contactsSchema.contacts)
            .set({ vcard: Buffer.from('not a vcard') })
            .where(eq(contactsSchema.contacts.id, broken))
            .run();
        const work = await labelId(contacts, 'Work');
        const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});

        let result: BulkResult;
        try {
            result = await contacts.setContactLabel([broken, fine], work, true);
        } finally {
            warnSpy.mockRestore();
        }

        expect(result).toEqual({ failed: [{ id: broken, message: "This contact couldn't be read" }] });
        expect((await contacts.getContactById(fine))?.labels).toEqual([work]);
    });

    test('a later chunk that fails is reported alone, and the chunk before it stays labeled', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, CARDS_PER_CHUNK + 50, 'split');
        const [first, second] = [ids.slice(0, CARDS_PER_CHUNK), ids.slice(CARDS_PER_CHUNK)];
        const work = await labelId(contacts, 'Work');
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

        const restore = breakTransaction(contacts, 1);
        let result: BulkResult;
        try {
            result = await contacts.setContactLabel(ids, work, true);
        } finally {
            restore();
            errorSpy.mockRestore();
        }

        expect(result.failed.map((f) => f.id).toSorted()).toEqual(second.toSorted());
        const labeled = (await contacts.getContacts()).filter((c) => c.labels?.includes(work)).map((c) => c.id);
        expect(labeled.toSorted()).toEqual(first.toSorted());
    });

    test('an id named twice is changed once, its bytes counted once', async () => {
        const { instance: contacts } = await makeContacts();
        const [id] = await addMany(contacts, 1, 'twice');
        const work = await labelId(contacts, 'Work');
        const sizeBefore = await contacts.size();
        const bytesBefore = cardBytesOf(contacts, id);

        expect(await contacts.setContactLabel([id, id], work, true)).toEqual({ failed: [] });

        expect(await contacts.size()).toBe(sizeBefore + cardBytesOf(contacts, id) - bytesBefore);
    });

    test('a card that holds the label in another case keeps one category when added, and loses it when removed', async () => {
        const { instance: contacts } = await makeContacts();
        const work = await labelId(contacts, 'Work');
        const body =
            'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:lower\r\nFN:Lower Case\r\nN:Case;Lower;;;\r\nCATEGORIES:work\r\nEND:VCARD\r\n';
        const put = await contacts.putCard('lower.vcf', body, { ifMatch: null, ifNoneMatch: null });
        if (!put.ok) throw new Error('the card was not stored');

        expect(await contacts.setContactLabel([put.id], work, true)).toEqual({ failed: [] });
        expect(await cardTextOf(contacts, 'lower.vcf')).toContain('CATEGORIES:work\r\n');

        expect(await contacts.setContactLabel([put.id], work, false)).toEqual({ failed: [] });
        expect((await cardTextOf(contacts, 'lower.vcf')).toLowerCase()).not.toContain('work');
        expect((await contacts.getContactById(put.id))?.labels ?? []).toEqual([]);
    });

    test('labels the own card, which keeps its link to the account', async () => {
        const { instance: contacts, user } = await makeContacts();
        const work = await labelId(contacts, 'Work');
        const self = await meId(contacts);

        expect(await contacts.setContactLabel([self], work, true)).toEqual({ failed: [] });

        const me = await contacts.getMe();
        expect(me?.id).toBe(self);
        expect(me?.labels).toEqual([work]);
        expect(me?.eigenId).toBe(user.id);
    });

    test('sends one contacts:changed for more cards than one chunk holds, and no event per card', async () => {
        const { instance: contacts, broadcasts } = await makeContacts();
        const ids = await addMany(contacts, CARDS_PER_CHUNK + 1, 'event');
        const work = await labelId(contacts, 'Work');
        broadcasts.length = 0;

        expect(await contacts.setContactLabel(ids, work, true)).toEqual({ failed: [] });

        expect(changedEvents(broadcasts)).toBe(1);
        expect(cardEvents(broadcasts)).toBe(0);
    });

    test('a card the label would push past the card ceiling fails, and the others get the label', async () => {
        const { instance: contacts } = await makeContacts();
        const name = 'x'.repeat(1000);
        const seed = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:seed\r\nFN:Seed\r\nN:Seed;;;;\r\nCATEGORIES:${name}\r\nEND:VCARD\r\n`;
        expect((await contacts.putCard('seed.vcf', seed, { ifMatch: null, ifNoneMatch: null })).ok).toBe(true);
        const long = await labelId(contacts, name);
        const note = 'n'.repeat(CARD_MAX_BYTES - 600);
        const full = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:near\r\nFN:Near\r\nN:Near;;;;\r\nNOTE:${note}\r\nEND:VCARD\r\n`;
        const put = await contacts.putCard('near.vcf', full, { ifMatch: null, ifNoneMatch: null });
        if (!put.ok) throw new Error('the near-full card was not stored');
        const others = await addMany(contacts, 2, 'ceiling');
        const nearBytes = cardBytesOf(contacts, put.id);

        const result = await contacts.setContactLabel([put.id, ...others], long, true);

        expect(result).toEqual({ failed: [{ id: put.id, message: 'This contact would grow too large' }] });
        expect(cardBytesOf(contacts, put.id)).toBe(nearBytes);
        expect(cardBytesOf(contacts, put.id)).toBeLessThanOrEqual(CARD_MAX_BYTES);
        for (const id of others) expect((await contacts.getContactById(id))?.labels).toEqual([long]);
    });

    test('a home at its quota refuses a label that grows its cards, and stores nothing', async () => {
        const MB = 1024 * 1024;
        const ctx = await getTestContext();
        const home = await getHome(ctx.bob.user.id);
        const contacts = home.contacts;
        const originalMaxMB = getServerSettings().quotas.homeDataMaxMB;
        // A name minted from a card's CATEGORIES keeps any length, so each card would grow past the edit grace.
        const name = `quota ${'q'.repeat(2000)}`;
        const seed = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${crypto.randomUUID()}\r\nFN:Seed\r\nN:Seed;;;;\r\nCATEGORIES:${name}\r\nEND:VCARD\r\n`;
        const seedUri = `${crypto.randomUUID()}.vcf`;
        expect((await contacts.putCard(seedUri, seed, { ifMatch: null, ifNoneMatch: null })).ok).toBe(true);
        const long = await labelId(contacts, name);
        const ids = await addMany(contacts, 2, `quota-${crypto.randomUUID()}`);

        try {
            await updateServerSettings({ quotas: { homeDataMaxMB: Math.floor((await home.dataSize()) / MB) } });
            const sizeBefore = await contacts.size();
            const bytesBefore = ids.map((id) => cardBytesOf(contacts, id));

            const result = await contacts.setContactLabel(ids, long, true);

            expect(result.failed).toEqual(
                ids.map((id) => ({ id, message: 'Not enough storage left for this change' })),
            );
            expect(ids.map((id) => cardBytesOf(contacts, id))).toEqual(bytesBefore);
            expect(await contacts.size()).toBe(sizeBefore);
            // Removing a label only shrinks a card, so a full home still allows it.
            expect(await contacts.setContactLabel(ids, long, false)).toEqual({ failed: [] });
        } finally {
            await updateServerSettings({ quotas: { homeDataMaxMB: originalMaxMB } });
            await contacts.deleteContacts(ids);
            await contacts.deleteCard(seedUri, { ifMatch: null });
            await contacts.deleteLabel(long);
        }
    });

    test('labels more cards than one chunk holds', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 600, 'chunked');
        const work = await labelId(contacts, 'Work');

        expect(await contacts.setContactLabel(ids, work, true)).toEqual({ failed: [] });

        const labeled = (await contacts.getContacts()).filter((c) => c.labels?.includes(work));
        expect(labeled).toHaveLength(600);
    });
});

describe('the bulk routes', () => {
    let user: TestUser;
    const post = (path: string, method: string, body: unknown) =>
        authedRequest(user.sessionToken, `/contacts/${user.id}/contacts/${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });

    beforeAll(async () => {
        await getTestContext();
        user = await freshUser('Bulk Contacts');
    });

    test('a delete answers which cards it could not delete', async () => {
        const created = await post('', 'POST', { firstName: 'Route', lastName: 'Gone', email: [], phone: [] });
        const id = (await created.text()).replace(/^"|"$/g, '');
        const me = await assertJson<Contact>(await authedRequest(user.sessionToken, `/contacts/${user.id}/me`));

        const res = await post('delete', 'POST', { ids: [id, me.id] });

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [{ id: me.id, message: "You can't delete your own card" }],
        });
        const list = await assertJson<Contact[]>(
            await authedRequest(user.sessionToken, `/contacts/${user.id}/contacts`),
        );
        expect(list.map((c) => c.id).filter((c) => c === id || c === me.id)).toEqual([me.id]);
    });

    test('a label change answers BulkResult', async () => {
        const created = await post('', 'POST', { firstName: 'Route', lastName: 'Label', email: [], phone: [] });
        const id = (await created.text()).replace(/^"|"$/g, '');
        const labels = await assertJson<{ id: string; name: string }[]>(
            await authedRequest(user.sessionToken, `/contacts/${user.id}/labels`),
        );
        const work = labels.find((l) => l.name === 'Work')?.id;

        const res = await post('labels', 'PUT', { ids: [id], labelId: work, labeled: true });

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
    });

    test('naming no card, or more than the cap, is refused', async () => {
        const tooMany = Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => `id-${i}`);
        expect((await post('delete', 'POST', { ids: [] })).status).toBe(422);
        expect((await post('delete', 'POST', { ids: tooMany })).status).toBe(422);
        expect((await post('labels', 'PUT', { ids: [], labelId: 'x', labeled: true })).status).toBe(422);
        expect((await post('labels', 'PUT', { ids: tooMany, labelId: 'x', labeled: true })).status).toBe(422);
    });
});
