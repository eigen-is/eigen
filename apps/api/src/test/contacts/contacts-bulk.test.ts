import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_BULK_CONTACT_IDS } from '@workspace/lib/constants/contact';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Contact } from '@workspace/lib/types/contact';
import { eq } from 'drizzle-orm';
import type { Contacts } from '../../lib/contacts/contacts';
import * as contactsSchema from '../../lib/contacts/schema';
import { ApiError } from '../../lib/core';
import {
    avatarsDirOf,
    CONTACTS_TEST_ROOT,
    cardTextOf,
    makeContacts,
    stageAvatar,
    validContact,
} from '../contacts-test-helpers';
import { breakTransaction } from '../db-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, getTestContext } from '../setup';

async function addMany(contacts: Contacts, count: number, prefix: string): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
        ids.push(
            await contacts.addContact(validContact({ firstName: `${prefix} ${i}`, email: [`${prefix}${i}@x.io`] })),
        );
    }
    return ids;
}

const ctagOf = (contacts: Contacts) => contacts.db.select().from(contactsSchema.book).get()?.ctag ?? -1;
const uriOf = (contacts: Contacts, id: string) =>
    contacts.db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.id, id)).get()?.uri ?? '';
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

    test('deletes more cards than one chunk holds', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 600, 'many');

        expect(await contacts.deleteContacts(ids)).toEqual({ failed: [] });

        expect(await contacts.getContacts()).toHaveLength(1);
    }, 60_000);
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

        const error = await contacts.setContactLabel(ids, 'no-such-label', true).catch((e: unknown) => e);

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

    test('labels more cards than one chunk holds', async () => {
        const { instance: contacts } = await makeContacts();
        const ids = await addMany(contacts, 600, 'chunked');
        const work = await labelId(contacts, 'Work');

        expect(await contacts.setContactLabel(ids, work, true)).toEqual({ failed: [] });

        const labeled = (await contacts.getContacts()).filter((c) => c.labels?.includes(work));
        expect(labeled).toHaveLength(600);
    }, 60_000);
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
        user = await createTestUser('contacts-bulk@test.eigen.is', 'testpassword123', 'Bulk Contacts');
    });

    test('a delete answers which cards it could not delete', async () => {
        const created = await post('', 'POST', { firstName: 'Route', lastName: 'Gone', email: [], phone: [] });
        const id = (await created.text()).replace(/^"|"$/g, '');
        const me = await assertJson<Contact>(await authedRequest(user.sessionToken, `/contacts/${user.id}/me`));

        const res = await post('delete', 'POST', { ids: [id, me.id] });

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [{ id: me.id, message: "You can't delete your own card" }],
        });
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
        const tooMany = Array.from({ length: MAX_BULK_CONTACT_IDS + 1 }, (_, i) => `id-${i}`);
        expect((await post('delete', 'POST', { ids: [] })).status).toBe(422);
        expect((await post('delete', 'POST', { ids: tooMany })).status).toBe(422);
        expect((await post('labels', 'PUT', { ids: [], labelId: 'x', labeled: true })).status).toBe(422);
        expect((await post('labels', 'PUT', { ids: tooMany, labelId: 'x', labeled: true })).status).toBe(422);
    });
});
