// The internal-only list, such as chat's /invite, holds every team member, whatever their address's domain, and a
// contact card only on the mail domain or on a domain whose members sign in by SSO. A card keeps an address as a phone
// wrote it, and the list offers it in the letters people read.
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { Contact } from '@workspace/lib/types/contact';
import { contactPicture } from '@workspace/lib/types/contact';
import { act, useState } from 'react';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const realContacts = { ...(await import('../../../../core/contacts/hooks/use-contacts')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { email: 'me@example.org' } }),
    useMyReference: () => 'me',
}));
mock.module('@workspace/lib/home', () => ({
    ...realHome,
    useMyTeams: () => ({
        data: [{ id: 't1', members: [{ ref: 'kim-ref', email: 'kim@acme.com', name: 'Kim Téammate' }] }],
    }),
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: { mailDomain: 'example.org', ssoDomains: ['acme.com'] } }),
}));
const card = (id: string, email: string): Contact => ({
    id,
    etag: '1',
    firstName: 'Kim',
    lastName: id,
    email: [email],
    phone: [],
});
const book = [
    card('Mail', 'kim.mail@example.org'),
    card('Sso', 'kim.sso@acme.com'),
    card('Outside', 'Kim@xn--mnchen-3ya.de'),
];
mock.module('../../../../core/contacts/hooks/use-contacts', () => ({
    ...realContacts,
    useContacts: () => ({ data: book, isLoading: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('../../../../core/contacts/hooks/use-contacts', () => realContacts);
});

const { useContactSuggestions } = await import('../../../../core/contacts/hooks/use-contact-suggestions');

async function suggested(onlyInternalMails: boolean, query = 'kim'): Promise<string[]> {
    const { latest, unmount } = await renderHook(
        () => useContactSuggestions(query, onlyInternalMails),
        new QueryClient(),
    );
    await unmount();
    return latest.suggestions.map((suggestion) => suggestion.email);
}

test('an internal-only list keeps a teammate on an SSO domain and a card on the mail or an SSO domain', async () => {
    expect(await suggested(true)).toEqual(['kim@acme.com', 'kim.mail@example.org', 'kim.sso@acme.com']);
    expect(await suggested(false)).toEqual([
        'kim@acme.com',
        'kim.mail@example.org',
        'kim.sso@acme.com',
        'kim@münchen.de',
    ]);
});

test('a card with the `xn--` spelling is found by the domain as people read it', async () => {
    expect(await suggested(false, 'kim@mü')).toEqual(['kim@münchen.de']);
});

test('a teammate and a card are found by a name typed without its accents', async () => {
    book.push({ ...card('Zoë', 'z@example.org'), firstName: 'Renée' });
    try {
        expect(await suggested(false, 'teammate')).toEqual(['kim@acme.com']);
        expect(await suggested(false, 'renee zoe')).toEqual(['z@example.org']);
    } finally {
        book.length = 3;
    }
});

// Cleaning every address of a book of thousands on each key press lags the field.
test('the next letter typed cleans no card again', async () => {
    let type = (_query: string) => {};
    const { unmount } = await renderHook(() => {
        const [query, setQuery] = useState('kim@m');
        type = setQuery;
        return useContactSuggestions(query);
    }, new QueryClient());
    const parsed = spyOn(URL, 'canParse');
    try {
        await act(async () => type('kim@mü'));
        expect(parsed.mock.calls.filter(([url]) => String(url).includes('xn--'))).toEqual([]);
    } finally {
        parsed.mockRestore();
        await unmount();
    }
});

test('a card shows the picture it has in Contacts, whichever of its addresses matched', async () => {
    const ada = { ...card('Ada', 'ada@home.org'), email: ['ada@home.org', 'ada@work.org'] };
    const own = { ...card('Own', 'me@example.org'), eigenId: 'me'.padEnd(32, '0') };
    book.push(ada, own);
    try {
        for (const [query, contact] of [
            ['ada@work', ada],
            ['me@example', own],
        ] as const) {
            const { latest, unmount } = await renderHook(() => useContactSuggestions(query), new QueryClient());
            await unmount();
            expect(latest.suggestions.map(({ avatar }) => avatar)).toEqual([contactPicture(contact, 'example.org')]);
        }
    } finally {
        book.length = 3;
    }
});
