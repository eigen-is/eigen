// A history row names its actor and the people in its details by reference: the viewer as "You", a member by name, a
// former member with "(deleted)", an id nobody knows as "Deleted account" and a guest by address. The lookup and the
// viewer's address book are answered by a fake fetch.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { FileEvent } from '@workspace/lib/types/file-history';
import type { Person } from '@workspace/lib/types/public';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const MEMBER = { id: 'viewer0123456789abcdefghijklmnop', email: 'viewer@acme.com', role: 'user' };
const GUEST = { id: 'guest01234567890abcdefghijklmnop', email: 'jan@other.org', role: 'guest' };
const viewer: { user: typeof MEMBER } = { user: MEMBER };

const ANNA = testRef('anna0123456789abcdefghijklmnopqr');
const LEAVER = testRef('leaver0123456789abcdefghijklmnop');
const NOBODY = testRef('nobody0123456789abcdefghijklmnop');
const TEAM = testRef('team_design0123456789abcdefghijklmnop');
const JAN = testRef('jan@other.org');
const LOOKUP: Record<string, Person> = {
    [MEMBER.id]: { kind: 'member', name: 'Viewer', email: MEMBER.email, avatar: `p/avatar/${MEMBER.id}` },
    [ANNA]: { kind: 'member', name: 'Anna Jansen', email: 'anna@acme.com', avatar: `p/avatar/${ANNA}` },
    [LEAVER]: { kind: 'former', name: 'Anna Jansen' },
    [NOBODY]: { kind: 'nobody' },
    [TEAM]: { kind: 'team', name: 'Design', avatar: `p/avatar/${TEAM}` },
    [JAN]: { kind: 'email', email: JAN, memberDomain: false },
};

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: viewer.user, isAuthenticated: true, isLoading: false }),
    useIsGuest: () => viewer.user.role === 'guest',
}));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));

beforeEach(() => {
    const impl = Object.assign(
        async (input: URL | RequestInfo, init?: RequestInit) => {
            const url = String(input instanceof Request ? input.url : input);
            const ids: string[] = init?.body ? (JSON.parse(String(init.body)) as { ids: string[] }).ids : [];
            if (url.endsWith('/users/lookup'))
                return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
            if (url.includes('/contacts/')) return Response.json([]);
            return Response.json({});
        },
        { preconnect: fetch.preconnect },
    );
    spyOn(globalThis, 'fetch').mockImplementation(impl);
});

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    mock.restore();
    viewer.user = MEMBER;
});

const { createElement } = await import('react');
const { ActivityEventList } = await import('../../../components/drive/activity-event-list');

const path = drivePath({ name: 'Plan.txt', mimeType: 'text/plain' });
const at = new Date('2026-11-01T10:00:00Z');
const edited = (id: string, actor: FileEvent['actor']): FileEvent => ({
    id,
    pathId: path.id,
    pathName: path.name,
    pathType: 'file',
    actor,
    createdAt: at,
    eventType: 'edited',
    details: null,
});

async function rowsOf(events: FileEvent[], until: string): Promise<string[]> {
    let container: HTMLElement | undefined;
    ({ container, unmount } = await renderInDocument(createElement(ActivityEventList, { path, events })));
    const texts = () => [...(container?.querySelectorAll('a') ?? [])].map((row) => row.textContent ?? '');
    await waitUntil(() => texts().join('\n').includes(until), until);
    return texts();
}

test('each actor reads by who the reference is, and the viewer reads as You', async () => {
    const rows = await rowsOf(
        [
            edited('mine', testRef(MEMBER.id)),
            edited('member', ANNA),
            edited('former', LEAVER),
            edited('nobody', NOBODY),
            edited('guest', JAN),
        ],
        'Deleted account',
    );

    expect(rows.map((row) => row.replace(/\d+\s*\w+ ago|just now/, '').trim())).toEqual([
        'You edited',
        'Anna Jansen edited',
        'Anna Jansen (deleted) edited',
        'Deleted account edited',
        'jan@other.org edited',
    ]);
});

test('a guest viewer is You by their address', async () => {
    viewer.user = GUEST;
    const rows = await rowsOf([edited('mine', JAN), edited('member', ANNA)], 'Anna Jansen');

    expect(rows[0]).toStartWith('You edited');
    expect(rows[1]).toStartWith('Anna Jansen edited');
});

test('the people a sharing change and an assignment name read by name, and the viewer as you', async () => {
    const shared: FileEvent = {
        ...edited('shared', ANNA),
        eventType: 'acl-changed',
        details: { added: [testRef(MEMBER.id), TEAM, JAN], removed: [LEAVER] },
    };
    const assigned: FileEvent = {
        ...edited('assigned', ANNA),
        eventType: 'assigned',
        details: { assignee: testRef(MEMBER.id), card: 'Ship it' },
    };
    const rows = await rowsOf([shared, assigned], 'Design');

    expect(rows[0]).toContain('Added Viewer, Design, jan@other.org · Removed Anna Jansen (deleted)');
    expect(rows[1]).toContain('to you');
});

test('a sharing change names the last day an access is open, and the person whose role changed', async () => {
    const shared: FileEvent = {
        ...edited('shared', ANNA),
        eventType: 'acl-changed',
        details: {
            added: [],
            removed: [],
            editors: [LEAVER],
            // The local midnight after 20 January, as the Share dialog saves it.
            generalAccess: { visibility: 'link', expiresAt: new Date(2027, 0, 21).getTime() },
        },
    };
    const rows = await rowsOf([shared], 'Anna Jansen (deleted)');

    expect(rows[0]).toContain(
        'Anyone with the link can view until 20 Jan 2027 · Changed Anna Jansen (deleted) to editor',
    );
});

test("a comment's preview names the people it mentions, and an emote at the viewer reads you by reference", async () => {
    const said = (id: string, preview: string): FileEvent => ({
        ...edited(id, ANNA),
        eventType: 'commented',
        details: { preview },
    });
    const rows = await rowsOf(
        [said('mention', `thanks <@${LEAVER}> and <@${JAN}>`), said('emote', `$wave:${MEMBER.id}`)],
        'Anna Jansen (deleted)',
    );

    expect(rows[0]).toContain('“thanks @Anna Jansen (deleted) and @jan@other.org”');
    expect(rows[1]).toContain('“waves at you.”');
});
