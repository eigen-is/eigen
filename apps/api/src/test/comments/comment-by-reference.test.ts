import type { Mock } from 'bun:test';
import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isReference } from '@workspace/lib/types/drive-access';
import type { FileEvent } from '@workspace/lib/types/file-history';
import type { Notification } from '@workspace/lib/types/notification';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { withCommentIndex } from '../../lib/chat/comment-index';
import { updateServerSettings } from '../../lib/config/server-settings';
import { propagateAssignment } from '../../lib/drive/assignment-propagation';
import { getHome } from '../../lib/home';
import * as homeRelay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { getUserById } from '../../lib/user/user';
import { lyingReferences } from '../lying-references';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

type TestCtx = Awaited<ReturnType<typeof getTestContext>>;
let ctx: TestCtx;
let mountId: string;
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root')).id;
});

let mailSpy: Mock<typeof mailer.sendMail> | undefined;
afterEach(async () => {
    mailSpy?.mockRestore();
    mailSpy = undefined;
    await updateServerSettings({ notifications: { email: { guestOnAssign: true, userOnAssign: false } } });
});

const alice = () => ctx.alice.user;

function call(user: TestUser, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(user.sessionToken, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
    });
}

// A document of Alice's with one card's thread, shared for writing with each person named.
async function docWithCard(...people: string[]): Promise<{ docId: string; chatName: string }> {
    const doc = await drivePost<DrivePath>(alice().sessionToken, alice().id, mountId, `folder/${rootId}/create/doc`, {
        fileName: `by-reference-${crypto.randomUUID()}`,
    });
    const children = await driveGet<DrivePath[]>(alice().sessionToken, alice().id, mountId, `folder/${doc.id}`);
    const chatFolder = findOrFail(children, (c: DrivePath) => c.name === 'chat');
    const chat = await drivePost<DrivePath>(
        alice().sessionToken,
        alice().id,
        mountId,
        `folder/${chatFolder.id}/create/chat`,
        { fileName: 'card' },
    );
    if (people.length > 0) await share(doc.id, ...people);
    return { docId: doc.id, chatName: chat.name };
}

async function share(docId: string, ...people: string[]): Promise<void> {
    const add = people.map((id) => ({ id, read: true, write: true }));
    await assertJson(await call(alice(), 'PUT', `/drive/${alice().id}/${mountId}/path/${docId}/acl`, { add }));
}

function assign(docId: string, chatName: string, assignee: string | null, actor = alice()): Promise<Response> {
    return call(actor, 'PATCH', `/collab/${alice().id}/${mountId}/${docId}/comments/${chatName}/assignee`, {
        assignee,
    });
}

function setStatus(user: TestUser, docId: string, chatName: string, status: 'resolved' | 'open'): Promise<Response> {
    return call(user, 'PATCH', `/collab/${alice().id}/${mountId}/${docId}/comments/${chatName}/status`, { status });
}

async function rowOf(docId: string, chatName: string): Promise<CommentEntry> {
    const rows = await assertJson<CommentEntry[]>(
        await call(alice(), 'GET', `/collab/${alice().id}/${mountId}/${docId}/comments`),
    );
    return findOrFail(rows, (row: CommentEntry) => row.chatName === chatName);
}

// An assignee as a build from before 0.5.0 stored it, an address.
async function writeOldAssignee(docId: string, chatName: string, address: string): Promise<void> {
    const { drive } = await getHome(alice().id);
    await withCommentIndex(drive, mountId, docId, (index) => index.assign(chatName, testRef(address)));
}

// What a person heard of a card, leaving out the notice that a document was shared with them.
async function cardNoticesFor(user: TestUser): Promise<Notification[]> {
    await homeRelay.drainHomeDeliveries();
    const all = await assertJson<Notification[]>(await call(user, 'GET', `/notifications/${user.id}`));
    return all.filter((notification) => notification.type !== 'share');
}

function mailsTo(address: string): number {
    return (mailSpy?.mock.calls ?? []).filter(([mail]) => mail.to.some((to) => to.address === address)).length;
}

async function annaAndHerSuccessor(): Promise<{ oldAnna: TestUser; newAnna: () => Promise<TestUser> }> {
    const email = `anna-${crypto.randomUUID()}@test.eigen.is`;
    const oldAnna = await createTestUser(email, 'testpassword123', 'Anna Jansen');
    return {
        oldAnna,
        newAnna: async () => {
            await deleteUserCompletely(oldAnna.id, null);
            return createTestUser(email, 'testpassword123', 'Anna Bakker');
        },
    };
}

describe('New Anna gets nothing of old Anna on a card', () => {
    test("old Anna's open assignments are not new Anna's", async () => {
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const byId = await docWithCard(oldAnna.email);
        expect((await assign(byId.docId, byId.chatName, oldAnna.email)).status).toBe(200);
        const byAddress = await docWithCard();
        await writeOldAssignee(byAddress.docId, byAddress.chatName, oldAnna.email);

        const anna = await newAnna();
        await share(byId.docId, anna.email);
        await share(byAddress.docId, anna.email);
        // The old address stays as it was stored. It names a guest with that address, so it is not new Anna either.
        expect((await rowOf(byId.docId, byId.chatName)).assignee).toBe(testRef(oldAnna.id));
        expect((await rowOf(byAddress.docId, byAddress.chatName)).assignee).toBe(testRef(oldAnna.email));
        const newAnnaCaller = { id: anna.id, email: anna.email, isGuest: false, teamIds: [] };
        for (const { docId, chatName } of [byId, byAddress]) {
            const { assignee } = await rowOf(docId, chatName);
            expect(assignee && isReference(assignee, newAnnaCaller)).toBe(false);
        }
    });

    test('assigning new Anna on a card that holds old Anna by address is a change, and tells new Anna', async () => {
        await updateServerSettings({ notifications: { email: { userOnAssign: true } } });
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const card = await docWithCard();
        await writeOldAssignee(card.docId, card.chatName, oldAnna.email);
        const anna = await newAnna();
        await share(card.docId, anna.email);

        mailSpy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        expect((await assign(card.docId, card.chatName, anna.id)).status).toBe(200);
        expect((await rowOf(card.docId, card.chatName)).assignee).toBe(testRef(anna.id));
        expect(mailsTo(anna.email)).toBe(1);
        expect((await cardNoticesFor(anna)).map((n) => n.type)).toEqual(['assigned']);
    });
});

describe('An assignee is stored by reference', () => {
    test("a member is stored by id, given by id or by address, and mailed at today's address", async () => {
        await updateServerSettings({ notifications: { email: { userOnAssign: true } } });
        const member = await createTestUser(`member-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Mo');
        const first = await docWithCard(member.email);
        const second = await docWithCard(member.email);

        mailSpy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        expect((await assign(first.docId, first.chatName, member.email.toUpperCase())).status).toBe(200);
        expect((await assign(second.docId, second.chatName, member.id)).status).toBe(200);
        expect((await rowOf(first.docId, first.chatName)).assignee).toBe(testRef(member.id));
        expect((await rowOf(second.docId, second.chatName)).assignee).toBe(testRef(member.id));
        expect(mailsTo(member.email)).toBe(2);
    });

    test("a guest is stored by address, given by address, and never by the guest's account id", async () => {
        const guest = await createTestGuest('Assigned Guest');
        const card = await docWithCard(guest.email);

        mailSpy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        expect((await assign(card.docId, card.chatName, guest.email)).status).toBe(200);
        expect((await rowOf(card.docId, card.chatName)).assignee).toBe(testRef(guest.email));
        expect(mailsTo(guest.email)).toBe(1);
        expect((await assign(card.docId, card.chatName, guest.id)).status).toBe(400);
        expect((await rowOf(card.docId, card.chatName)).assignee).toBe(testRef(guest.email));
    });

    test('the stored assignee is kept as it is when picked again, a former member included', async () => {
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const card = await docWithCard(oldAnna.email);
        expect((await assign(card.docId, card.chatName, oldAnna.id)).status).toBe(200);
        await newAnna();

        const res = await call(
            alice(),
            'PATCH',
            `/collab/${alice().id}/${mountId}/${card.docId}/comments/${card.chatName}/assignee`,
            { assignee: oldAnna.id, title: 'Renamed' },
        );
        expect(res.status).toBe(200);
        expect(await rowOf(card.docId, card.chatName)).toMatchObject({ assignee: oldAnna.id, title: 'Renamed' });
    });

    test('an assignment that lands during the checks of the same assignment is recorded once', async () => {
        const card = await docWithCard(ctx.bob.user.email);
        const { drive } = await getHome(alice().id);
        const original = drive.getEffectiveMembers.bind(drive);
        const members = spyOn(drive, 'getEffectiveMembers');
        members.mockImplementationOnce(async (...args) => {
            expect((await assign(card.docId, card.chatName, ctx.bob.user.id)).status).toBe(200);
            return original(...args);
        });
        try {
            expect((await assign(card.docId, card.chatName, ctx.bob.user.id)).status).toBe(200);
        } finally {
            members.mockRestore();
        }

        const history = await assertJson<FileEvent[]>(
            await call(alice(), 'GET', `/drive/${alice().id}/${mountId}/path/${card.docId}/history`),
        );
        expect(history.filter((event) => event.eventType === 'assigned').length).toBe(1);
        expect((await rowOf(card.docId, card.chatName)).assignee).toBe(testRef(ctx.bob.user.id));
    });

    test('no mail and no bell go to a former member or to an address on our own domain', async () => {
        await updateServerSettings({ notifications: { email: { userOnAssign: true, guestOnAssign: true } } });
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const card = await docWithCard();
        const anna = await newAnna();
        const { drive } = await getHome(alice().id);
        const { path } = await drive.resolveFile(mountId, card.docId);
        const actor = await getUserById(alice().id);
        if (!actor) throw new Error('alice has no account');

        mailSpy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        const relay = spyOn(homeRelay, 'pushToHomes');
        try {
            await propagateAssignment(path, card.chatName, testRef(oldAnna.id), actor, 'Old');
            await propagateAssignment(path, card.chatName, testRef(anna.email), actor, 'Old');
            expect(mailSpy.mock.calls).toEqual([]);
            expect(relay.mock.calls).toEqual([]);
        } finally {
            relay.mockRestore();
        }
    });
});

describe('The assign route refuses a lying reference', () => {
    test('each lie is refused by the check it fails, and nothing changes', async () => {
        const card = await docWithCard(ctx.bob.user.email);
        expect((await assign(card.docId, card.chatName, ctx.bob.user.id)).status).toBe(200);

        const notAMember = 'Assignee is not a member of this document';
        const refusals: Record<string, string> = {
            "a guest's account id": PERSON_REFUSALS.noAccount,
            "a former member's id": PERSON_REFUSALS.noAccount,
            'an id nobody has': PERSON_REFUSALS.noAccount,
            "a member's address": notAMember,
            'a team id': PERSON_REFUSALS.notAllowedHere,
            'an own-domain address with no member': PERSON_REFUSALS.noAccountYet,
            'a member who cannot reach the document': notAMember,
            'their address': notAMember,
        };
        const lies = [
            ...(await lyingReferences()),
            { what: 'a member who cannot reach the document', value: ctx.charlie.user.id },
            { what: 'their address', value: ctx.charlie.user.email },
        ];
        for (const lie of lies) {
            const res = await assign(card.docId, card.chatName, lie.value);
            const refusal = { what: lie.what, status: res.status, message: await res.text() };
            expect(refusal).toEqual({ what: lie.what, status: 400, message: refusals[lie.what] });
        }
        expect((await rowOf(card.docId, card.chatName)).assignee).toBe(testRef(ctx.bob.user.id));
    });
});

describe('A writer stores who acted by reference', () => {
    test("a member's resolve and reply store the member's id", async () => {
        const card = await docWithCard();
        const { drive } = await getHome(alice().id);
        const thread = await drive.getChildByName(mountId, (await chatFolderOf(card.docId)).id, card.chatName);
        if (!thread) throw new Error('the card has no thread');

        await assertJson(
            await call(alice(), 'POST', `/chat/${alice().id}/${mountId}/${thread.id}/messages`, { content: 'hi' }),
        );
        expect((await setStatus(alice(), card.docId, card.chatName, 'resolved')).status).toBe(200);
        expect(await rowOf(card.docId, card.chatName)).toMatchObject({
            resolvedBy: alice().id,
            lastAuthor: alice().id,
        });
    });

    test("a guest's resolve and reply store the guest's address, never the account id", async () => {
        const guest = await createTestGuest('Writing Guest');
        const card = await docWithCard(guest.email);
        const thread = findOrFail(
            await driveGet<DrivePath[]>(
                guest.sessionToken,
                alice().id,
                mountId,
                `folder/${(await chatFolderOf(card.docId)).id}`,
            ),
            (c: DrivePath) => c.name === card.chatName,
        );

        await assertJson(
            await call(guest, 'POST', `/chat/${alice().id}/${mountId}/${thread.id}/messages`, { content: 'hi' }),
        );
        expect((await setStatus(guest, card.docId, card.chatName, 'resolved')).status).toBe(200);
        expect(await rowOf(card.docId, card.chatName)).toMatchObject({
            resolvedBy: guest.email,
            lastAuthor: guest.email,
        });
    });
});

async function chatFolderOf(docId: string): Promise<DrivePath> {
    const children = await driveGet<DrivePath[]>(alice().sessionToken, alice().id, mountId, `folder/${docId}`);
    return findOrFail(children, (c: DrivePath) => c.name === 'chat');
}
