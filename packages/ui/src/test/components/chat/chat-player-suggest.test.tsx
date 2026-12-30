// The people list under a chat composer lists each room member once, by reference, though the user's contacts and
// teams know the same person: an /invite's suggestions leave out who is in the room already.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { RoomMember } from '@workspace/lib/types/chat';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const BOB = testRef('bob0123456789abcdefghijklmnopqrs');
const CAROL = testRef('carol0123456789abcdefghijklmnopq');
const NAMES: Record<string, string> = { [BOB]: 'Bob Jansen', [CAROL]: 'Carol Smit' };
const ROOM: RoomMember[] = [{ ref: BOB, email: 'bob@acme.com', displayName: 'Bób Jansen' }];
// What the address suggestions know: Bob as a team member and Carol, each by reference.
const CAROL_EMAIL = 'carol@xn--mnchen-3ya.de';
const KNOWN: ContactSuggestion[] = [
    { kind: 'team', id: 'bob@acme.com', displayName: 'Bob Jansen', email: 'bob@acme.com', ref: BOB, teamId: 't' },
    { kind: 'team', id: CAROL_EMAIL, displayName: 'Carol Smit', email: CAROL_EMAIL, ref: CAROL, teamId: 't' },
];

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContactSuggestions: (_query: string, _onlyInternalMails?: boolean, excludeIds: readonly string[] = []) => ({
        suggestions: KNOWN.filter((s) => !excludeIds.includes(s.ref ?? s.email)),
        isLoading: false,
    }),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: (ref?: Reference) => ({
        kind: 'member',
        displayName: NAMES[ref ?? ''] ?? '',
        resolvedEmail: '',
        avatarSrc: '',
        isLoading: false,
    }),
}));
afterAll(() => {
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { createElement } = await import('react');
const { ChatPlayerSuggest } = await import('../../../components/chat/chat-player-suggest');

async function namesListed(query: string) {
    const { container, unmount } = await renderInDocument(
        createElement(ChatPlayerSuggest, {
            query,
            roomMembers: ROOM,
            onSelect: () => {},
            visible: true,
            selectedIndex: 0,
            onItemsChange: () => {},
            includeContacts: true,
        }),
    );
    const rows = [...container.querySelectorAll('li')].map((row) => row.textContent);
    await unmount();
    return rows;
}

test("an /invite lists a room member once and offers the people who aren't in the room", async () => {
    expect(await namesListed('')).toEqual(['Bob Jansen', 'Carol Smit']);
});

test('an /invite of a whole address shows no list, in either spelling of its domain', async () => {
    expect(await namesListed('carol@xn--mnchen-3ya.de')).toEqual([]);
    expect(await namesListed('carol@münchen.de')).toEqual([]);
});

test('a room member is found by a name typed without its accents', async () => {
    expect(await namesListed('bob jan')).toEqual(['Bob Jansen', 'Carol Smit']);
});
