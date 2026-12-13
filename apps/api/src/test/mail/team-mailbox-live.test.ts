// A team mailbox changes live in its members' tabs. A team has no event stream, so each change goes to the streams of
// the members whose Home is loaded, once, in the order the changes were made, and names the team. An event row holds
// the sender and the subject, so nobody outside the team hears one, a member who left included.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { MAILBOX_ARCHIVE, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary } from '@workspace/lib/types/mail';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import type { SSEvent, SSEventMail } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { getServerConfig } from '../../lib/config/server-config';
import { evictHome, getTeamHome } from '../../lib/home';
import { atHome } from '../../lib/home/get-home';
import type { Mail } from '../../lib/mail/mail-domain';
import { MAX_ROW_EVENTS } from '../../lib/mail/sse-events';
import * as mailer from '../../lib/mailer/mailer';
import * as references from '../../lib/user/references';
import {
    deleteMessages,
    fileUntilIndexed,
    makeEml,
    moveMessages,
    setMessageFlags,
    WATCHER_TEST_TIMEOUT_MS,
} from '../mail-test-helpers';
import type { SSECollector, TestContext, TestUser } from '../setup';
import {
    addMember,
    authedRequest,
    call,
    collectSSE,
    createTeam,
    createTestGuest,
    createTestUser,
    getTestContext,
    present,
    putDraft,
} from '../setup';

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
const freshUser = (name: string) => createTestUser(fresh(name.toLowerCase()), 'testpassword123', name);

let ctx: TestContext;
let orgId: string;
// Alice owns the server and is in no team here.
let actor: TestUser;
let colleague: TestUser;
let teamId: string;
let ownerId: string;
let mail: Mail;

async function makeTeam(members: TestUser[]): Promise<string> {
    const id = await createTeam(ctx, orgId, `Live ${crypto.randomUUID().slice(0, 8)}`);
    for (const user of members) await addMember(ctx, id, user.id);
    const body: TeamAddress = { address: fresh('live'), mailbox: true, internalOnly: false };
    expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(id)}/address`, body)).status).toBe(200);
    return id;
}

beforeAll(async () => {
    ctx = await getTestContext();
    orgId = getServerConfig()?.orgId ?? '';
    await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
    [actor, colleague] = [await freshUser('Actor'), await freshUser('Colleague')];
    teamId = await makeTeam([actor, colleague]);
    ownerId = teamOwnerId(teamId);
    mail = (await getTeamHome(ownerId)).mail;
});

const deliver = (subject: string) => mail.mailboxDeliver(Buffer.from(makeEml(subject)));

const isMail = (event: SSEvent): event is SSEventMail => event.type.startsWith('mail:');

function mailEvents(tab: SSECollector): SSEventMail[] {
    return tab.events.filter(isMail);
}

// Runs the change with a tab open for each user. The last change is a delivery, so every tab that hears the team has
// heard all before it, and a tab that hears nothing had its chance.
async function heardBy(users: TestUser[], change: () => Promise<unknown>): Promise<SSEventMail[][]> {
    const witness = await collectSSE(colleague.id);
    const tabs = await Promise.all(users.map((user) => collectSSE(user.id)));
    try {
        await change();
        const last = await deliver('The last change');
        const isLast = (event: SSEvent) => 'email' in event && event.email.id === last;
        await witness.next(isLast);
        return tabs.map((tab) => mailEvents(tab).filter((event) => !isLast(event)));
    } finally {
        for (const tab of [witness, ...tabs]) tab.stop();
    }
}

const rowOf = (id: string): EmailSummary => present(mail.messageGetSummary(id), `a row for ${id}`);

describe("A team mailbox's change", () => {
    test('reaches each member once with its row and the team it belongs to, the one who made it too', async () => {
        const id = await deliver('Read by one');
        const heard = await heardBy([actor, colleague], () =>
            setMessageFlags(actor.sessionToken, ownerId, [id], { read: true }),
        );
        const event = { type: SSEventType.MAIL_FLAGS_CHANGED, ownerId, email: rowOf(id) };
        expect(heard).toEqual([[event], [event]]);
    });

    test('of arriving mail, a move, a delete, a draft and a send each reach a member', async () => {
        const send = spyOn(mailer, 'trySendMail').mockResolvedValue({ sent: true, refused: [] });
        try {
            let arrived = '';
            let draft = '';
            const [heard] = await heardBy([colleague], async () => {
                arrived = await deliver('Arrives');
                await moveMessages(actor.sessionToken, ownerId, [arrived], MAILBOX_ARCHIVE);
                await deleteMessages(actor.sessionToken, ownerId, [arrived]);
                draft = (await putDraft(actor.sessionToken, ownerId, { subject: 'An answer' })).id;
                const to = { value: [{ address: 'customer@external.com', name: '' }], text: 'customer@external.com' };
                const body = { mail: { id: draft, subject: 'An answer', text: 'Hi.', to } };
                expect((await call(actor, 'POST', `/mail/${ownerId}/message/send`, body)).status).toBe(200);
            });
            expect(
                heard.map((event) => [
                    event.type,
                    'email' in event ? event.email.id : 'messageId' in event && event.messageId,
                ]),
            ).toEqual([
                [SSEventType.MAIL_RECEIVED, arrived],
                [SSEventType.MAIL_MOVED, arrived],
                [SSEventType.MAIL_DELETED, arrived],
                [SSEventType.MAIL_DRAFT_UPDATED, draft],
                [SSEventType.MAIL_DRAFT_UPDATED, draft],
                [SSEventType.MAIL_MOVED, draft],
                [SSEventType.MAIL_SENT, draft],
            ]);
            expect(heard.map((event) => event.ownerId)).toEqual(heard.map(() => ownerId));
        } finally {
            send.mockRestore();
        }
    });

    test('looks the loaded members up once for a batch, and opens no Home', async () => {
        const away = await freshUser('Away');
        await addMember(ctx, teamId, away.id);
        await evictHome(away.id);
        const ids = [await deliver('One'), await deliver('Two'), await deliver('Three')];
        const tab = await collectSSE(colleague.id);
        const lookups = spyOn(references, 'accountsAmong');
        try {
            await mail.messagesSetFlags(ids, { flagged: true });
            await tab.next((event) => 'email' in event && event.email.id === ids[2] && event.email.isFlagged);
            expect(lookups).toHaveBeenCalledTimes(1);
            expect(atHome(away.id)).toBe(false);
        } finally {
            lookups.mockRestore();
            tab.stop();
        }
    });

    test('lands although the members cannot be read', async () => {
        const id = await deliver('Told to nobody');
        const lookups = spyOn(references, 'accountsAmong').mockRejectedValue(new Error('members read failed'));
        const logged = spyOn(console, 'error');
        const failure = new Promise<void>((resolve) => logged.mockImplementation(() => resolve()));
        try {
            expect(await mail.messagesSetFlags([id], { read: true })).toEqual({ failed: [] });
            expect(rowOf(id).isRead).toBe(true);
            await failure;
        } finally {
            lookups.mockRestore();
            logged.mockRestore();
        }
    });

    // Each lookup is a promise of its own, so an older change whose lookup ends later would put the old row back.
    test('many times over on one message reaches a member in the order it was made', async () => {
        const id = await deliver('Read and unread');
        const reads = Array.from({ length: 200 }, (_, i) => i % 2 === 0);
        const [heard] = await heardBy([colleague], () =>
            Promise.all(reads.map((read) => mail.messagesSetFlags([id], { read }))),
        );
        expect(heard.map((event) => 'email' in event && event.email.isRead)).toEqual(reads);
    });
});

describe("A team mailbox's events", () => {
    test('stay from a member who left, a guest and an org admin outside the team', async () => {
        const leaver = await freshUser('Leaver');
        await addMember(ctx, teamId, leaver.id);
        const id = await deliver('Between us');
        const [before] = await heardBy([leaver], () => mail.messagesSetFlags([id], { read: true }));
        expect(before).toHaveLength(1);

        const guest = await createTestGuest('Live Guest');
        const heard = await heardBy([leaver, guest, ctx.alice.user], async () => {
            const removal = { teamId, userId: leaver.id };
            const removed = await call(ctx.alice.user, 'POST', '/auth/organization/remove-team-member', removal);
            expect(removed.status).toBe(200);
            await mail.messagesSetFlags([id], { read: false });
            await mail.messagesMove([id], MAILBOX_ARCHIVE);
            await mail.messagesDelete([id]);
        });
        expect(heard).toEqual([[], [], []]);
    });
});

describe('A batch', () => {
    test('up to the limit sends a row per message, and one past it a single event that names the team alone', async () => {
        const ids: string[] = [];
        for (let i = 0; i <= MAX_ROW_EVENTS; i++) ids.push(await deliver(`Batch ${i}`));
        const atLimit = ids.slice(1);
        const [rows] = await heardBy([colleague], () => mail.messagesSetFlags(atLimit, { read: true }));
        expect(rows.map((event) => event.type)).toEqual(atLimit.map(() => SSEventType.MAIL_FLAGS_CHANGED));

        const one = [{ type: SSEventType.MAIL_ACCOUNT_CHANGED, ownerId }];
        const changes = [
            () => mail.messagesSetFlags(ids, { flagged: true }),
            () => mail.messagesMove(ids, MAILBOX_ARCHIVE),
            () => mail.messagesDelete(ids),
        ];
        for (const change of changes) expect(await heardBy([colleague], change)).toEqual([one]);
    });
});

test(
    'a message another program writes into the Maildir reaches a member, once a member listed the mailboxes',
    async () => {
        const member = await freshUser('Watcher');
        const owner = teamOwnerId(await makeTeam([member]));
        const tab = await collectSSE(member.id);
        try {
            const listed = await authedRequest(member.sessionToken, `/mail/${owner}/mailboxes`);
            expect(listed.status).toBe(200);
            // The listing itself syncs each folder once and may index the first file. Only the watcher hears the second.
            await fileUntilIndexed(tab, owner, MAILBOX_INBOX);
            await fileUntilIndexed(tab, owner, MAILBOX_INBOX);
            expect(mailEvents(tab).map((event) => event.ownerId)).toContain(owner);
        } finally {
            tab.stop();
        }
    },
    WATCHER_TEST_TIMEOUT_MS,
);
