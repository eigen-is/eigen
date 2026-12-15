import { describe, expect, test } from 'bun:test';
import type { InfiniteData } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import { MAILBOX_ARCHIVE, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary, MailboxPage } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import { emailKeys, patchEmails, upsertEmail } from '../../../../core/mail/hooks/keys';
import { searchKeys } from '../../../../core/search';
import { mailRow } from '../../../mail-row';

const OWNER = 'owner-1';
const INBOX = emailKeys.list(OWNER, MAILBOX_INBOX);
const ARCHIVE = emailKeys.list(OWNER, MAILBOX_ARCHIVE);
const SEARCH = searchKeys.query({ ownerId: OWNER, q: 'hello' });

// A row received `second` seconds into the epoch, so a greater second is newer.
const at = (id: string, second: number, fields: Partial<EmailSummary> = {}) =>
    mailRow(id, { receivedAt: new Date(second * 1000), ...fields });

// Each page's cursor is its last row's, as the server names it, and the last page's is null once the list ended.
function seed(queryClient: QueryClient, key: readonly unknown[], rows: EmailSummary[][], ended = false): void {
    const pages = rows.map((emails, i): MailboxPage => {
        const last = emails.at(-1);
        const ends = ended && i === rows.length - 1;
        return {
            emails,
            nextCursor: !last || ends ? null : { beforeReceivedAt: last.receivedAt.getTime(), beforeId: last.id },
        };
    });
    queryClient.setQueryData<InfiniteData<MailboxPage>>(key, { pages, pageParams: pages.map((_, i) => i) });
}

function pagesOf(queryClient: QueryClient, key: readonly unknown[]): string[][] | undefined {
    return queryClient.getQueryData<InfiniteData<MailboxPage>>(key)?.pages.map((page) => page.emails.map((e) => e.id));
}

describe('patchEmails', () => {
    test('a move or delete takes the messages out of the lists and the search results', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[mailRow('msg-1'), mailRow('msg-2')]]);
        queryClient.setQueryData<SearchResponse>(SEARCH, { mail: [mailRow('msg-1'), mailRow('msg-2')], file: [] });

        patchEmails(queryClient, OWNER, ['msg-1'], 'remove');

        expect(pagesOf(queryClient, INBOX)).toEqual([['msg-2']]);
        expect(queryClient.getQueryData<SearchResponse>(SEARCH)?.mail.map((e) => e.id)).toEqual(['msg-2']);
    });

    test('leaves a list and a search marked stale stale', async () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[mailRow('msg-1'), mailRow('msg-2')]]);
        queryClient.setQueryData<SearchResponse>(SEARCH, { mail: [mailRow('msg-1')], file: [] });
        await queryClient.invalidateQueries();

        patchEmails(queryClient, OWNER, ['msg-1'], { isRead: true });

        expect(queryClient.getQueryState(INBOX)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(SEARCH)?.isInvalidated).toBe(true);
    });
});

describe('upsertEmail', () => {
    test('puts a message moved into an open folder at its place among the loaded rows, newest first', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [
            [at('d', 40), at('c', 30)],
            [at('b', 20), at('a', 10)],
        ]);

        upsertEmail(queryClient, OWNER, at('between', 25));
        upsertEmail(queryClient, OWNER, at('tie', 30, { id: 'z' }));

        expect(pagesOf(queryClient, INBOX)).toEqual([
            ['d', 'z', 'c'],
            ['between', 'b', 'a'],
        ]);
    });

    test('leaves out a message older than every loaded row while the list goes on, and appends it once it ended', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[at('b', 20), at('a', 10)]]);
        seed(queryClient, ARCHIVE, [[at('y', 20), at('x', 10)]], true);

        upsertEmail(queryClient, OWNER, at('old', 5));
        upsertEmail(queryClient, OWNER, at('older', 5, { mailbox: MAILBOX_ARCHIVE }));

        expect(pagesOf(queryClient, INBOX)).toEqual([['b', 'a']]);
        expect(pagesOf(queryClient, ARCHIVE)).toEqual([['y', 'x', 'older']]);
    });

    test('puts a message on the page whose end it does not pass, even when a patch emptied that page', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [
            [at('d', 40), at('c', 30)],
            [at('b', 20), at('a', 10)],
        ]);
        patchEmails(queryClient, OWNER, ['b', 'a'], 'remove');

        upsertEmail(queryClient, OWNER, at('between', 15));
        upsertEmail(queryClient, OWNER, at('past', 5));

        expect(pagesOf(queryClient, INBOX)).toEqual([['d', 'c'], ['between']]);
    });

    test('keeps the oldest loaded row in its place when only its flags change', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[at('c', 30), at('b', 20), at('a', 10)]]);

        upsertEmail(queryClient, OWNER, at('a', 10, { isRead: true }));

        expect(pagesOf(queryClient, INBOX)).toEqual([['c', 'b', 'a']]);
        expect(queryClient.getQueryData<InfiniteData<MailboxPage>>(INBOX)?.pages[0].emails[2].isRead).toBe(true);
    });

    test('takes a moved message out of the list it left and puts it in the one it is in', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[at('b', 20), at('a', 10)]], true);
        seed(queryClient, ARCHIVE, [[at('x', 30)]], true);

        upsertEmail(queryClient, OWNER, at('b', 20, { mailbox: MAILBOX_ARCHIVE }));

        expect(pagesOf(queryClient, INBOX)).toEqual([['a']]);
        expect(pagesOf(queryClient, ARCHIVE)).toEqual([['x', 'b']]);
    });

    test('moves a re-saved row to its new place, and one that falls past the loaded pages leaves the list', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[at('c', 30), at('b', 20)]]);

        upsertEmail(queryClient, OWNER, at('b', 40, { subject: 'Saved again' }));
        expect(pagesOf(queryClient, INBOX)).toEqual([['b', 'c']]);

        upsertEmail(queryClient, OWNER, at('c', 1));
        expect(pagesOf(queryClient, INBOX)).toEqual([['b']]);
    });

    test('replaces a search hit in place and adds none', () => {
        const queryClient = new QueryClient();
        queryClient.setQueryData<SearchResponse>(SEARCH, { mail: [at('a', 10), at('b', 20)], file: [] });

        upsertEmail(queryClient, OWNER, at('b', 20, { isFlagged: true }));
        upsertEmail(queryClient, OWNER, at('new', 30));

        const hits = queryClient.getQueryData<SearchResponse>(SEARCH)?.mail;
        expect(hits?.map((e) => [e.id, e.isFlagged])).toEqual([
            ['a', false],
            ['b', true],
        ]);
    });

    // Its body may be missing from the copy the reader has, and a composer would save over it.
    test('a message that became a draft is asked for again, and is no draft until the answer', () => {
        const queryClient = new QueryClient();
        const detail = emailKeys.detail(OWNER, 'a');
        queryClient.setQueryData(detail, at('a', 10));

        upsertEmail(queryClient, OWNER, at('a', 10, { isFlagged: true }));
        expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(false);

        upsertEmail(queryClient, OWNER, at('a', 10, { isDraft: true, isFlagged: true }));
        expect(queryClient.getQueryData<EmailSummary>(detail)).toMatchObject({ isDraft: false, isFlagged: true });
        expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(true);
    });

    test('sets no query whose row is unchanged, so a reload that was due stays due', () => {
        const queryClient = new QueryClient();
        seed(queryClient, INBOX, [[at('a', 10)]], true);
        queryClient.setQueryData<SearchResponse>(SEARCH, { mail: [at('a', 10)], file: [] });
        void queryClient.invalidateQueries({ queryKey: emailKeys.owner(OWNER), refetchType: 'none' });
        void queryClient.invalidateQueries({ queryKey: SEARCH, refetchType: 'none' });
        const before = queryClient.getQueryData(INBOX);

        upsertEmail(queryClient, OWNER, at('a', 10));

        expect(queryClient.getQueryData(INBOX)).toBe(before);
        expect(queryClient.getQueryState(INBOX)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(SEARCH)?.isInvalidated).toBe(true);
    });
});
