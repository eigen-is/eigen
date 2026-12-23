import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq } from 'drizzle-orm';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { avatarNameOf } from '../../lib/contacts/card-store';
import type { Contacts } from '../../lib/contacts/contacts';
import * as contactsSchema from '../../lib/contacts/schema';
import { avatarsDirOf, cardTextOf, makeContacts, stageAvatar, validContact } from '../contacts-test-helpers';
import { breakTransaction } from '../db-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { ensureServer } from '../setup';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { present } from '../wait-test-helpers';

const rowOf = (db: Contacts['db'], id: string) =>
    present(db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.id, id)).get(), 'the row');
const ctagOf = (db: Contacts['db']) => present(db.select().from(contactsSchema.book).get(), 'the book row').ctag;

describe('a write that does not commit', () => {
    test('an update whose transaction throws leaves the previous bytes, etag and byte count', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const id = await contacts.addContact(validContact({ firstName: 'Before', email: ['before@example.com'] }));
        const before = rowOf(db, id);
        const bytesBefore = await contacts.size();
        const ctagBefore = ctagOf(db);

        const restore = breakTransaction(contacts);
        try {
            expect(
                (
                    await rejectionOf(
                        contacts.updateContact(
                            id,
                            validContact({
                                firstName: 'After',
                                email: ['before@example.com'],
                                notes: 'never committed',
                            }),
                        ),
                    )
                ).message,
            ).toContain('transaction boom');
        } finally {
            restore();
        }

        // The stored bytes are the resource: a failed write hands the reader the previous ones, unchanged.
        expect(await cardTextOf(contacts, before.uri)).not.toContain('never committed');
        expect(present(await contacts.getCard(before.uri), 'the card').etag).toBe(before.etag);
        expect(rowOf(db, id)).toEqual(before);
        expect(ctagOf(db)).toBe(ctagBefore);
        // The delta is applied only once the transaction returns, so a rollback leaves no drift.
        expect(await contacts.size()).toBe(bytesBefore);
    });

    test('a create whose transaction throws stores no row and no blob', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const before = db.select().from(contactsSchema.contacts).all().length;
        const bytesBefore = await contacts.size();

        const restore = breakTransaction(contacts);
        try {
            expect(
                (
                    await rejectionOf(
                        contacts.addContact(validContact({ firstName: 'Orphan', email: ['orphan@example.com'] })),
                    )
                ).message,
            ).toContain('transaction boom');
        } finally {
            restore();
        }

        expect(db.select().from(contactsSchema.contacts).all().length).toBe(before);
        expect((await contacts.getContacts()).some((c) => c.firstName === 'Orphan')).toBe(false);
        expect(await contacts.size()).toBe(bytesBefore);
    });
});

describe('the book row at init', () => {
    const syncGenOf = (contacts: Contacts) =>
        present(contacts.db.select().from(contactsSchema.book).where(eq(contactsSchema.book.id, 1)).get(), 'the row')
            .syncGen;

    test('is minted under a clock-seeded syncGen, and a later book gets its own', async () => {
        const seconds = Math.floor(Date.now() / 1000);
        const { instance: contacts } = await makeContacts();
        expect(syncGenOf(contacts)).toBeGreaterThanOrEqual(seconds);

        // A book recreated after a loss must never reissue a generation a client has already seen, so the
        // clock — not a constant — decides it: a later book is minted above every token the first one signed.
        const ticked = spyOn(Date, 'now').mockReturnValue((seconds + 5) * 1000);
        try {
            const { instance: later } = await makeContacts();
            expect(syncGenOf(later)).toBe(seconds + 5);
        } finally {
            ticked.mockRestore();
        }
    });
});

describe('deleting a contact', () => {
    test('a delete removes the row and its blob, and tombstones the uri, in one transaction', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const id = await contacts.addContact(validContact({ firstName: 'Doomed', email: ['doomed@example.com'] }));
        const row = rowOf(db, id);
        const bytesBefore = await contacts.size();
        const ctagBefore = ctagOf(db);

        await contacts.deleteContacts([id]);

        expect(await contacts.getCard(row.uri)).toBeNull();
        expect(ctagOf(db)).toBeGreaterThan(ctagBefore);
        expect(
            db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.id, id)).get(),
        ).toBeUndefined();
        expect(
            db
                .select()
                .from(contactsSchema.contactTombstones)
                .where(eq(contactsSchema.contactTombstones.uri, row.uri))
                .get()?.uri,
        ).toBe(row.uri);
        expect(await contacts.size()).toBe(bytesBefore - row.vcard.byteLength);
    });

    test('a delete whose transaction throws reports the card and leaves the row, ctag, tombstones and bytes', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const id = await contacts.addContact(validContact({ firstName: 'Keep', email: ['keep@example.com'] }));
        const row = rowOf(db, id);
        const ctagBefore = ctagOf(db);
        const tombstonesBefore = db.select().from(contactsSchema.contactTombstones).all();
        const bytesBefore = await contacts.size();

        const restore = breakTransaction(contacts);
        try {
            expect(await contacts.deleteContacts([id])).toEqual({
                failed: [{ id, message: "This contact couldn't be deleted" }],
            });
        } finally {
            restore();
        }

        expect((await contacts.getCard(row.uri))?.etag).toBe(row.etag);
        expect(rowOf(db, id)).toEqual(row);
        expect(ctagOf(db)).toBe(ctagBefore);
        expect(db.select().from(contactsSchema.contactTombstones).all()).toEqual(tombstonesBefore);
        expect(await contacts.size()).toBe(bytesBefore);
    });

    test('a second delete of the same contact is a no-op, not a second tombstone', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const id = await contacts.addContact(validContact({ firstName: 'Gone', email: ['gone@example.com'] }));
        const row = rowOf(db, id);

        await contacts.deleteContacts([id]);
        const ctagAfterDelete = ctagOf(db);
        const tombstone = present(
            db
                .select()
                .from(contactsSchema.contactTombstones)
                .where(eq(contactsSchema.contactTombstones.uri, row.uri))
                .get(),
            'the row',
        );

        // REST delete is idempotent, unlike the DAV one: an unknown id changes nothing at all.
        await contacts.deleteContacts([id]);

        expect(ctagOf(db)).toBe(ctagAfterDelete);
        expect(
            db
                .select()
                .from(contactsSchema.contactTombstones)
                .where(eq(contactsSchema.contactTombstones.uri, row.uri))
                .get(),
        ).toEqual(tombstone);
    });
});

// The app sends birthdays as bare dates; the seam also normalizes external ISO datetime input so the stored
// bytes stay the source of truth and echoing a phone's BDAY remains a no-op.
describe('birthday normalization at the seam', () => {
    test('addContact stores a date-only birthday as a date BDAY and round-trips it', async () => {
        const { instance: contacts } = await makeContacts();
        const id = await contacts.addContact(
            validContact({ firstName: 'Born', email: ['born@example.com'], birthday: '1990-01-01' }),
        );

        expect(await cardTextOf(contacts, `${id}.vcf`)).toContain('BDAY:1990-01-01');
        expect((await contacts.getContactById(id))?.birthday).toBe('1990-01-01');
    });

    test('external ISO input keeps its date prefix verbatim instead of shifting by timezone', async () => {
        const { instance: contacts } = await makeContacts();
        const id = await contacts.addContact(
            validContact({ firstName: 'Eve', email: ['eve@example.com'], birthday: '1989-12-31T22:00:00.000Z' }),
        );

        expect(await cardTextOf(contacts, `${id}.vcf`)).toContain('BDAY:1989-12-31');
        expect((await contacts.getContactById(id))?.birthday).toBe('1989-12-31');
    });

    test('updateContact echoing a phone-synced BDAY leaves the BDAY line untouched', async () => {
        const { instance: contacts } = await makeContacts();
        const db = contacts.db;
        const cardId = crypto.randomUUID();
        const uri = 'phone.vcf';
        const put = await contacts.putCard(
            uri,
            `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${cardId}\r\nN:Sync;Phone;;;\r\nFN:Phone Sync\r\nEMAIL:phone@example.com\r\nBDAY:19731003\r\nEND:VCARD\r\n`,
            { ifMatch: null, ifNoneMatch: '*' },
        );
        expect(put.ok).toBe(true);
        const row = present(
            db.select().from(contactsSchema.contacts).where(eq(contactsSchema.contacts.uri, uri)).get(),
            'the row',
        );
        expect((await contacts.getContactById(row.id))?.birthday).toBe('1973-10-03');

        // The app echoes the bare-date projection; the phone's compact BDAY must survive byte-for-byte.
        await contacts.updateContact(row.id, {
            firstName: 'Phone',
            lastName: 'Sync',
            email: ['phone@example.com'],
            phone: [],
            birthday: '1973-10-03',
            labels: [],
        });

        expect(await cardTextOf(contacts, uri)).toContain('BDAY:19731003');
    });
});

// Renaming yourself in Contacts also renames you org-wide, but that push happens after the card is committed:
// it may never turn a saved edit into a reported failure.
describe('self-profile propagation', () => {
    test('a failed profile push still reports the committed self-card edit as saved', async () => {
        const { instance: contacts, broadcasts, user } = await makeContacts();
        const db = contacts.db;
        const me = present(await contacts.getMe(), 'the own card');
        const before = rowOf(db, me.id);

        const profile = await import('../../lib/user/profile');
        let pushed = false;
        const push = spyOn(profile, 'writeUserProfile').mockImplementation(async () => {
            pushed = true;
            throw new Error('push boom');
        });
        const origError = console.error;
        console.error = () => {};
        broadcasts.length = 0;

        try {
            await contacts.updateContact(
                me.id,
                validContact({
                    firstName: 'Augusta',
                    lastName: 'King',
                    email: [user.email],
                    notes: 'propagation failed',
                }),
            );
        } finally {
            push.mockRestore();
            console.error = origError;
        }

        expect(pushed).toBe(true);
        // The card committed before the push ran, so the client must be told it did — a reported failure
        // would send the next save back with a stale etag that 412s.
        expect(await cardTextOf(contacts, before.uri)).toContain('NOTE:propagation failed');
        const after = rowOf(db, me.id);
        expect(after.firstName).toBe('Augusta');
        expect(after.etag).not.toBe(before.etag);
        expect((await contacts.getContactById(me.id))?.notes).toBe('propagation failed');
        expect(broadcasts.some((e) => e.type === SSEventType.CONTACT_UPDATED)).toBe(true);
    });

    test("an edit that keeps the user's address in another spelling adds no second one", async () => {
        const { instance: contacts, user } = await makeContacts('me@xn--mnchen-3ya.de');
        const profile = await import('../../lib/user/profile');
        const push = spyOn(profile, 'writeUserProfile').mockImplementation(async () => {});
        try {
            const me = present(await contacts.getMe(), 'the own card');
            await contacts.updateContact(me.id, validContact({ email: ['Me@münchen.de'] }));
            expect((await contacts.getMe())?.email).toEqual(['Me@münchen.de']);

            await contacts.updateContact(me.id, validContact({ email: ['other@example.com'] }));
            expect((await contacts.getMe())?.email).toEqual([user.email, 'other@example.com']);
        } finally {
            push.mockRestore();
        }
    });

    test('a self card with only a first name writes that name without a trailing space', async () => {
        const { instance: contacts, user } = await makeContacts();
        const me = present(await contacts.getMe(), 'the own card');

        const profile = await import('../../lib/user/profile');
        const names: string[] = [];
        const push = spyOn(profile, 'writeUserProfile').mockImplementation(async (_userId, name) => {
            names.push(name);
        });
        try {
            await contacts.updateContact(
                me.id,
                validContact({ firstName: 'Augusta', lastName: '', email: [user.email] }),
            );
        } finally {
            push.mockRestore();
        }

        expect(names).toEqual(['Augusta']);
    });

    test('the profile photo follows the photo of the own card, and a rename leaves it alone', async () => {
        const { instance: contacts, user, dir } = await makeContacts();
        const me = present(await contacts.getMe(), 'the own card');
        const { uri } = rowOf(contacts.db, me.id);
        const phoneSave = (body: string) => contacts.putCard(uri, body, { ifMatch: null, ifNoneMatch: null });

        const profile = await import('../../lib/user/profile');
        const pushed: [string, 'set' | 'removed' | 'kept'][] = [];
        const push = spyOn(profile, 'writeUserProfile').mockImplementation(async (_userId, name, photo) => {
            pushed.push([name, photo ? 'set' : photo === null ? 'removed' : 'kept']);
        });
        try {
            const inApp = (firstName: string, avatar: string) =>
                contacts.updateContact(me.id, validContact({ firstName, lastName: '', email: [user.email], avatar }));
            await inApp('Ada', await stageAvatar(contacts));
            const withPhoto = await cardTextOf(contacts, uri);

            // The picture behind the card's photo is gone, which says nothing about the photo itself.
            const avatar = present((await contacts.getMe())?.avatar, 'the photo');
            rmSync(join(avatarsDirOf(dir), avatarNameOf(avatar)));
            await inApp('Augusta', avatar);
            await phoneSave(withPhoto.replaceAll('Ada', 'Byron'));

            await inApp('Ada', '');
            await phoneSave(withPhoto);
            await phoneSave(withPhoto.replace(/PHOTO[^\r]*\r\n(?: [^\r]*\r\n)*/, ''));
        } finally {
            push.mockRestore();
        }

        expect(pushed).toEqual([
            ['Ada', 'set'],
            ['Augusta', 'kept'],
            ['Byron', 'kept'],
            ['Ada', 'removed'],
            ['Ada', 'set'],
            ['Ada', 'removed'],
        ]);
    });

    testUnlessRoot("a photo the disk can't read is an error, not a missing photo", async () => {
        const { instance: contacts, dir } = await makeContacts();
        const name = avatarNameOf(await stageAvatar(contacts));
        const failure = await whileUnreadable(join(avatarsDirOf(dir), name), 'file', () =>
            rejectionOf(contacts.downloadAvatar(name)),
        );
        expect(failure.message).toContain('EACCES');
    });
});

// Seeding the org owner into a fresh book is one-shot, latched in book.ownerSeeded once a real owner has been
// considered — and only then, so an instance that has no owner yet still seeds the one it gets later.
describe('owner-contact seeding (one-shot latch)', () => {
    // getOrgOwner resolves the admin created by the setup wizard.
    beforeAll(async () => {
        await ensureServer();
    });
    const ownerSeededFlag = (db: Contacts['db']) =>
        present(db.select().from(contactsSchema.book).where(eq(contactsSchema.book.id, 1)).get(), 'the row')
            .ownerSeeded;

    test('a deleted owner contact stays deleted across a re-init', async () => {
        const { getOrgOwner } = await import('../../lib/user/user');
        const owner = present(await getOrgOwner(), 'the owner');
        const setting = getServerSettings().onboarding.autoAddOwnerContact;
        await updateServerSettings({ onboarding: { autoAddOwnerContact: true } });

        try {
            const { instance: contacts } = await makeContacts();
            const db = contacts.db;
            const seeded = present(
                (await contacts.getContacts()).find((c) => c.email.includes(owner.email)),
                'the seeded owner',
            );
            expect(seeded.email).toEqual([owner.email]);
            expect(ownerSeededFlag(db)).toBe(1);

            await contacts.deleteContacts([seeded.id]);
            await contacts.init();

            // The latch outlives the card: the user meant to remove it, so no init may put it back.
            expect((await contacts.getContacts()).some((c) => c.email.includes(owner.email))).toBe(false);
        } finally {
            await updateServerSettings({ onboarding: { autoAddOwnerContact: setting } });
        }
    });

    test('an owner already in the book under another spelling of the address is not seeded again', async () => {
        const userModule = await import('../../lib/user/user');
        const owner = { ...present(await userModule.getOrgOwner(), 'the owner'), email: 'owner@xn--mnchen-3ya.de' };
        const lookup = spyOn(userModule, 'getOrgOwner').mockResolvedValue(null);
        const setting = getServerSettings().onboarding.autoAddOwnerContact;
        await updateServerSettings({ onboarding: { autoAddOwnerContact: true } });

        try {
            const { instance: contacts } = await makeContacts();
            await contacts.addContact(validContact({ firstName: 'Owner', email: ['Owner@münchen.de'] }));
            lookup.mockResolvedValue(owner);
            await contacts.init();

            expect(ownerSeededFlag(contacts.db)).toBe(1);
            const emails = (await contacts.getContacts()).flatMap((c) => c.email);
            expect(emails.filter((email) => /^owner@/i.test(email))).toEqual(['Owner@münchen.de']);
        } finally {
            lookup.mockRestore();
            await updateServerSettings({ onboarding: { autoAddOwnerContact: setting } });
        }
    });

    test('an owner configured only later still seeds exactly once', async () => {
        const userModule = await import('../../lib/user/user');
        const owner = present(await userModule.getOrgOwner(), 'the owner');
        let configured = false;
        const lookup = spyOn(userModule, 'getOrgOwner').mockImplementation(async () => (configured ? owner : null));
        const setting = getServerSettings().onboarding.autoAddOwnerContact;
        await updateServerSettings({ onboarding: { autoAddOwnerContact: true } });

        try {
            // No owner to consider yet — nothing is seeded and the latch must stay open.
            const { instance: contacts } = await makeContacts();
            const db = contacts.db;
            expect((await contacts.getContacts()).some((c) => c.email.includes(owner.email))).toBe(false);
            expect(ownerSeededFlag(db)).toBe(0);

            configured = true;
            await contacts.init();
            await contacts.init();

            expect((await contacts.getContacts()).filter((c) => c.email.includes(owner.email)).length).toBe(1);
            expect(ownerSeededFlag(db)).toBe(1);
        } finally {
            lookup.mockRestore();
            await updateServerSettings({ onboarding: { autoAddOwnerContact: setting } });
        }
    });
});
