// How usePerson shows each kind of reference, for a signed-in viewer and for a visitor on a public link, with the
// lookup routes and the viewer's address book answered by a fake fetch, and when the caller's own name, photo and
// address for the person count: for an address or no reference only, after the viewer's card. An address has
// something to show before the lookup answers, so it never reads as loading; a member's id does. The address book loads
// only for an address, the one kind a card can name.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { API_HOST } from '@workspace/lib/api';
import { userColor } from '@workspace/lib/constants/colors';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import { drawnAvatar } from '@workspace/lib/types/public';
import { installHappyDom } from '../../../happy-dom';
import { waitUntil } from '../../../wait-until';

installHappyDom();

const VIEWER = { id: 'viewer0123456789abcdefghijklmnop', email: 'viewer@acme.com', name: 'Viewer', role: 'user' };
const auth: { user: typeof VIEWER | null } = { user: VIEWER };

const realAuthContextModule = await import('../../../../core/auth/auth-context');
mock.module('../../../../core/auth/auth-context', () => ({
    useAuth: () => ({ user: auth.user, isAuthenticated: auth.user !== null, isLoading: false }),
}));

afterAll(() => {
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
});

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is no reference`);
    return parsed.ref;
}

const ANNA = ref('anna0123456789abcdefghijklmnopqr');
const LEAVER = ref('leaver0123456789abcdefghijklmnop');
const NOBODY = ref('nobody0123456789abcdefghijklmnop');
const TEAM = ref('team_design0123456789abcdefghijklmnop');
const OUTSIDER = ref('jan@other.org');
const STRANGER = ref('piet@other.org');
const OWN_DOMAIN = ref('old-anna@acme.com');
const BOSS = ref('boss@client.org');

const LOOKUP: Record<string, Person> = {
    [ANNA]: { kind: 'member', name: 'Anna Jansen', email: 'anna@acme.com', avatar: `p/avatar/${ANNA}` },
    [LEAVER]: { kind: 'former', name: 'Anna Jansen' },
    [NOBODY]: { kind: 'nobody' },
    [TEAM]: { kind: 'team', name: 'Design', avatar: `p/avatar/${TEAM}` },
    [OUTSIDER]: { kind: 'email', email: OUTSIDER, memberDomain: false },
    [STRANGER]: { kind: 'email', email: STRANGER, memberDomain: false },
    [OWN_DOMAIN]: { kind: 'email', email: OWN_DOMAIN, memberDomain: true },
    [BOSS]: { kind: 'email', email: BOSS, memberDomain: false },
};
// The public route knows only current members and teams, by id, and gives no address.
const PUBLIC: Record<string, Person> = {
    [ANNA]: { kind: 'member', name: 'Anna Jansen', email: '', avatar: `p/avatar/${ANNA}` },
    [TEAM]: { kind: 'team', name: 'Design', avatar: `p/avatar/${TEAM}` },
};
const CARDS = [
    { id: 'c1', firstName: 'Jan', lastName: 'Card', email: [OUTSIDER], etag: 'e1' },
    { id: 'c2', firstName: 'New', lastName: 'Holder', email: [OWN_DOMAIN], etag: 'e2' },
    // The viewer's own card, with a second address that is someone else's.
    {
        id: 'c3',
        firstName: 'Viewer',
        lastName: 'Self',
        email: [VIEWER.email, BOSS],
        eigenId: VIEWER.id,
        avatar: 'contacts/avatar/self.jpg',
        etag: 'e3',
    },
];

const BOOK = `/contacts/${VIEWER.id}/contacts`;

let asked: string[] = [];
// While held, the lookup never answers.
let lookupHeld = false;

beforeEach(() => {
    asked = [];
    lookupHeld = false;
    const impl = Object.assign(
        async (input: URL | RequestInfo, init?: RequestInit) => {
            const url = String(input instanceof Request ? input.url : input);
            asked.push(new URL(url).pathname);
            const ids: string[] = init?.body ? (JSON.parse(String(init.body)) as { ids: string[] }).ids : [];
            if (/\/(users\/lookup|p\/users)$/.test(url) && lookupHeld) return new Promise<Response>(() => {});
            if (url.endsWith('/users/lookup'))
                return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
            if (url.endsWith('/p/users')) {
                return Response.json(Object.fromEntries(ids.map((id) => [id, PUBLIC[id] ?? { kind: 'nobody' }])));
            }
            if (url.endsWith(BOOK)) return Response.json(CARDS);
            return new Response('Not found', { status: 404 });
        },
        { preconnect: fetch.preconnect },
    );
    spyOn(globalThis, 'fetch').mockImplementation(impl);
});

afterEach(() => {
    mock.restore();
    auth.user = VIEWER;
});

// A client passed in carries its cache from one render to the next, as one page does.
async function shown(
    reference: Reference | undefined,
    given: { name?: string; avatar?: string; email?: string } = {},
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
    const { act } = await import('react');
    const { seen, unmount } = await render(reference, given, queryClient);
    await waitUntil(() => seen.latest?.isLoading === false && queryClient.isFetching() === 0, `${reference} to load`);
    // An address never reads as loading, so the render of the lookup's answer, a turn after it lands, is waited for too.
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    await unmount();
    const latest = seen.latest;
    if (!latest) throw new Error('never rendered');
    return { displayName: latest.displayName, resolvedEmail: latest.resolvedEmail, avatarSrc: latest.avatarSrc };
}

async function render(
    reference: Reference | undefined,
    given: { name?: string; avatar?: string; email?: string },
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const { usePerson } = await import('../../../../core/public/hooks/use-person');

    const seen: { latest: ReturnType<typeof usePerson> | null } = { latest: null };
    function Harness() {
        seen.latest = usePerson(reference, given);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Harness, null)));
    });
    return { seen, unmount: () => act(() => root.unmount()) };
}

async function shownPeople(references: readonly Reference[]) {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClientProvider } = await import('@tanstack/react-query');
    const { usePeople } = await import('../../../../core/public/hooks/use-person');

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seen: { latest: ReturnType<typeof usePeople> | null } = { latest: null };
    function Harness() {
        seen.latest = usePeople(references);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
        root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Harness, null)));
    });
    await waitUntil(
        () => Object.keys(seen.latest ?? {}).length === references.length && queryClient.isFetching() === 0,
        `${references.join(', ')} to load`,
    );
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    await act(() => root.unmount());
    return seen.latest;
}

describe('usePerson, signed in', () => {
    test("a member's id shows today's name, photo and address", async () => {
        expect(await shown(ANNA)).toEqual({
            displayName: 'Anna Jansen',
            resolvedEmail: 'anna@acme.com',
            avatarSrc: `${API_HOST}/p/avatar/${ANNA}`,
        });
        expect(asked).toContain('/users/lookup');
        expect(asked).not.toContain('/p/users');
    });

    test("a former member's id shows the name with (deleted), and no address", async () => {
        expect(await shown(LEAVER)).toMatchObject({ displayName: 'Anna Jansen (deleted)', resolvedEmail: '' });
    });

    test('an id nobody knows shows Deleted account', async () => {
        expect(await shown(NOBODY)).toMatchObject({ displayName: 'Deleted account', resolvedEmail: '' });
    });

    test("an outside address shows the name on the viewer's own card, or the address", async () => {
        expect(await shown(OUTSIDER)).toMatchObject({ displayName: 'Jan Card', resolvedEmail: OUTSIDER });
        expect(await shown(STRANGER)).toMatchObject({ displayName: STRANGER, resolvedEmail: STRANGER });
    });

    test("an address on the viewer's own card does not take the viewer's name or photo", async () => {
        const boss = await shown(BOSS);
        expect(boss).toMatchObject({ displayName: BOSS, resolvedEmail: BOSS });
        expect(boss.avatarSrc).not.toContain('self.jpg');
    });

    test('a stored own-domain address shows the plain address and gives no address to mail, card or photo', async () => {
        const own = await shown(OWN_DOMAIN);
        expect(own).toMatchObject({ displayName: OWN_DOMAIN, resolvedEmail: '' });
        expect(own.avatarSrc).not.toContain(encodeURIComponent(OWN_DOMAIN));
    });

    test("a team shows the team's name", async () => {
        expect(await shown(TEAM)).toMatchObject({ displayName: 'Design', avatarSrc: `${API_HOST}/p/avatar/${TEAM}` });
    });
});

describe('the address book, read only to name an address', () => {
    test('a member, a former member and a team load no address book', async () => {
        await shown(ANNA);
        await shown(LEAVER);
        await shown(TEAM);
        expect(asked).toContain('/users/lookup');
        expect(asked).not.toContain(BOOK);
    });

    test('an address loads the address book', async () => {
        await shown(OUTSIDER);
        expect(asked).toContain(BOOK);
    });

    test('many people load it only when one of them is an address', async () => {
        await shownPeople([ANNA, TEAM]);
        expect(asked).not.toContain(BOOK);
        expect(await shownPeople([ANNA, OUTSIDER])).toMatchObject({
            [ANNA]: { displayName: 'Anna Jansen' },
            [OUTSIDER]: { displayName: 'Jan Card' },
        });
        expect(asked).toContain(BOOK);
    });
});

describe('usePerson before the lookup answers', () => {
    test("an address is not loading and shows the caller's name", async () => {
        lookupHeld = true;
        const { seen, unmount } = await render(OUTSIDER, { name: 'Jan' });
        expect(seen.latest).toMatchObject({ isLoading: false, displayName: 'Jan' });
        await unmount();
    });

    test("a member's id is loading", async () => {
        lookupHeld = true;
        const { seen, unmount } = await render(ANNA, {});
        expect(seen.latest?.isLoading).toBe(true);
        await unmount();
    });

    // A photo that changed with the answer would load a second picture over the first.
    test.each([
        ['a member', ANNA, VIEWER],
        ['a former member', LEAVER, VIEWER],
        ['an id nobody knows', NOBODY, VIEWER],
        ['a team', TEAM, VIEWER],
        ['a member, to a visitor', ANNA, null],
        ['a former member, to a visitor', LEAVER, null],
    ])('%s has the photo they keep once it answers', async (_who, reference, viewer) => {
        auth.user = viewer;
        lookupHeld = true;
        const { seen, unmount } = await render(reference, {});
        const before = seen.latest?.avatarSrc;
        await unmount();
        lookupHeld = false;
        expect(before).toBe((await shown(reference)).avatarSrc);
    });
});

describe('usePerson, a visitor on a public link', () => {
    test('asks the public route by id: a member by name, a former member as Deleted account', async () => {
        auth.user = null;
        expect(await shown(ANNA)).toMatchObject({ displayName: 'Anna Jansen', resolvedEmail: '' });
        expect(await shown(LEAVER)).toMatchObject({ displayName: 'Deleted account', resolvedEmail: '' });
        expect(await shown(TEAM)).toMatchObject({ displayName: 'Design' });
        expect(asked).not.toContain('/users/lookup');
    });

    test('an address asks no route and shows the plain address, so no holder of it is named', async () => {
        auth.user = null;
        expect(await shown(OUTSIDER)).toMatchObject({ displayName: OUTSIDER, resolvedEmail: '' });
        expect(await shown(OWN_DOMAIN)).toMatchObject({ displayName: OWN_DOMAIN, resolvedEmail: '' });
        expect(asked).toEqual([]);
    });

    test('signing in without a reload asks the signed-in lookup for the same reference', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        auth.user = null;
        expect(await shown(LEAVER, {}, queryClient)).toMatchObject({ displayName: 'Deleted account' });
        auth.user = VIEWER;
        expect(await shown(LEAVER, {}, queryClient)).toMatchObject({ displayName: 'Anna Jansen (deleted)' });
        expect(asked).toContain('/p/users');
        expect(asked).toContain('/users/lookup');
    });
});

describe("usePerson with the caller's own name and photo", () => {
    test("an address no card names shows the caller's name, such as a mail header's, over the address", async () => {
        expect(await shown(STRANGER, { name: 'Piet from the header' })).toMatchObject({
            displayName: 'Piet from the header',
            resolvedEmail: STRANGER,
        });
    });

    test("the viewer's card for an address names it before the caller's name", async () => {
        expect(await shown(OUTSIDER, { name: 'Jan from the header' })).toMatchObject({ displayName: 'Jan Card' });
    });

    test("a member, a team and a former member ignore the caller's name and photo", async () => {
        const given = { name: 'Forged Name', avatar: 'contacts/avatars/forged.webp' };
        expect(await shown(ANNA, given)).toEqual({
            displayName: 'Anna Jansen',
            resolvedEmail: 'anna@acme.com',
            avatarSrc: `${API_HOST}/p/avatar/${ANNA}`,
        });
        expect(await shown(TEAM, given)).toMatchObject({ displayName: 'Design' });
        expect(await shown(LEAVER, given)).toMatchObject({ displayName: 'Anna Jansen (deleted)' });
    });

    test("an own-domain address shows the caller's name, never a card's or a photo by address", async () => {
        const own = await shown(OWN_DOMAIN, { name: 'Anna from the header' });
        expect(own).toEqual({
            displayName: 'Anna from the header',
            resolvedEmail: '',
            avatarSrc: drawnAvatar(OWN_DOMAIN),
        });
        expect(asked).not.toContain('/p/users');
    });

    test('an own-domain address gives its address only when the caller holds that address itself', async () => {
        expect(await shown(OWN_DOMAIN, { email: OWN_DOMAIN })).toMatchObject({ resolvedEmail: OWN_DOMAIN });
        expect(await shown(OWN_DOMAIN, { email: 'Old-Anna@ACME.com' })).toMatchObject({ resolvedEmail: OWN_DOMAIN });
        expect(await shown(OWN_DOMAIN, { email: 'other@acme.com' })).toMatchObject({ resolvedEmail: '' });
    });

    test("a visitor gets an address to mail only when the caller holds it, as a card's", async () => {
        auth.user = null;
        expect(await shown(OUTSIDER, { email: OUTSIDER })).toMatchObject({ resolvedEmail: OUTSIDER });
        expect(await shown(OUTSIDER, { email: STRANGER })).toMatchObject({ resolvedEmail: '' });
    });

    test("a visitor sees an address by the caller's name", async () => {
        auth.user = null;
        expect(await shown(OUTSIDER, { name: 'Jan from the header' })).toMatchObject({
            displayName: 'Jan from the header',
        });
    });

    test("no reference, such as a card with no address, shows the caller's name and photo", async () => {
        expect(await shown(undefined, { name: 'Ada', avatar: 'contacts/avatars/abc.webp' })).toEqual({
            displayName: 'Ada',
            resolvedEmail: '',
            avatarSrc: `${API_HOST}/contacts/avatars/abc.webp`,
        });
    });
});

describe("the caller's photo of an address", () => {
    const photo = async (avatar?: string) => (await shown(OUTSIDER, { avatar })).avatarSrc;

    test('a relative cache path is served by the API', async () => {
        expect(await photo('contacts/avatars/abc.webp')).toBe(`${API_HOST}/contacts/avatars/abc.webp`);
    });

    test('an absolute URL and an inline data: photo are the image itself', async () => {
        expect(await photo('https://cdn.example.com/ada.png')).toBe('https://cdn.example.com/ada.png');
        expect(await photo('data:image/jpeg;base64,AAAA')).toBe('data:image/jpeg;base64,AAAA');
    });

    test('no photo is a square in the color of the address, drawn here so no URL holds the address', async () => {
        const picture = await photo();
        expect(picture).toStartWith('data:image/svg+xml,');
        expect(decodeURIComponent(picture)).toContain(userColor(OUTSIDER));
    });

    test('without an address the picture is drawn from the name, and without either it is the generic one', async () => {
        const ada = await shown(undefined, { name: 'Ada' });
        expect(ada.avatarSrc).toBe(drawnAvatar('Ada'));
        expect((await shown(undefined)).avatarSrc).toBe(`${API_HOST}/p/avatar/`);
    });
});
