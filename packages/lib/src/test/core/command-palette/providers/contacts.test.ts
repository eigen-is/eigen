// The palette's people load the address book only while it is open. Every app mounts the palette closed, so a closed
// palette sends no GET of the book, and opening it fetches the book once, after which the contact rows and the smart
// Send mail row show for what is typed. The routes are answered by a fake fetch.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CommandContext, PaletteResult } from '../../../../types/command-palette';
import { installHappyDom } from '../../../happy-dom';
import { waitUntil } from '../../../wait-until';

installHappyDom();

const ME = { id: 'me0123456789abcdefghijklmnopqrst', email: 'me@acme.com', name: 'Me', role: 'user' };

const realAuthContextModule = await import('../../../../core/auth/auth-context');
mock.module('../../../../core/auth/auth-context', () => ({
    useAuth: () => ({ user: ME, isAuthenticated: true, isLoading: false }),
}));

afterAll(() => {
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
});

const BOOK = `/contacts/${ME.id}/contacts`;
const CARDS = [{ id: 'c1', firstName: 'Jan', lastName: 'Card', email: ['jan@other.org'], etag: 'e1' }];

let asked: string[] = [];

beforeEach(() => {
    asked = [];
    const impl = Object.assign(
        async (input: URL | RequestInfo) => {
            const url = String(input instanceof Request ? input.url : input);
            asked.push(new URL(url).pathname);
            if (url.endsWith(BOOK)) return Response.json(CARDS);
            if (url.endsWith('/my-teams')) return Response.json([]);
            return new Response('Not found', { status: 404 });
        },
        { preconnect: fetch.preconnect },
    );
    spyOn(globalThis, 'fetch').mockImplementation(impl);
});

afterEach(() => {
    mock.restore();
});

const ctx: CommandContext = {
    ownerId: ME.id,
    hasMailbox: true,
    selection: null,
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

// Renders both people sources for one typed text, closed and then open when asked, as the palette's one mount does.
async function render(input: string) {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const { useContactResults } = await import('../../../../core/command-palette/providers/contacts');
    const { useSmartResults } = await import('../../../../core/command-palette/providers/smart');

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seen: { rows: PaletteResult[] } = { rows: [] };
    function Harness({ open }: { open: boolean }) {
        seen.rows = [...useContactResults(ctx, input, open), ...useSmartResults(ctx, input, open)];
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const show = async (open: boolean) => {
        await act(async () => {
            root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Harness, { open })));
        });
        await waitUntil(() => queryClient.isFetching() === 0, 'the reads to settle');
    };
    const unmount = async () => {
        await act(async () => {
            root.unmount();
        });
    };
    return { seen, show, unmount };
}

describe('the palette people sources', () => {
    test('a closed palette sends no read of the address book', async () => {
        const { seen, show, unmount } = await render('jan');
        await show(false);
        await unmount();
        expect(asked).not.toContain(BOOK);
        expect(seen.rows).toEqual([]);
    });

    test('opening the palette reads the book once and shows its contacts', async () => {
        const { seen, show, unmount } = await render('jan');
        await show(false);
        await show(true);
        await waitUntil(() => seen.rows.length > 0, 'the contact rows');
        await unmount();
        expect(asked.filter((path) => path === BOOK)).toHaveLength(1);
        expect(seen.rows.map((row) => row.id)).toEqual(['contact.c1', 'smart.mail-to-contact-c1']);
    });
});
