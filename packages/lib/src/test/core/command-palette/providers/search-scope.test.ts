import { afterAll, describe, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CommandContext, PaletteScope } from '../../../../types/command-palette';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

// The Eden search client, stubbed to count the requests the palette's async sources make.
const realApiModule = await import('../../../../core/api');
const requested: string[] = [];
let lastQuery: Record<string, unknown> = {};
const hits: { id: string; subject: string; mailbox: string }[] = [];
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    searchApi: () => ({
        get: async ({ query }: { query: { sources?: string } }) => {
            lastQuery = query;
            requested.push(query.sources ?? '');
            return { data: { files: [], mail: hits }, error: null, status: 200 };
        },
    }),
}));

afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const ctx: CommandContext = {
    ownerId: 'owner-1',
    mailOwnerId: 'owner-1',
    hasMailAccount: true,
    selection: { items: [] },
    selectionActions: null,
    docSearch: null,
    docSearchSession: null,
    docCommentSearch: null,
    navigate: () => {},
    openDriveCreate: () => {},
    openMailComposeWith: () => {},
    openPreview: () => {},
    toggleTheme: () => {},
};

// Renders both sources for one typed query under a scope and returns the sources they asked the server for.
async function sourcesRequested(scope: PaletteScope | undefined, context = ctx): Promise<string[]> {
    const { useFileSearchResults } = await import('../../../../core/command-palette/providers/file-search');
    const { useMailSearchResults } = await import('../../../../core/command-palette/providers/mail-search');

    requested.length = 0;
    const { unmount } = await renderHook(() => {
        useFileSearchResults(context, 'budget', scope);
        useMailSearchResults(context, 'budget', scope);
    }, new QueryClient());
    await unmount();
    return requested.sort();
}

describe('the palette search sources honor the scope', () => {
    test('unscoped, files and mail are both searched', async () => {
        expect(await sourcesRequested(undefined)).toEqual(['file', 'mail']);
    });

    test('each source searches under its own scope only', async () => {
        expect(await sourcesRequested('file')).toEqual(['file']);
        expect(await sourcesRequested('mail')).toEqual(['mail']);
    });

    test('the help scope searches neither', async () => {
        expect(await sourcesRequested('help')).toEqual([]);
    });

    test('without a mailbox only files are searched', async () => {
        expect(await sourcesRequested(undefined, { ...ctx, mailOwnerId: null })).toEqual(['file']);
    });
});

test('a mail hit opens its message in the account it was found in', async () => {
    const { act } = await import('react');
    const { useMailSearchResults } = await import('../../../../core/command-palette/providers/mail-search');
    hits.push({ id: 'm1', subject: 'Budget', mailbox: 'Sent' });
    const opened: string[] = [];
    const seen: ReturnType<typeof useMailSearchResults>[] = [];
    const { unmount } = await renderHook(
        () => seen.push(useMailSearchResults({ ...ctx, mailOwnerId: 'team_sales' }, 'budget 2026', 'mail')),
        new QueryClient(),
    );
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    seen.at(-1)?.results[0]?.run({ ...ctx, navigate: (url) => opened.push(url) });
    expect(opened).toEqual(['/team_sales/sent?mailId=m1&q=budget+2026']);
    await unmount();
});

test('filters without a word reach the server, each under its own name', async () => {
    const { useMailSearchResults } = await import('../../../../core/command-palette/providers/mail-search');
    const typed = 'from:anna to:bob after:2026-12-01 before:2027-01-01 has:attachment';
    const { unmount } = await renderHook(() => useMailSearchResults(ctx, typed, undefined), new QueryClient());
    expect(lastQuery).toMatchObject({
        q: '',
        from: 'anna',
        to: 'bob',
        after: new Date(2026, 11, 1).getTime() / 1000,
        before: new Date(2027, 0, 1).getTime() / 1000,
        hasAttachment: true,
    });
    await unmount();
});
