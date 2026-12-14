import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { MAILBOX_INBOX, STANDARD_MAILBOXES } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { evictHome } from '../../lib/home/get-home';
import { NotificationCenter } from '../../lib/notification-center/notification-center';
import {
    boxDir,
    deleteMessages,
    fileNameOf,
    fileUntilHeard,
    fileUntilIndexed,
    mailboxRows,
    makeEml,
    moveMessages,
    seedMaildirFile,
    setMessageFlags,
} from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    collectSSE,
    createTestUser,
    eventually,
    findOrFail,
    getTestContext,
} from '../setup';

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

async function deliverEmail(to: string, from: string, subject: string, body: string): Promise<void> {
    const eml = [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, '', body].join('\r\n');
    const res = await ctx.app.handle(
        new Request(`http://localhost/mail/deliver/${to}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: eml,
        }),
    );
    if (res.status !== 200) throw new Error(`Delivery failed: ${res.status}`);
}

describe('Mail-arrival notification dedupe', () => {
    test('multiple new emails produce a single mail:new notification row', async () => {
        await deliverEmail(ctx.alice.user.email, 'one@external.com', 'First', 'one');
        await deliverEmail(ctx.alice.user.email, 'two@external.com', 'Second', 'two');

        // Sync inbox to trigger notification persistence.
        await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/mailbox/inbox`);

        const res = await authedRequest(ctx.alice.user.sessionToken, `/notifications/${ctx.alice.user.id}`);
        const data = await res.json();
        const list = Array.isArray(data) ? data : (data.notifications ?? data ?? []);
        const mailRows = list.filter((n: { tag: string }) => n.tag === 'mail:new');
        expect(mailRows.length).toBe(1);
    });
});

describe('Mail-arrival notification read state', () => {
    // A user of its own per test: reading every unread message, the welcome mail included, is what each test acts on.
    function newUser(): Promise<TestUser> {
        return createTestUser(`mail-read-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Mail Read');
    }

    async function unreadInbox(user: TestUser): Promise<EmailSummary[]> {
        const rows = await mailboxRows(await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/inbox`));
        return rows.filter((m) => !m.isRead);
    }

    async function mailNewIsRead(user: TestUser): Promise<boolean | undefined> {
        const rows = await assertJson<Notification[]>(
            await authedRequest(user.sessionToken, `/notifications/${user.id}`),
        );
        return rows.find((n) => n.tag === 'mail:new')?.read;
    }

    async function markRead(user: TestUser, id: string): Promise<void> {
        const res = await setMessageFlags(user.sessionToken, user.id, [id], { read: true });
        expect(res.status).toBe(200);
    }

    // Every other unread message read first, so the delivered one is the last unread one.
    async function lastUnread(user: TestUser, subject: string): Promise<EmailSummary> {
        const unread = await unreadInbox(user);
        const last = findOrFail(unread, (m) => m.subject === subject);
        for (const m of unread) if (m.id !== last.id) await markRead(user, m.id);
        return last;
    }

    test('reading the last unread inbox message through the route reads the notification', async () => {
        const user = await newUser();
        await deliverEmail(user.email, 'one@external.com', 'First', 'one');
        expect(await mailNewIsRead(user)).toBe(false);
        const last = await lastUnread(user, 'First');
        expect(await mailNewIsRead(user)).toBe(false);

        await markRead(user, last.id);
        expect(await mailNewIsRead(user)).toBe(true);
    });

    test('a Seen flag set by an IMAP client on the last unread message reads the notification', async () => {
        const user = await newUser();
        await deliverEmail(user.email, 'two@external.com', 'Second', 'two');
        const mail = await lastUnread(user, 'Second');
        expect(await mailNewIsRead(user)).toBe(false);

        const cur = join(boxDir(user.id, MAILBOX_INBOX), 'cur');
        const file = fileNameOf(user.id, MAILBOX_INBOX, mail.id);
        renameSync(join(cur, file), join(cur, `${file}S`));
        await eventually(
            async () => ((await unreadInbox(user)).length === 0 ? true : undefined),
            'the Seen flag indexed',
        );
        expect(await mailNewIsRead(user)).toBe(true);
    });

    test('moving or deleting the last unread inbox message unread reads the notification', async () => {
        const user = await newUser();
        for (const remove of [
            (id: string) => moveMessages(user.sessionToken, user.id, [id], 'Trash'),
            (id: string) => deleteMessages(user.sessionToken, user.id, [id]),
        ]) {
            await deliverEmail(user.email, 'three@external.com', 'Third', 'three');
            const mail = await lastUnread(user, 'Third');
            expect(await mailNewIsRead(user)).toBe(false);

            expect((await remove(mail.id)).status).toBe(200);
            expect(await mailNewIsRead(user)).toBe(true);
        }
    });
});

describe('Mail read in bulk by another mail app', () => {
    test('reads the notification once, not once per message of the sync', async () => {
        const user = await createTestUser(`mail-bulk-read-${Date.now()}@test.eigen.is`, 'testpassword123', 'Bulk');
        await deliverEmail(user.email, 'bulk@external.com', 'Bulk', 'bulk');
        // More than one chunk of the sync, and few enough for one list page.
        const count = 400;
        for (let i = 0; i < count; i++) {
            seedMaildirFile(user.id, MAILBOX_INBOX, `${Date.now()}.bulk${i}`, makeEml(`Bulk ${i}`), { flags: '' });
        }
        // Each list syncs the inbox, which nothing watches, in the background.
        const inbox = async (): Promise<EmailSummary[]> =>
            mailboxRows(await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/inbox?limit=500`));
        await eventually(async () => ((await inbox()).length > count ? true : undefined), 'the files indexed');

        const cur = join(boxDir(user.id, MAILBOX_INBOX), 'cur');
        for (const name of readdirSync(cur)) {
            if (!name.endsWith(':2,S')) renameSync(join(cur, name), join(cur, `${name.split(':2,')[0]}:2,S`));
        }
        const marks = spyOn(NotificationCenter.prototype, 'markReadByTag');
        try {
            await eventually(
                async () => ((await inbox()).every((m) => m.isRead) ? true : undefined),
                'the reads indexed',
            );
            const rows = await assertJson<Notification[]>(
                await authedRequest(user.sessionToken, `/notifications/${user.id}`),
            );
            expect(rows.find((n) => n.tag === 'mail:new')?.read).toBe(true);
            expect(marks).toHaveBeenCalledTimes(1);
        } finally {
            marks.mockRestore();
        }
    });
});

describe('Mail read in another mail app', () => {
    async function mailNewUnread(user: TestUser): Promise<boolean> {
        const rows = await assertJson<Notification[]>(
            await authedRequest(user.sessionToken, `/notifications/${user.id}`),
        );
        return rows.find((n) => n.tag === 'mail:new')?.read === false;
    }

    // The phone reads everything, the welcome mail included: the IMAP server gives each message the
    // Seen flag, in cur/ (moving it there from new/).
    function readOnThePhone(user: TestUser): void {
        const inbox = boxDir(user.id, MAILBOX_INBOX);
        for (const dir of ['new', 'cur']) {
            for (const name of readdirSync(join(inbox, dir))) {
                const flags = name.split(':2,')[1];
                if (flags?.includes('S')) continue;
                renameSync(
                    join(inbox, dir, name),
                    join(inbox, 'cur', flags === undefined ? `${name}:2,S` : `${name}S`),
                );
            }
        }
    }

    test('while an Eigen tab is open reads the notification without anyone opening Mail', async () => {
        const user = await createTestUser(`mail-tab-${Date.now()}@test.eigen.is`, 'testpassword123', 'Mail Tab');
        // A fresh home whose mail nobody listed; the open tab is only an event stream.
        await evictHome(user.id);
        const tab = await collectSSE(user.id);
        try {
            // The tab attaches the watchers one mailbox at a time, in the order of the standard list. A message
            // indexed in the last one means they all listen, so no rebuild can drop the phone's event.
            const [lastWatched] = STANDARD_MAILBOXES.slice(-1);
            await fileUntilIndexed(tab, user.id, lastWatched);
            await deliverEmail(user.email, 'phone@external.com', 'Read on the phone', 'body');
            expect(await mailNewUnread(user)).toBe(true);
            // The delivery waited out the inbox's first sync, so only a live watcher indexes what is filed now.
            await fileUntilIndexed(tab, user.id, MAILBOX_INBOX);

            readOnThePhone(user);
            // Only the inbox watcher can read the bell here, and macOS may drop its event under load: the phone files
            // read mail too until the tab hears the bell change, so a later event syncs the reads.
            const bellChanged = (event: SSEvent) => event.type === SSEventType.NOTIFICATION_CHANGED;
            await fileUntilHeard(tab, user.id, MAILBOX_INBOX, bellChanged, { dir: 'cur', flags: 'S' });
            expect(await mailNewUnread(user)).toBe(false);
        } finally {
            tab.stop();
        }
    });

    test('before any Eigen tab is open reads the notification once one opens', async () => {
        const user = await createTestUser(`mail-notab-${Date.now()}@test.eigen.is`, 'testpassword123', 'Mail No Tab');
        await evictHome(user.id);
        await deliverEmail(user.email, 'phone@external.com', 'Read on the phone', 'body');
        readOnThePhone(user);
        // Nobody watches the folders yet, so the index has not heard of it.
        expect(await mailNewUnread(user)).toBe(true);

        const tab = await collectSSE(user.id);
        try {
            await tab.next((event) => event.type === SSEventType.NOTIFICATION_CHANGED);
            expect(await mailNewUnread(user)).toBe(false);
        } finally {
            tab.stop();
        }
    });
});
