// Every mail event but a delete carries the message's list row as it is after the change, so an open tab patches its
// lists instead of fetching every loaded page again: a move with the new mailbox, a flag change with the new flags,
// arrived mail, a saved draft and a sent message, and a change a sync finds on disk. The row is the one the list route
// answers, preview cut included. A delete names the message and the mailbox it left, and nothing more.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { MAILBOX_ARCHIVE, MAILBOX_DRAFTS, MAILBOX_INBOX, MAILBOX_SENT } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary, MailboxPage } from '@workspace/lib/types/mail';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { getHome } from '../../lib/home';
import * as mailer from '../../lib/mailer/mailer';
import {
    boxDir,
    deleteMessages,
    makeEml,
    moveMessages,
    seedMaildirFile,
    seedMaildirFolder,
    setMessageFlags,
} from '../mail-test-helpers';
import type { SSECollector, TestUser } from '../setup';
import { app, assertRevivedJson, authedRequest, collectSSE, createTestUser, ensureServer } from '../setup';

let user: TestUser;

beforeAll(async () => {
    await ensureServer();
    user = await createTestUser(`events-${Date.now()}@test.eigen.is`, 'testpassword123', 'Mail Events');
});

async function deliver(subject: string, body = subject): Promise<string> {
    const eml = ['From: sender@external.com', `To: ${user.email}`, `Subject: ${subject}`, '', body].join('\r\n');
    const res = await app.handle(
        new Request(`http://localhost/mail/deliver/${user.email}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(eml),
        }),
    );
    expect(res.status).toBe(200);
    return res.text();
}

async function listed(mailbox: string, id: string): Promise<EmailSummary | undefined> {
    const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${mailbox}?limit=500`);
    return (await assertRevivedJson<MailboxPage>(res)).emails.find((row) => row.id === id);
}

// The events of one type about the named messages, in the order they came.
function eventsOf(tab: SSECollector, type: SSEvent['type'], ids: readonly string[]) {
    return tab.events.flatMap((event) =>
        'mail' in event && event.type === type && ids.includes(event.mail.messageId) ? [event.mail] : [],
    );
}

function rowOf(mail: { messageId: string } | { email: EmailSummary }): EmailSummary | undefined {
    return 'email' in mail ? mail.email : undefined;
}

async function listening<T>(run: (tab: SSECollector) => Promise<T>): Promise<T> {
    const tab = await collectSSE(user.id);
    try {
        return await run(tab);
    } finally {
        tab.stop();
    }
}

describe('A mail event', () => {
    test('of arrived mail carries the row the inbox lists, its preview cut', async () => {
        await listening(async (tab) => {
            const id = await deliver('Arrives with its row', 'x'.repeat(5000));
            await tab.next((event) => event.type === SSEventType.MAIL_RECEIVED && event.mail.messageId === id);
            const [mail] = eventsOf(tab, SSEventType.MAIL_RECEIVED, [id]);
            expect(rowOf(mail)).toEqual(await listed(MAILBOX_INBOX, id));
        });
    });

    test('of a bulk move carries each moved row with its new mailbox, and the mailbox it left', async () => {
        const ids = [await deliver('Moved one'), await deliver('Moved two')];
        await listening(async (tab) => {
            expect((await moveMessages(user.sessionToken, user.id, ids, MAILBOX_ARCHIVE)).status).toBe(200);
            const moved = eventsOf(tab, SSEventType.MAIL_MOVED, ids);
            expect(moved.map((mail) => mail.messageId).toSorted()).toEqual(ids.toSorted());
            for (const mail of moved) {
                expect(mail.mailbox).toBe(MAILBOX_INBOX);
                expect(rowOf(mail)).toEqual(await listed(MAILBOX_ARCHIVE, mail.messageId));
            }
        });
    });

    test('of a flag change carries the row with its new flags', async () => {
        const id = await deliver('Read here');
        await listening(async (tab) => {
            await setMessageFlags(user.sessionToken, user.id, [id], { read: true, flagged: true });
            const [mail] = eventsOf(tab, SSEventType.MAIL_FLAGS_CHANGED, [id]);
            expect(rowOf(mail)).toMatchObject({ id, isRead: true, isFlagged: true });
            expect(rowOf(mail)).toEqual(await listed(MAILBOX_INBOX, id));
        });
    });

    test('of a flag change a sync finds on disk carries the row', async () => {
        const mail = (await getHome(user.id)).mail;
        const box = `Synced-${Date.now()}`;
        seedMaildirFolder(user.id, box);
        const file = seedMaildirFile(user.id, box, `${Date.now()}.synced`, makeEml('Read in a mail app'), {
            flags: '',
        });
        const [row] = (await mail.mailboxGet(box)).emails;
        await listening(async (tab) => {
            renameSync(file, join(boxDir(user.id, box), 'cur', `${file.split('/').at(-1)?.split(':')[0]}:2,S`));
            void mail.mailboxGet(box);
            await tab.next((event) => event.type === SSEventType.MAIL_FLAGS_CHANGED && event.mail.messageId === row.id);
            const [changed] = eventsOf(tab, SSEventType.MAIL_FLAGS_CHANGED, [row.id]);
            expect(rowOf(changed)).toMatchObject({ id: row.id, mailbox: box, isRead: true });
        });
    });

    test('of a saved draft carries its row in Drafts', async () => {
        const home = await getHome(user.id);
        await listening(async (tab) => {
            const draft = await home.mail.messageHandleDraft({
                subject: 'Draft with a row',
                text: 'hi',
                html: '<p>hi</p>',
            });
            const [mail] = eventsOf(tab, SSEventType.MAIL_DRAFT_UPDATED, [draft.id]);
            expect(rowOf(mail)).toEqual(await listed(MAILBOX_DRAFTS, draft.id));
        });
    });

    test('of a sent message carries its row in Sent, no longer a draft', async () => {
        const home = await getHome(user.id);
        const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            await listening(async (tab) => {
                const to = { value: [{ address: 'friend@example.com', name: '' }], text: 'friend@example.com' };
                const sent = await home.mail.messageSend({
                    subject: 'Sent with a row',
                    to,
                    text: 'hi',
                    html: '<p>hi</p>',
                });
                const row = await listed(MAILBOX_SENT, sent.id);
                expect(row?.isDraft).toBe(false);
                const [moved] = eventsOf(tab, SSEventType.MAIL_MOVED, [sent.id]);
                const [announced] = eventsOf(tab, SSEventType.MAIL_SENT, [sent.id]);
                expect(moved.mailbox).toBe(MAILBOX_DRAFTS);
                expect(rowOf(moved)).toEqual(row);
                expect(rowOf(announced)).toEqual(row);
            });
        } finally {
            spy.mockRestore();
        }
    });

    test('of a delete names the message and the mailbox it left, and carries no row', async () => {
        const id = await deliver('Deleted');
        await listening(async (tab) => {
            await deleteMessages(user.sessionToken, user.id, [id]);
            expect(eventsOf(tab, SSEventType.MAIL_DELETED, [id])).toEqual([{ messageId: id, mailbox: MAILBOX_INBOX }]);
        });
    });
});
