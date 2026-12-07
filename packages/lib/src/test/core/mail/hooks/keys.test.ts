import { describe, expect, test } from 'bun:test';
import type { InfiniteData } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import type { EmailSummary } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import { homeKeys } from '../../../../core/home/hooks/keys';
import { emailKeys, invalidateMailImported, mailboxKeys, patchEmails } from '../../../../core/mail/hooks/keys';
import { searchKeys } from '../../../../core/search';
import { invalidatedBy } from '../../../invalidation';

const OWNER = 'owner-1';
// An imported message is bytes the home is charged for, the way a saved draft is — Home.size() counts
// the maildir. Nothing else on this branch changes what the counter sees.
describe('invalidateMailImported', () => {
    test('refreshes the lists, the unread counts, the home size and the search', () => {
        const keys = invalidatedBy((queryClient) => invalidateMailImported(queryClient, OWNER));

        expect(keys).toContainEqual([...emailKeys.lists(OWNER)]);
        expect(keys).toContainEqual([...mailboxKeys.lists(OWNER)]);
        expect(keys).toContainEqual([...homeKeys.size(OWNER)]);
        expect(keys).toContainEqual([...searchKeys.owner(OWNER)]);
    });
});

describe('patchEmails', () => {
    test('a move or delete takes the messages out of the lists and the search results', () => {
        const queryClient = new QueryClient();
        const list = emailKeys.list(OWNER, 'inbox');
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        queryClient.setQueryData<InfiniteData<EmailSummary[]>>(list, {
            pages: [[summary('msg-1'), summary('msg-2')]],
            pageParams: [undefined],
        });
        queryClient.setQueryData<SearchResponse>(search, { mail: [summary('msg-1'), summary('msg-2')], file: [] });

        patchEmails(queryClient, OWNER, ['msg-1'], 'remove');

        expect(queryClient.getQueryData<InfiniteData<EmailSummary[]>>(list)?.pages[0].map((e) => e.id)).toEqual([
            'msg-2',
        ]);
        expect(queryClient.getQueryData<SearchResponse>(search)?.mail.map((e) => e.id)).toEqual(['msg-2']);
    });
});

function summary(id: string): EmailSummary {
    return {
        id,
        filename: `${id}.eml`,
        subject: 'Hello',
        fromShort: 'Bob',
        fromAddress: 'bob@example.com',
        toShort: 'Me',
        toAddress: 'me@example.com',
        recipientsAll: 'me@example.com',
        textShort: '',
        date: new Date(0),
        receivedAt: new Date(0),
        isRead: false,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: false,
        mailbox: 'INBOX',
        size: 1,
    };
}
