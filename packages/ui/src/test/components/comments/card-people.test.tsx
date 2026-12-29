// A card names its creator and its assignee by the references it stores, as the signed-in lookup answers them. A card
// from before 0.5.0 holds its creator's address: it shows as that address, never as the name or photo of whoever holds
// it today, such as new Anna after old Anna was deleted. A former member shows with "(deleted)".
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Person } from '@workspace/lib/types/public';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const MO = testRef('mo'.padEnd(32, '0'));
const OLD_ANNA = testRef('oldanna'.padEnd(32, '0'));
const ANNA_ADDRESS = testRef('anna@acme.com');

const session = { user: { id: MO, email: 'mo@acme.com', role: 'user' }, isLoading: false };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

// Who the signed-in lookup says each person is, and what the public route says the address's holder is today.
const LOOKUP: Record<string, Person> = {
    [MO]: { kind: 'member', name: 'Mo Visser', email: 'mo@acme.com', avatar: `p/avatar/${MO}` },
    [OLD_ANNA]: { kind: 'former', name: 'Anna Jansen' },
    [ANNA_ADDRESS]: { kind: 'email', email: ANNA_ADDRESS, memberDomain: true },
};
const TODAYS_HOLDER: Record<string, Person> = {
    [ANNA_ADDRESS]: { kind: 'member', name: 'Anna Bakker', email: '', avatar: 'p/avatar/newanna' },
};
beforeEach(() => {
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                const url = String(input instanceof Request ? input.url : input);
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body ?? '{"ids":[]}'));
                if (url.endsWith('/users/lookup'))
                    return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
                if (url.endsWith('/p/users'))
                    return Response.json(Object.fromEntries(ids.map((id) => [id, TODAYS_HOLDER[id]])));
                return Response.json([]);
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
afterEach(() => mock.restore());

const { act, createElement } = await import('react');
const { CreatedByMeta } = await import('../../../components/comments/created-by-meta');
const { AssigneeChip } = await import('../../../components/comments/assignee-chip');

let unmount = async () => {};
afterEach(() => unmount());

async function shown(element: ReturnType<typeof createElement>): Promise<string> {
    let container: HTMLElement;
    ({ unmount, container } = await renderInDocument(element));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    return container.textContent ?? '';
}

test("an old card's creator shows as the plain address, never as today's holder", async () => {
    const text = await shown(createElement(CreatedByMeta, { reference: ANNA_ADDRESS, createdAt: 0 }));
    expect(text).toContain('Created by anna@acme.com');
    expect(text).not.toContain('Anna Bakker');
    expect(document.querySelector('img[src*="newanna"]')).toBeNull();
});

test("a new card's creator shows by name", async () => {
    expect(await shown(createElement(CreatedByMeta, { reference: MO, createdAt: 0 }))).toContain(
        'Created by Mo Visser',
    );
});

test('an assignee who was deleted shows with "(deleted)", and one stored by address as the address', async () => {
    expect(await shown(createElement(AssigneeChip, { reference: OLD_ANNA }))).toContain('Anna Jansen (deleted)');
    await unmount();
    const text = await shown(createElement(AssigneeChip, { reference: ANNA_ADDRESS }));
    expect(text).toContain('anna@acme.com');
    expect(text).not.toContain('Anna Bakker');
});
