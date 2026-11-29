// How a stored reference is shown, such as a Drive item's owner or a team row, by reference for every kind: usePerson
// for one, usePeople for many, such as the names in a history row or the members of a chat. Someone signed in asks the
// lookup, which also knows a former member's name; a visitor on a public link can ask only the public route by id, so a
// former member reads as "Deleted account" there. An outside address may take the name on the viewer's own contact card
// for it, and an own-domain address never takes a name.

import { skipToken, useQueries, useQuery } from '@tanstack/react-query';
import { API_HOST, getPublicAvatarUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { useContacts } from '@workspace/lib/contacts';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName, findContactByEmail } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import { personLabel } from '@workspace/lib/types/public';
import { useCallback } from 'react';
import { fetchPerson, fetchPublicUser } from '../user-batcher';
import { publicUserKeys } from './keys';

type ShownPerson = {
    kind: Person['kind'] | undefined;
    displayName: string;
    resolvedEmail: string;
    avatarSrc: string;
    isLoading: boolean;
};

type ShownName = Pick<ShownPerson, 'displayName' | 'resolvedEmail'>;

export function usePerson(ref: Reference | undefined): ShownPerson {
    const { user, isLoading: isLoadingAuth } = useAuth();
    const signedIn = user !== null;
    const isEmail = parseReference(ref ?? '')?.kind === 'email';
    const { data: contacts, isLoading: isLoadingContacts } = useContacts();
    const { data: person, isLoading } = useQuery({
        queryKey: publicUserKeys.person(ref, signedIn),
        queryFn:
            ref && !isLoadingAuth && (signedIn || !isEmail)
                ? () => (signedIn ? fetchPerson(ref) : askPublicRoute(ref))
                : skipToken,
        staleTime: Infinity,
    });

    return {
        kind: person?.kind,
        ...shown(ref ?? '', person ?? null, contacts ?? []),
        isLoading: isLoadingAuth || isLoading || (isEmail && isLoadingContacts),
    };
}

// Many references at once, such as the people a history row names, each as usePerson shows it. A reference whose
// answer has not come yet is not in the record.
export function usePeople(refs: readonly Reference[]): Record<string, ShownName> {
    const { user, isLoading: isLoadingAuth } = useAuth();
    const signedIn = user !== null;
    const { data: contacts } = useContacts();
    const combine = useCallback(
        (results: { data?: Person | null }[]) =>
            Object.fromEntries(
                refs.flatMap((ref, i) => {
                    const person = results[i]?.data;
                    if (person === undefined) return [];
                    const { displayName, resolvedEmail } = shown(ref, person, contacts ?? []);
                    return [[ref, { displayName, resolvedEmail }]];
                }),
            ),
        [refs, contacts],
    );
    return useQueries({
        queries: refs.map((ref) => ({
            queryKey: publicUserKeys.person(ref, signedIn),
            queryFn:
                !isLoadingAuth && (signedIn || parseReference(ref)?.kind !== 'email')
                    ? () => (signedIn ? fetchPerson(ref) : askPublicRoute(ref))
                    : skipToken,
            staleTime: Infinity,
        })),
        combine,
    });
}

// The public route answers a current member or a team by id, and leaves out everyone else.
async function askPublicRoute(ref: Reference): Promise<Person> {
    const found = await fetchPublicUser(ref);
    if (!found) return { kind: 'nobody' };
    return parseReference(ref)?.kind === 'team'
        ? { kind: 'team', name: found.name, avatar: found.avatar }
        : { kind: 'member', name: found.name, email: found.email, avatar: found.avatar };
}

// An address gets the plain fallback picture: asking for its photo would show whoever holds the address now.
function shown(
    ref: string,
    person: Person | null,
    contacts: readonly Contact[],
): Omit<ShownPerson, 'kind' | 'isLoading'> {
    switch (person?.kind) {
        case 'member':
            return { displayName: person.name, resolvedEmail: person.email, avatarSrc: `${API_HOST}/${person.avatar}` };
        case 'team':
            return { displayName: person.name, resolvedEmail: 'Team', avatarSrc: `${API_HOST}/${person.avatar}` };
        case 'former':
        case 'nobody':
            return { displayName: personLabel(person), resolvedEmail: '', avatarSrc: getPublicAvatarUrl(ref) };
        case 'email': {
            if (person.memberDomain)
                return { displayName: person.email, resolvedEmail: '', avatarSrc: getPublicAvatarUrl('') };
            const card = findContactByEmail(contacts, person.email);
            const displayName = (card && contactFullName(card)) || person.email;
            return { displayName, resolvedEmail: person.email, avatarSrc: getPublicAvatarUrl('') };
        }
        default:
            return {
                displayName: parseReference(ref)?.kind === 'email' ? ref : '',
                resolvedEmail: '',
                avatarSrc: getPublicAvatarUrl(''),
            };
    }
}
