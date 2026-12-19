import type { Mock } from 'bun:test';
import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { accessRequestTag } from '@workspace/lib/notification/tags';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveAccessCheckResult } from '@workspace/lib/types/drive-access';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { Notification } from '@workspace/lib/types/notification';
import { parseReference, teamOwnerId } from '@workspace/lib/types/owner';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getReaderAccess } from '../../lib/drive';
import { propagateSharedPathChange } from '../../lib/drive/acl-propagation';
import { getHome } from '../../lib/home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { grantAccessForReferences } from '../../lib/mail/access-grants';
import * as mailer from '../../lib/mailer/mailer';
import type { Mount } from '../../lib/mount';
import { reconcileShares } from '../../lib/share';
import { getEigenDb } from '../../lib/share/db';
import { getEntriesForTarget } from '../../lib/share/registry';
import { shareRegistry } from '../../lib/share/schema';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { getUserById } from '../../lib/user/user';
import { lyingReferences } from '../lying-references';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    bulkFailures,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    driveTrash,
    firstMountId,
    getTestContext,
} from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

let ctx: TestContext;
let mountId: string;
let rootId: string;

const NO_ACCOUNT_YET = 'No account with this address yet. Ask an admin to create it, or share with a team.';

beforeAll(async () => {
    ctx = await getTestContext();
    mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root')).id;
});

let mailSpy: Mock<typeof mailer.sendMail> | undefined;
afterEach(async () => {
    mailSpy?.mockRestore();
    mailSpy = undefined;
    await updateServerSettings({ notifications: { email: { userOnAclAdd: false, guestOnAclAdd: true } } });
});

function catchMail(): { to: () => string[] } {
    mailSpy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    mailSpy.mockClear();
    return { to: () => (mailSpy?.mock.calls ?? []).flatMap((call) => call[0].to.map((t) => t.address)) };
}

async function createDoc(): Promise<DrivePath> {
    return drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/doc`,
        {
            fileName: `by-reference-${crypto.randomUUID()}`,
        },
    );
}

function putAcl(pathId: string, body: object, token = ctx.alice.user.sessionToken): Promise<Response> {
    return authedRequest(token, `/drive/${ctx.alice.user.id}/${mountId}/path/${pathId}/acl`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function aliceMount(): Promise<Mount> {
    return findOrFail((await getHome(ctx.alice.user.id)).drive.getMounts(), (mount) => mount.id === mountId);
}

// Widened to strings, so an id can be compared with a user's.
async function aclOf(pathId: string): Promise<{ id: string; read: boolean; write: boolean }[] | null> {
    return (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${pathId}`)).acl;
}

async function canRead(user: TestUser, pathId: string): Promise<boolean> {
    const res = await authedRequest(
        user.sessionToken,
        `/drive/${ctx.alice.user.id}/${mountId}/path/${pathId}/permissions`,
    );
    return (await assertJson<{ canRead: boolean }>(res)).canRead;
}

async function sharedWithMe(user: TestUser): Promise<string[]> {
    const res = await authedRequest(user.sessionToken, `/drive/${user.id}/shared/with-me`);
    return (await assertJson<DrivePath[]>(res)).map((path) => path.id);
}

// Old Anna, deleted, and new Anna, a new account at her address.
async function annaAndHerSuccessor(): Promise<{ oldAnna: TestUser; newAnna: () => Promise<TestUser> }> {
    const email = `anna-${crypto.randomUUID()}@test.eigen.is`;
    const oldAnna = await createTestUser(email, 'testpassword123', 'Anna Jansen');
    return {
        oldAnna,
        newAnna: async () => {
            await deleteUserCompletely(oldAnna.id);
            return createTestUser(email, 'testpassword123', 'Anna Bakker');
        },
    };
}

describe('A share entry names its person by reference', () => {
    test('a typed address of a member is stored as their id, and an outside address as itself', async () => {
        const doc = await createDoc();
        const outsider = `jan-${crypto.randomUUID()}@other.org`;
        await assertJson(
            await putAcl(doc.id, {
                add: [
                    { id: ctx.bob.user.email.toUpperCase(), read: true, write: false },
                    { id: outsider, read: true, write: false },
                ],
            }),
        );
        expect(await aclOf(doc.id)).toEqual([
            { id: ctx.bob.user.id, read: true, write: false },
            { id: outsider, read: true, write: false },
        ]);
        expect(await canRead(ctx.bob.user, doc.id)).toBe(true);
    });

    test('a member matches only by id: an entry with their own address gives them nothing', async () => {
        const doc = await createDoc();
        await (await aliceMount()).updatePath(doc.id, {
            acl: [{ id: testRef(ctx.charlie.user.email), read: true, write: true }],
        });
        expect(await canRead(ctx.charlie.user, doc.id)).toBe(false);
    });

    test('a guest matches only by address: an entry with their account id gives them nothing', async () => {
        const doc = await createDoc();
        const guest = await createTestGuest('Id Guest');
        const mount = await aliceMount();
        await mount.updatePath(doc.id, {
            acl: [{ id: testRef(guest.id), read: true, write: true }],
        });
        expect(await canRead(guest, doc.id)).toBe(false);

        await mount.updatePath(doc.id, {
            acl: [{ id: testRef(guest.email), read: true, write: false }],
        });
        expect(await canRead(guest, doc.id)).toBe(true);
    });

    test('a typed own-domain address with no member is refused with what to do', async () => {
        const doc = await createDoc();
        const res = await putAcl(doc.id, {
            add: [{ id: `nobody-${crypto.randomUUID()}@test.eigen.is`, read: true, write: false }],
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain(NO_ACCOUNT_YET);
        expect(await aclOf(doc.id)).toBeNull();
    });

    test("a typed address of someone listed by id is refused, so it can't change their rights", async () => {
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id: ctx.bob.user.id, read: true, write: false }] }));
        const res = await putAcl(doc.id, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain(PERSON_REFUSALS.alreadyHasAccess);
        expect(await aclOf(doc.id)).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);

        await assertJson(await putAcl(doc.id, { add: [{ id: ctx.bob.user.id, read: true, write: true }] }));
        expect(await aclOf(doc.id)).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
    });

    test('the add route refuses each lying reference', async () => {
        const doc = await createDoc();
        const lies = (await lyingReferences()).filter(
            (lie) => !lie.memberAddress && parseReference(lie.value)?.kind !== 'team',
        );
        expect(lies.length).toBeGreaterThan(3);
        for (const lie of lies) {
            const res = await putAcl(doc.id, { add: [{ id: lie.value, read: true, write: false }] });
            expect({ lie: lie.what, status: res.status }).toEqual({ lie: lie.what, status: 400 });
        }
        expect(await aclOf(doc.id)).toBeNull();
    });

    test("a share with a guest stores the guest's address, never their account id", async () => {
        const doc = await createDoc();
        const guest = await createTestGuest('Share Guest');
        await assertJson(await putAcl(doc.id, { add: [{ id: guest.email, read: true, write: false }] }));
        expect(await aclOf(doc.id)).toEqual([{ id: guest.email, read: true, write: false }]);
    });

    test('a remove matches only the stored reference: an address or an absent id removes nothing', async () => {
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id: ctx.bob.user.id, read: true, write: false }] }));
        await assertJson(await putAcl(doc.id, { remove: [ctx.bob.user.email, ctx.charlie.user.id] }));
        expect(await aclOf(doc.id)).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
    });

    test('a remove of a value that is no reference at all is refused', async () => {
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id: ctx.bob.user.id, read: true, write: false }] }));
        const res = await putAcl(doc.id, { remove: ['not a reference'] });
        expect(res.status).toBe(400);
        expect(await aclOf(doc.id)).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
    });

    test('a member leaves a share by their id, and a guest by their address', async () => {
        const doc = await createDoc();
        const guest = await createTestGuest('Leaving Guest');
        await assertJson(
            await putAcl(doc.id, {
                add: [
                    { id: ctx.bob.user.id, read: true, write: false },
                    { id: guest.email, read: true, write: false },
                ],
            }),
        );
        for (const leaver of [ctx.bob.user, guest]) {
            const res = await driveTrash(leaver.sessionToken, ctx.alice.user.id, mountId, [doc.id]);
            expect(await bulkFailures(res)).toEqual([]);
        }
        const doc2 = await driveGet<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `path/${doc.id}`,
        );
        expect(doc2.trashedAt).toBeNull();
        expect(doc2.acl).toBeNull();
    });

    test("effective members answer references, and my teams add today's address", async () => {
        const doc = await createDoc();
        const outsider = `eff-${crypto.randomUUID()}@other.org`;
        await assertJson(
            await putAcl(doc.id, {
                add: [
                    { id: ctx.bob.user.id, read: true, write: false },
                    { id: outsider, read: true, write: true },
                ],
            }),
        );
        const members = await assertJson<{ ref: string; read: boolean; write: boolean }[]>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/path/${doc.id}/effective-members`,
            ),
        );
        expect(members).toContainEqual({ ref: ctx.bob.user.id, read: true, write: false });
        expect(members).toContainEqual({ ref: outsider, read: true, write: true });
        expect(members).toContainEqual({ ref: ctx.alice.user.id, read: true, write: true });

        const teams = await assertJson<{ id: string; members: { ref: string; email: string; name: string }[] }[]>(
            await authedRequest(ctx.alice.user.sessionToken, `/home/${ctx.alice.user.id}/my-teams`),
        );
        const everyone = findOrFail(teams, (team) => team.id === getPublicConfig().defaultTeamId);
        expect(everyone.members).toContainEqual({
            ref: ctx.bob.user.id,
            email: ctx.bob.user.email,
            name: ctx.bob.user.name,
        });
    });

    test('a share with a team writes a registry row with the team id in its true case', async () => {
        const doc = await createDoc();
        const defaultTeamId = getPublicConfig().defaultTeamId;
        if (!defaultTeamId) throw new Error('setup made no default team');
        const team = teamOwnerId(defaultTeamId);
        await assertJson(await putAcl(doc.id, { add: [{ id: team, read: true, write: false }] }));
        expect(team).not.toBe(team.toLowerCase());
        const rows = (await getEigenDb()).select().from(shareRegistry).all();
        expect(rows).toContainEqual({ fromUserId: ctx.alice.user.id, targetIdentifier: team });
        expect(await getEntriesForTarget(team)).toContain(ctx.alice.user.id);
    });
});

describe('Old Anna, new Anna', () => {
    test('new Anna matches no share, gets no share mail and no Shared with me row', async () => {
        await updateServerSettings({ notifications: { email: { userOnAclAdd: true } } });
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id: oldAnna.email, read: true, write: false }] }));
        expect(await aclOf(doc.id)).toEqual([{ id: oldAnna.id, read: true, write: false }]);

        const anna = await newAnna();
        expect(anna.id).not.toBe(oldAnna.id);
        const mail = catchMail();
        // A later change of the share is pushed to everyone the list names again, and mails whoever it adds.
        await assertJson(await putAcl(doc.id, { add: [{ id: ctx.charlie.user.id, read: true, write: false }] }));
        await drainHomeDeliveries();

        expect(await canRead(anna, doc.id)).toBe(false);
        expect(await sharedWithMe(anna)).not.toContain(doc.id);
        expect(mail.to()).toEqual([ctx.charlie.user.email]);
        const home = await getHome(ctx.alice.user.id);
        const annaRow = await getUserById(anna.id);
        if (!annaRow) throw new Error('new Anna has no row');
        expect((await home.drive.getAllSharedWith(annaRow)).map((path) => path.id)).not.toContain(doc.id);
    });

    test("removing old Anna by her stored id leaves new Anna's entry, and her old address removes nothing", async () => {
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id: oldAnna.email, read: true, write: false }] }));
        const anna = await newAnna();
        await assertJson(await putAcl(doc.id, { add: [{ id: anna.email, read: true, write: true }] }));
        expect(await aclOf(doc.id)).toEqual([
            { id: oldAnna.id, read: true, write: false },
            { id: anna.id, read: true, write: true },
        ]);

        // Old Anna's entry is kept as it is when its rights change, though her id is no member's any more.
        await assertJson(await putAcl(doc.id, { add: [{ id: oldAnna.id, read: true, write: true }] }));
        await assertJson(await putAcl(doc.id, { remove: [oldAnna.email] }));
        expect(await aclOf(doc.id)).toEqual([
            { id: oldAnna.id, read: true, write: true },
            { id: anna.id, read: true, write: true },
        ]);

        await assertJson(await putAcl(doc.id, { remove: [oldAnna.id] }));
        expect(await aclOf(doc.id)).toEqual([{ id: anna.id, read: true, write: true }]);
    });

    test('an access request from old Anna names her id and cannot be approved', async () => {
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const doc = await createDoc();
        const res = await authedRequest(
            oldAnna.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/path/${doc.id}/request-access`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
        );
        expect(res.status).toBe(200);
        const tag = accessRequestTag({ ownerId: ctx.alice.user.id, mountId, pathId: doc.id }, testRef(oldAnna.id));
        const home = await getHome(ctx.alice.user.id);
        await eventually(
            async () => home.notifications.list().find((n: Notification) => n.tag === tag),
            'the access request',
        );

        await newAnna();
        const approval = await putAcl(doc.id, { add: [{ id: oldAnna.id, read: true, write: false }] });
        expect(approval.status).toBe(400);
        expect(await aclOf(doc.id)).toBeNull();
    });

    test("a share entry still holding old Anna's address mails nobody and matches nobody", async () => {
        await updateServerSettings({ notifications: { email: { userOnAclAdd: true, guestOnAclAdd: true } } });
        const { newAnna } = await annaAndHerSuccessor();
        const anna = await newAnna();
        const doc = await createDoc();
        const entry = { id: testRef(anna.email), read: true, write: false };
        const path = await (await aliceMount()).updatePath(doc.id, { acl: [entry] });

        const mail = catchMail();
        await propagateSharedPathChange(path, null, [entry], await getUserById(ctx.alice.user.id));
        await drainHomeDeliveries();

        expect(mail.to()).toEqual([]);
        expect(await canRead(anna, doc.id)).toBe(false);
        expect(await sharedWithMe(anna)).not.toContain(doc.id);
    });
});

describe('Email collaborators', () => {
    test("mails each person at today's address, and nobody for a former member or an own-domain address", async () => {
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const doc = await createDoc();
        await assertJson(
            await putAcl(doc.id, {
                add: [
                    { id: oldAnna.email, read: true, write: false },
                    { id: ctx.bob.user.email, read: true, write: false },
                    { id: 'jan@other.example', read: true, write: false },
                ],
            }),
        );
        const anna = await newAnna();
        const mount = await aliceMount();
        const acl = (await aclOf(doc.id)) ?? [];
        await mount.updatePath(doc.id, {
            acl: [
                ...acl.map((entry) => ({ ...entry, id: testRef(entry.id) })),
                { id: testRef(anna.email), read: true, write: false },
            ],
        });

        const mail = catchMail();
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/path/${doc.id}/email-collaborators`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: 'have a look', sendCopyToSelf: false }),
            },
        );
        expect(await assertJson(res)).toEqual({ failedRecipients: [] });
        expect(mail.to().sort()).toEqual([ctx.bob.user.email, 'jan@other.example']);
    });
});

describe('A guest who is cleaned up and returns', () => {
    test('sees in Shared with me what was shared while her account existed', async () => {
        const guest = await createTestGuest('Returning Guest');
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id: guest.email, read: true, write: false }] }));
        expect(await getEntriesForTarget(guest.email)).toContain(ctx.alice.user.id);

        await deleteUserCompletely(guest.id);
        const back = await createGuestUser(guest.email);
        await reconcileShares(back);
        await drainHomeDeliveries();

        const home = await getHome(back.id);
        expect((await home.drive.getSharedPathsWithMe()).map((path) => path.id)).toContain(doc.id);
    });
});

describe('A mail with a Drive link is a border', () => {
    test('a colleague gets an id entry, an outsider an email entry, an own-domain address with no account none', async () => {
        const doc = await createDoc();
        const outsider = `mail-${crypto.randomUUID()}@other.org`;
        const nobody = `mail-nobody-${crypto.randomUUID()}@test.eigen.is`;
        const recipients = [ctx.bob.user.email, outsider, nobody];

        const check = await assertJson<DriveAccessCheckResult>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/path/${doc.id}/access-check`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ emails: recipients }),
                },
            ),
        );
        expect(check.recipients.map((r) => [r.email, r.ref])).toEqual([
            [ctx.bob.user.email, ctx.bob.user.id],
            [outsider, outsider],
            [nobody, null],
        ]);

        const reference: AttachmentReference = {
            type: 'reference',
            ownerId: ctx.alice.user.id,
            mountId,
            id: doc.id,
            name: doc.name,
            driveType: 'doc',
            mimeType: doc.mimeType,
        };
        const alice = await getUserById(ctx.alice.user.id);
        if (!alice) throw new Error('Alice has no row');
        await grantAccessForReferences(alice, [reference], [doc.id], recipients);
        expect(await aclOf(doc.id)).toEqual([
            { id: ctx.bob.user.id, read: true, write: false },
            { id: outsider, read: true, write: false },
        ]);
    });
});

describe('An outside address in two spellings', () => {
    test('is one share, shown readable, and removing it removes the access', async () => {
        const doc = await createDoc();
        const local = `zoe-${crypto.randomUUID()}`;
        const readable = `${local}@münchen.de`;
        for (const id of [`${local}@xn--mnchen-3ya.de`, readable]) {
            await assertJson(await putAcl(doc.id, { add: [{ id, read: true, write: false }] }));
        }
        expect(await aclOf(doc.id)).toEqual([{ id: readable, read: true, write: false }]);
        const rows = (await getEigenDb()).select().from(shareRegistry).all();
        expect(rows.map((row) => row.targetIdentifier).filter((target) => target.startsWith(`${local}@`))).toEqual([
            testRef(readable),
        ]);

        const guest = await createGuestUser(readable);
        const access = async () => (await getReaderAccess(ctx.alice.user.id, mountId, doc.id, guest)).canRead;
        expect(await access()).toBe(true);
        await assertJson(await putAcl(doc.id, { remove: [readable] }));
        expect(await access()).toBe(false);
    });
});

describe('A mail with a link that its sender may read but not share', () => {
    test('goes to the sender themselves, in another spelling of their address', async () => {
        await updateServerConfig({ memberDomains: { 'xn--kln-sna.example': true } });
        const local = `lea-${crypto.randomUUID()}`;
        const { id } = await createTestUser(`${local}@xn--kln-sna.example`, 'testpassword123', 'Lea Huber');
        const lea = await getUserById(id);
        if (!lea) throw new Error('Lea has no row');
        const doc = await createDoc();
        await assertJson(await putAcl(doc.id, { add: [{ id, read: true, write: false }] }));
        const reference: AttachmentReference = {
            type: 'reference',
            ownerId: ctx.alice.user.id,
            mountId,
            id: doc.id,
            name: doc.name,
            driveType: 'doc',
            mimeType: doc.mimeType,
        };
        await grantAccessForReferences(lea, [reference], [doc.id], [`${local.toUpperCase()}@köln.example`]);
        expect(await aclOf(doc.id)).toEqual([{ id, read: true, write: false }]);
    });
});
