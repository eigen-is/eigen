import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { Person } from '@workspace/lib/types/public';
import { installHappyDom } from '../../happy-dom';
import { testRef } from '../../reference';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// RichContent reaches UserNameCard and the query stack behind it, so it is imported dynamically like
// every other component test here: a static import (JSX included, via its runtime) hoists above
// installHappyDom and leaves the rest of this bun process with a DOM-less React. See happy-dom.ts.
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { API_HOST } = await import('@workspace/lib/api');
const { RichContent } = await import('../../../components/chat/rich-content');

// A link inside a message is an aside while the reader is mid-conversation, so it opens in a new tab
// whatever it points at — including back into this instance, hence the API_HOST case.
describe('RichContent links', () => {
    test('a linkified URL opens in a new tab with the opener sealed', () => {
        const html = renderToStaticMarkup(createElement(RichContent, { text: 'see https://example.com/report' }));
        expect(html).toContain('target="_blank"');
        expect(html).toContain('rel="noopener noreferrer"');
    });

    test('a link back into this instance opens in a new tab too', () => {
        const origin = new URL(API_HOST).origin;
        const html = renderToStaticMarkup(createElement(RichContent, { text: `see ${origin}/docs/doc/owner-1/m1/p1` }));
        expect(html).toContain(`href="${origin}/docs/doc/owner-1/m1/p1"`);
        expect(html).toContain('target="_blank"');
        expect(html).toContain('rel="noopener noreferrer"');
    });

    test('the brackets and punctuation around an address stay text, a pair inside it does not', () => {
        const text = 'see (https://example.com/Foo_(bar)), or <https://example.com/b>.';
        const html = renderToStaticMarkup(createElement(RichContent, { text }));
        expect([...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1])).toEqual([
            'https://example.com/Foo_(bar)',
            'https://example.com/b',
        ]);
    });

    test('a long address wraps and has no tooltip', () => {
        const html = renderToStaticMarkup(createElement(RichContent, { text: 'https://example.com/report' }));
        expect(html).toContain('break-all');
        expect(html).not.toContain('title=');
    });
});

// The signed-in lookup answers who a token names; the test's fake fetch stands in for it.
const ANNA = testRef('anna0123456789abcdefghijklmnopqr');
const ADA = testRef('ada'.padEnd(32, '0'));
// The lookup never answers for this one, so it stays a person not looked up yet.
const PENDING = testRef('pending'.padEnd(32, '0'));
const LOOKUP: Record<string, Person> = {
    [ANNA]: { kind: 'member', name: 'Anna Jansen', email: 'anna@acme.com', avatar: `p/avatar/${ANNA}` },
    [ADA]: { kind: 'member', name: 'Ada Lovelace', email: 'ada@acme.com', avatar: `p/avatar/${ADA}` },
};
const viewer = { id: 'viewer0123456789abcdefghijklmnop', email: 'viewer@acme.com', role: 'user' };
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: viewer, isAuthenticated: true, isLoading: false }),
    useIsGuest: () => false,
}));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));
beforeEach(() => {
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                const url = String(input instanceof Request ? input.url : input);
                const ids: string[] = init?.body ? (JSON.parse(String(init.body)) as { ids: string[] }).ids : [];
                if (url.endsWith('/users/lookup')) {
                    if (ids.includes(PENDING)) return new Promise<Response>(() => {});
                    return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
                }
                return Response.json([]);
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
afterEach(() => mock.restore());

async function shown(text: string, until: string, plainNames = false): Promise<HTMLElement> {
    const { container } = await renderInDocument(createElement(RichContent, { text, plainNames }));
    await waitUntil(() => (container.textContent ?? '').includes(until), until);
    return container;
}

describe('RichContent mentions', () => {
    test("a token shows as @ and the name of the person it names, in the name's weight", async () => {
        const container = await shown(`thanks <@${ADA}>!`, 'Ada Lovelace');
        expect(container.querySelector('.font-medium')?.textContent).toBe('@Ada Lovelace');
    });

    test('a copy of a sent message reads @ and the name, as the page holds it', async () => {
        const container = await shown(`thanks <@${ADA}> for it`, 'Ada Lovelace');
        const selection = window.getSelection();
        selection?.selectAllChildren(container);
        expect(selection?.toString()).toBe('thanks @Ada Lovelace for it');
    });

    test('a person not looked up yet reads as the plain text of a token does', async () => {
        const container = await shown(`hi <@${PENDING}>`, '@');
        expect(container.textContent).toBe('hi @someone');
    });

    test('an address is plain text, never a person, whoever holds it today', async () => {
        const container = await shown(`mail anna@acme.com, or <@${ANNA}>`, 'Anna Jansen');
        expect(container.textContent).toBe('mail anna@acme.com, or @Anna Jansen');
        expect(container.querySelectorAll('a')).toHaveLength(0);
    });

    test('a token is read before links and tags, so <…> is not taken for either', async () => {
        const container = await shown(`<b><@${ANNA}></b> https://example.com/<@${ANNA}>`, 'Anna Jansen');
        expect(container.textContent).toBe('<b>@Anna Jansen</b> https://example.com/@Anna Jansen');
        expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/');
        expect(container.querySelector('b')).toBeNull();
    });

    test("an emote's sentence names its people without the @, as a sentence reads", async () => {
        const container = await shown(`<@${ANNA}> thanks <@${ADA}>.`, 'Ada Lovelace', true);
        expect(container.textContent).toBe('Anna Jansen thanks Ada Lovelace.');
    });

    test('a token of no reference stays as it was typed', async () => {
        const container = await shown('<@not-a-reference> stays', 'stays');
        expect(container.textContent).toBe('<@not-a-reference> stays');
    });
});
