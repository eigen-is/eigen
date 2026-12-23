// A person's row with its mail link, by the real lookup over a fake fetch. A stored own-domain address, such as one
// left in a share, never has an account, so its row offers no address to mail: it would reach today's holder of the
// mailbox. The same address held by the caller itself, such as a contact card's, keeps its link, as does an outside
// address. Only a viewer with a mailbox here gets a mail link at all. A team's row or picture that opens its members is a
// button, which a screen reader calls by the team's name, and it counts them only once they have arrived.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import type { UserItemProps } from '@workspace/ui/components/user/user-item';
import { installHappyDom } from '../../happy-dom';
import { testRef } from '../../reference';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const session = { user: { id: 'viewer'.padEnd(32, '0'), email: 'viewer@acme.com' }, isLoading: false };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));

const OWN_DOMAIN = testRef('old-anna@acme.com');
const OUTSIDER = testRef('jan@other.org');
const TEAM = testRef(teamOwnerId('design'.padEnd(32, '0')));
const LOOKUP: Record<string, Person> = {
    [OWN_DOMAIN]: { kind: 'email', email: OWN_DOMAIN, memberDomain: true },
    [OUTSIDER]: { kind: 'email', email: OUTSIDER, memberDomain: false },
    [TEAM]: { kind: 'team', name: 'Design', avatar: `p/avatar/${TEAM}` },
};

// While held, the lookup never answers.
let lookupHeld = false;
let lookupsAnswered = 0;
// What the team's member list answers.
let teamMembers: Promise<Response>;

beforeEach(() => {
    lookupHeld = false;
    lookupsAnswered = 0;
    teamMembers = Promise.resolve(Response.json([]));
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                if (String(input).endsWith('/p/config'))
                    return Response.json({ mailEnabled: true, mailDomain: 'acme.com' });
                if (String(input).endsWith('/members')) return teamMembers;
                if (!String(input).endsWith('/users/lookup')) return Response.json([]);
                if (lookupHeld) return new Promise<Response>(() => {});
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body));
                lookupsAnswered++;
                return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
const { Image } = window;
afterEach(() => {
    mock.restore();
    window.Image = Image;
});

const { act, createElement } = await import('react');
const { UserAvatar } = await import('../../../components/user/user-avatar');
const { UserItem } = await import('../../../components/user/user-item');

// The row once the lookup has answered: its text, and the address its mail link opens, if it has one.
async function row(props: UserItemProps): Promise<{ text: string; mailTo: string | null }> {
    const { container, unmount } = await renderInDocument(createElement(UserItem, { mailLink: true, ...props }));
    for (let i = 0; i < 50 && lookupsAnswered === 0; i++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    const text = container.textContent ?? '';
    const href = container.querySelector('a')?.getAttribute('href') ?? null;
    await unmount();
    return { text, mailTo: href && new URL(href, 'http://localhost').searchParams.get('to') };
}

test('a stored own-domain address, such as a share entry, shows the address and gets no mail link', async () => {
    expect(await row({ reference: OWN_DOMAIN })).toEqual({ text: OWN_DOMAIN, mailTo: null });
});

test("the same address on the caller's own contact card keeps its mail link", async () => {
    expect(await row({ reference: OWN_DOMAIN, name: 'Anna', email: 'Old-Anna@acme.com' })).toEqual({
        text: `Anna${OWN_DOMAIN}`,
        mailTo: OWN_DOMAIN,
    });
});

test('a stored outside address keeps its mail link', async () => {
    expect((await row({ reference: OUTSIDER })).mailTo).toBe(OUTSIDER);
});

test("a viewer on a sign-in provider's domain has no mailbox here, so no address gets a mail link", async () => {
    session.user.email = 'viewer@sso.example';
    try {
        const { container } = await renderInDocument(createElement(UserItem, { reference: OUTSIDER, mailLink: true }));
        // The address links until the config says who has a mailbox.
        await waitUntil(
            () => container.textContent === OUTSIDER && container.querySelector('a') === null,
            'the address to lose its link',
        );
    } finally {
        session.user.email = 'viewer@acme.com';
    }
});

test("an address shows the caller's name before the lookup answers, so a long list draws at once", async () => {
    lookupHeld = true;
    const { container, unmount } = await renderInDocument(
        createElement(UserItem, { reference: OUTSIDER, name: 'Jan', email: OUTSIDER }),
    );
    expect(container.querySelector('p')?.textContent).toBe('Jan');
    await unmount();
});

test("a member's id waits for the lookup to show a name, in a row that already has their picture", async () => {
    lookupHeld = true;
    const { container, unmount } = await renderInDocument(
        createElement(UserItem, { reference: testRef('anna0123456789abcdefghijklmnopqr') }),
    );
    expect(container.querySelector('p')).toBeNull();
    expect(container.querySelector('[data-slot="avatar"]')?.parentElement?.classList.contains('h-9')).toBe(true);
    await unmount();
});

// A button's name as a browser works it out: its label, else what it holds, a picture by its alt.
function nameOf(button: HTMLButtonElement | null): string {
    const alts = [...(button?.querySelectorAll('img') ?? [])].map((img) => img.alt);
    return button?.getAttribute('aria-label') || [...alts, button?.textContent].join('');
}

test("a team's row that opens its members is named by what it shows, the team's name once", async () => {
    // Radix draws a picture only once it has loaded, and happy-dom loads none.
    window.Image = class extends Image {
        public constructor() {
            super();
            Object.defineProperty(this, 'naturalWidth', { value: 8 });
        }
    };
    const { container } = await renderInDocument(
        createElement(UserItem, { reference: TEAM, label: 'Viewer', popover: true }),
    );
    await waitUntil(
        () => container.querySelector('button img') !== null && container.querySelector('p') !== null,
        "the team's picture and name",
    );
    expect(nameOf(container.querySelector('button'))).toBe('DesignTeamViewer');
});

test("a team's picture that opens its members is named by the team before the picture has loaded", async () => {
    const { container } = await renderInDocument(createElement(UserAvatar, { reference: TEAM, popover: true }));
    await waitUntil(() => nameOf(container.querySelector('button')) === 'Design', "the button to have the team's name");
});

test("a team's popover counts its members only once they have arrived", async () => {
    const answer = Promise.withResolvers<Response>();
    teamMembers = answer.promise;
    const { container, unmount } = await renderInDocument(createElement(UserItem, { reference: TEAM, popover: true }));
    await act(async () => container.querySelector('button')?.click());
    const popover = () => document.querySelector('[data-slot="popover-content"]')?.textContent;
    await waitUntil(() => popover()?.includes('Design') === true, "the team's name in its popover");
    expect(popover()).toBe('Design');

    answer.resolve(Response.json([]));
    await waitUntil(() => popover() === 'Design0 members', 'the count');
    await unmount();
});
