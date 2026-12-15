// Opening an unread message marks it read, once. A team's message may then be marked unread by another member, and it
// stays unread on the screen of whoever has it open. A message shown without its formatting offers its original.
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { Email } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
const session = { user: null };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, useState } = await import('react');
const { getMailMessageDownloadUrl } = await import('@workspace/lib/api');
const { MailAccountProvider } = await import('@workspace/lib/mail');
const { PreviewProvider } = await import('@workspace/ui/components/preview-provider');
const { EmailDetail } = await import('../../../components/mail/email-detail');

const SALES = { ownerId: `team_${'5a1e'.repeat(8)}`, name: 'Sales', address: 'sales@example.org', aliases: [] };

const email = (id: string, isRead: boolean): Email => ({
    id,
    subject: 'A quote',
    fromShort: 'Ada',
    fromAddress: 'ada@example.com',
    toShort: 'Sales',
    toAddress: 'sales@example.org',
    recipientsAll: 'sales@example.org',
    textShort: '',
    date: new Date('2026-01-05T14:30:00Z'),
    receivedAt: new Date('2026-01-05T14:30:00Z'),
    isRead,
    isFlagged: false,
    isDraft: false,
    isReplied: false,
    hasAttachments: false,
    mailbox: 'INBOX',
    size: 1,
    attachments: [],
    html: null,
    text: 'Hello',
});

let unmount = async () => {};
afterEach(() => unmount());

// Opens a message, and answers the ids marked read since and a way to show the next one or the next state of this one.
async function open(opened: Email, refetching = false) {
    const marked: string[] = [];
    let show = (_email: Email) => {};
    function Reader() {
        const [shown, setShown] = useState({ email: opened, refetching });
        show = (next) => setShown({ email: next, refetching: false });
        return createElement(EmailDetail, {
            ...shown,
            toggleMailRead: (mail) => marked.push(mail.id),
            remoteImagesLoaded: false,
            onLoadRemoteImages: () => {},
        });
    }
    const reader = createElement(PreviewProvider, null, createElement(Reader));
    ({ unmount } = await renderInDocument(createElement(MailAccountProvider, { account: SALES, children: reader })));
    return { marked, show: (next: Email) => act(async () => show(next)) };
}

test.each([
    ['read', true, []],
    ['unread', false, ['m1']],
])('a message opened %s and later marked unread by somebody else stays unread', async (_state, isRead, marked) => {
    const reader = await open(email('m1', isRead));
    expect(reader.marked).toEqual(marked);
    await reader.show(email('m1', true));
    await reader.show(email('m1', false));
    expect(reader.marked).toEqual(marked);
});

test('each unread message opened after another is marked read', async () => {
    const reader = await open(email('m1', true));
    await reader.show(email('m2', false));
    await reader.show(email('m1', false));
    expect(reader.marked).toEqual(['m2', 'm1']);
});

// The copy in the cache can be from before a laptop slept, when another member had not marked it unread yet.
test('a message opened from an old copy that said read is marked read once its refetch says unread', async () => {
    const reader = await open(email('m1', true), true);
    expect(reader.marked).toEqual([]);
    await reader.show(email('m1', false));
    expect(reader.marked).toEqual(['m1']);
    await reader.show(email('m1', true));
    await reader.show(email('m1', false));
    expect(reader.marked).toEqual(['m1']);
});

test("Download original opens the message's own download, from the account it is in", async () => {
    const opened = spyOn(window, 'open').mockReturnValue(null);
    await open({ ...email('m1', true), htmlOmitted: true });
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Download original');
    await act(async () => button?.click());
    expect(opened.mock.calls).toEqual([[getMailMessageDownloadUrl(SALES.ownerId, 'm1'), '_blank']]);
    opened.mockRestore();
});
