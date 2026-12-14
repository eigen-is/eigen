// Your own card, which Delete leaves out, is the one linked to your account, not a copy that carries your email. Mail
// and chat leave out either, since a card with your email in any case and with stray spaces reaches you. Assign label
// is a set of toggles, so the menu stays open after one and a second label is one click away. Start chat goes to the
// card's address on the own mail domain, where the person is a member, before an outside one listed first.
import { afterAll, expect, mock, test } from 'bun:test';
import type { AuthUser } from '@workspace/lib/types/auth';
import type { Contact } from '@workspace/lib/types/contact';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

// The rule shares a file with the menu, which loads Radix: the later files get it as it loads here.
installHappyDom();

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }) }));
const chatsStarted: string[] = [];
const realChat = { ...(await import('@workspace/lib/chat')) };
mock.module('@workspace/lib/chat', () => ({
    ...realChat,
    useStartChatWith: () => async (email: string) => {
        chatsStarted.push(email);
        return 'opened';
    },
}));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useHasMailbox: () => true,
    usePublicConfig: () => ({ data: { mailDomain: 'test.eigen.is' } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/chat', () => realChat);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createElement } = await import('react');
const { clickRow, openSubmenu, renderOpenMenu } = await import('@workspace/ui/test/menu-rows');
const { isOwnCard, reachesYou, useContactMenu } = await import('../../../components/contacts/contact-menu');

const user: AuthUser = {
    id: 'u1',
    email: 'me@test.eigen.is',
    name: 'Me',
    emailVerified: true,
    createdAt: new Date('2026-10-01'),
    updatedAt: new Date('2026-10-01'),
};
const card = (p: Partial<Contact>): Contact => ({
    id: 'c1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: [],
    phone: [],
    etag: 'e1',
    ...p,
});

test('your own card is the one linked to your account, never a copy with your email', () => {
    expect(isOwnCard(card({ eigenId: 'u1' }), user)).toBe(true);
    expect(isOwnCard(card({ email: [user.email] }), user)).toBe(false);
    expect(isOwnCard(card({}), null)).toBe(false);
});

test('a card linked to your account reaches you, whatever its emails', () => {
    expect(reachesYou(card({ eigenId: 'u1' }), user)).toBe(true);
});

test('a card with your email reaches you, in any case and with spaces around it', () => {
    expect(reachesYou(card({ email: ['ada@example.com', '  ME@Test.Eigen.is '] }), user)).toBe(true);
});

test('a card with your email reaches you in either spelling of its domain', () => {
    const me = { ...user, email: 'me@xn--mnchen-3ya.de' };
    expect(reachesYou(card({ email: ['me@münchen.de'] }), me)).toBe(true);
});

test("someone else's card does not reach you", () => {
    expect(reachesYou(card({ eigenId: 'u2', email: ['ada@example.com'] }), user)).toBe(false);
});

test('signed out, or with no email of your own, no card reaches you, not even a blank one', () => {
    expect(reachesYou(card({ email: [''] }), null)).toBe(false);
    expect(reachesYou(card({ email: ['', ' '] }), { ...user, email: '' })).toBe(false);
});

test('a label toggle leaves the menu open', async () => {
    const toggled: string[] = [];
    const close = mock(() => {});
    function Menu() {
        return useContactMenu().renderItems([card({})], close, {
            labels: [{ id: 'work', name: 'Work', color: '#888888' }],
            onToggleLabel: (_contacts, labelId) => toggled.push(labelId),
        });
    }
    const { unmount } = await renderOpenMenu(createElement(Menu));
    await openSubmenu('Assign label');
    await clickRow('Work');
    expect(toggled).toEqual(['work']);
    expect(close).not.toHaveBeenCalled();
    await unmount();
});

test("Start chat goes to the card's own-domain address, though an outside one is listed first", async () => {
    function Menu() {
        return useContactMenu().renderItems([card({ email: ['bob@gmail.com', 'bob@test.eigen.is'] })], () => {}, {});
    }
    const { unmount } = await renderOpenMenu(createElement(Menu));
    await clickRow('Start chat');
    expect(chatsStarted).toEqual(['bob@test.eigen.is']);
    await unmount();
});

// An imported card's address is free text, and a chat or a mail to it could only fail.
test('a card whose address is no address has no Start chat or Send email, and a selection leaves it out', async () => {
    const homeless = card({ id: 'c2', email: ['turing at home'] });
    const renderRows = async (contacts: Contact[]) => {
        const Menu = () => useContactMenu().renderItems(contacts, () => {}, { onEdit: () => {} });
        const { unmount } = await renderOpenMenu(createElement(Menu));
        const rows = [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent?.trim());
        await unmount();
        return rows;
    };
    expect(await renderRows([homeless])).toEqual(['Edit']);
    expect(await renderRows([homeless, card({ email: ['ada@example.com'] })])).toEqual(['Send email', 'Start chat']);
});
