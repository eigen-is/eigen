// Every mail event but a delete carries the message's list row as it is after the change, so an open tab patches its
// lists instead of fetching every loaded page again: a move with the new mailbox, a flag change with the new flags,
// arrived mail, a saved draft and a sent message, and a change a sync finds on disk. The row is the one the list route
// answers, preview cut included, and like every row the browser gets it names no file. A delete names the message alone,
// and every event names the account.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { MAILBOX_ARCHIVE, MAILBOX_DRAFTS, MAILBOX_INBOX, MAILBOX_SENT } from '@workspace/lib/constants/mailboxes';
import type { Email, EmailSummary, MailboxPage } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import type { SSEventMailChanged } from '@workspace/lib/types/sse';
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
import { app, assertRevivedJson, authedRequest, collectSSE, createTestUser, ensureServer, findOrFail } from '../setup';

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

async function listed(mailbox: string, id: string): Promise<EmailSummary> {
    const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${mailbox}?limit=500`);
    return findOrFail((await assertRevivedJson<MailboxPage>(res)).emails, (row) => row.id === id);
}

// The rows the changed events of one type carried for the named messages, in the order they came.
function rowsOf(tab: SSECollector, type: SSEventMailChanged['type'], ids: readonly string[]): EmailSummary[] {
    return tab.events.flatMap((event) =>
        'email' in event && event.type === type && ids.includes(event.email.id) ? [event.email] : [],
    );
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
            await tab.next((event) => event.type === SSEventType.MAIL_RECEIVED && event.email.id === id);
            const [row] = rowsOf(tab, SSEventType.MAIL_RECEIVED, [id]);
            expect(row).toEqual(await listed(MAILBOX_INBOX, id));
        });
    });

    test('of a bulk move carries each moved row with its new mailbox, and its account, and nothing else', async () => {
        const ids = [await deliver('Moved one'), await deliver('Moved two')];
        await listening(async (tab) => {
            expect((await moveMessages(user.sessionToken, user.id, ids, MAILBOX_ARCHIVE)).status).toBe(200);
            const moved = tab.events.filter((event) => 'email' in event && ids.includes(event.email.id));
            expect(moved.map((event) => Object.keys(event).toSorted())).toEqual(
                ids.map(() => ['email', 'ownerId', 'type']),
            );
            const rows = rowsOf(tab, SSEventType.MAIL_MOVED, ids);
            expect(rows.map((row) => row.id).toSorted()).toEqual(ids.toSorted());
            for (const row of rows) expect(row).toEqual(await listed(MAILBOX_ARCHIVE, row.id));
        });
    });

    test('of a flag change carries the row with its new flags', async () => {
        const id = await deliver('Read here');
        await listening(async (tab) => {
            await setMessageFlags(user.sessionToken, user.id, [id], { read: true, flagged: true });
            const [row] = rowsOf(tab, SSEventType.MAIL_FLAGS_CHANGED, [id]);
            expect(row).toMatchObject({ id, isRead: true, isFlagged: true });
            expect(row).toEqual(await listed(MAILBOX_INBOX, id));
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
            await tab.next((event) => event.type === SSEventType.MAIL_FLAGS_CHANGED && event.email.id === row.id);
            const [changed] = rowsOf(tab, SSEventType.MAIL_FLAGS_CHANGED, [row.id]);
            expect(changed).toMatchObject({ id: row.id, mailbox: box, isRead: true });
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
            const [row] = rowsOf(tab, SSEventType.MAIL_DRAFT_UPDATED, [draft.id]);
            expect(row).toEqual(await listed(MAILBOX_DRAFTS, draft.id));
        });
    });

    test('of a sent message carries its row in Sent, no longer a draft', async () => {
        const home = await getHome(user.id);
        const spy = spyOn(mailer, 'trySendMail').mockResolvedValue({ sent: true, refused: [] });
        try {
            await listening(async (tab) => {
                const to = { value: [{ address: 'friend@example.com', name: '' }], text: 'friend@example.com' };
                const sent = await home.mail.messageSend(
                    { subject: 'Sent with a row', to, text: 'hi', html: '<p>hi</p>' },
                    home.user,
                );
                const row = await listed(MAILBOX_SENT, sent.id);
                expect(row.isDraft).toBe(false);
                expect(rowsOf(tab, SSEventType.MAIL_MOVED, [sent.id])).toEqual([row]);
                expect(rowsOf(tab, SSEventType.MAIL_SENT, [sent.id])).toEqual([row]);
            });
        } finally {
            spy.mockRestore();
        }
    });

    test('of a delete names the message and its account, and nothing else', async () => {
        const id = await deliver('Deleted');
        await listening(async (tab) => {
            await deleteMessages(user.sessionToken, user.id, [id]);
            const deleted = tab.events.filter(
                (event) => event.type === SSEventType.MAIL_DELETED && event.messageId === id,
            );
            expect(deleted).toEqual([{ type: SSEventType.MAIL_DELETED, ownerId: user.id, messageId: id }]);
        });
    });
});

// The file's name holds the flags and changes with every flag change, so a row that carried it would never equal the
// tab's own patched copy, and each echo of a bulk change would render the list again.
describe('A row the browser gets', () => {
    test('names no file, in a list page, a search hit, an open message or a mail event', async () => {
        const id = await deliver('Nameless quillwort');
        await listening(async (tab) => {
            await setMessageFlags(user.sessionToken, user.id, [id], { read: true });
            const [event] = rowsOf(tab, SSEventType.MAIL_FLAGS_CHANGED, [id]);
            const page = await assertRevivedJson<MailboxPage>(
                await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${MAILBOX_INBOX}?limit=500`),
            );
            const search = await assertRevivedJson<SearchResponse>(
                await authedRequest(user.sessionToken, `/search/${user.id}?q=quillwort&sources=mail`),
            );
            const open = await assertRevivedJson<Email>(
                await authedRequest(user.sessionToken, `/mail/${user.id}/message/${id}`),
            );
            const rows = [
                event,
                findOrFail(page.emails, (row) => row.id === id),
                findOrFail(search.mail, (row) => row.id === id),
                open,
            ];
            expect(rows.map((row) => 'filename' in row)).toEqual([false, false, false, false]);
        });
    });
});
