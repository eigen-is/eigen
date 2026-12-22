// Every app mounts the palette closed, so a closed palette reads nothing, such as the address book or the recent files.
// Opening it reads the book once, after which a typed name shows the contact row and the smart Send mail row, and a
// mail filter alone shows only mail. The routes are answered by a fake fetch.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mailRow } from '@workspace/lib/test/mail-row';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { CommandContext } from '@workspace/lib/types/command-palette';
import { installHappyDom } from '../../../../happy-dom';
import { renderInDocument } from '../../../../render-in-document';

installHappyDom();

const ME = { id: 'me0123456789abcdefghijklmnopqrst', email: 'me@acme.com', name: 'Me', role: 'user' };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: ME, isAuthenticated: true, isLoading: false }),
    useIsGuest: () => false,
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const BOOK = `/contacts/${ME.id}/contacts`;
const CARDS = [{ id: 'c1', firstName: 'Jan', lastName: 'Card', email: ['jan@other.org'], etag: 'e1' }];
const RECENT = [{ id: 'f1', name: 'Budget.txt', type: 'file', mimeType: 'text/plain', ownerId: ME.id, mountId: 'm1' }];

let asked: string[] = [];
beforeEach(() => {
    asked = [];
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo) => {
                const url = String(input instanceof Request ? input.url : input);
                asked.push(new URL(url).pathname);
                if (url.endsWith(BOOK)) return Response.json(CARDS);
                if (url.endsWith(`/drive/${ME.id}/recent`)) return Response.json(RECENT);
                if (url.includes(`/search/${ME.id}`)) return Response.json({ mail: [mailRow('e1')], file: [] });
                return Response.json([]);
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
afterEach(() => mock.restore());

const { act, createElement } = await import('react');
const { useCommandPalette } = await import('@workspace/lib/command-palette');
const { CommandPaletteProvider } = await import(
    '../../../../../components/layout/app/command-palette/command-palette-provider'
);
const { CommandPalette } = await import('../../../../../components/layout/app/command-palette/command-palette');

const ctx: CommandContext = {
    ownerId: ME.id,
    mailOwnerId: ME.id,
    hasMailAccount: true,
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

function headings(): (string | null)[] {
    return [...document.querySelectorAll('[cmdk-group-heading]')].map((heading) => heading.textContent);
}

async function mountPalette() {
    const controls = { setOpen: (_open: boolean) => {}, setInput: (_input: string) => {} };
    function Host() {
        ({ setOpen: controls.setOpen, setInput: controls.setInput } = useCommandPalette());
        return createElement(CommandPalette, { ctx });
    }
    const { unmount } = await renderInDocument(createElement(CommandPaletteProvider, null, createElement(Host)));
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    await settle();
    return { controls, settle, unmount };
}

test('a closed palette sends no read', async () => {
    const { unmount } = await mountPalette();
    await unmount();
    expect(asked).toEqual([]);
});

test('opening the palette reads the book once and a typed name shows its contact', async () => {
    const { controls, settle, unmount } = await mountPalette();
    await act(async () => controls.setOpen(true));
    await settle();
    await act(async () => controls.setInput('jan'));
    await settle();
    const rows = [...document.querySelectorAll('[cmdk-item]')].map((row) => row.textContent);
    await unmount();
    expect(asked.filter((path) => path === BOOK)).toHaveLength(1);
    expect(rows).toEqual(['Jan Cardjan@other.org', 'Send mail to jan@other.org']);
});

test.each(['from:bob', 'after:2026-12-01', 'has:attachment'])(
    '%s without words lists only the mail it finds',
    async (filter) => {
        const { controls, unmount } = await mountPalette();
        await act(async () => controls.setOpen(true));
        await waitUntil(() => headings().includes('Recent files'), 'the recent files of an empty box');
        await act(async () => controls.setInput(filter));
        await waitUntil(() => headings().includes('Mail'), 'the mail hit');
        const shown = headings();
        await unmount();
        expect(shown).toEqual(['Mail']);
    },
);
