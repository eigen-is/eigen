// How a stored reference is shown, such as a Drive item's owner or a team row, by reference for every kind: usePerson
// for one, usePeople for many, such as the names in a history row or the members of a chat. Someone signed in asks the
// lookup, which also knows a former member's name; a visitor on a public link can ask only the public route by id, so a
// former member reads as "Deleted account" there. An outside address may take the name on a card in the viewer's
// address book, and an own-domain address never takes a name. A card or a typed address is drawn as it is.

import { skipToken, useQueries, useQuery } from '@tanstack/react-query';
import { API_HOST, getPublicAvatarUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { useContacts } from '@workspace/lib/contacts';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName, findContactByEmail } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import type { Person, PlainPerson } from '@workspace/lib/types/public';
import { personLabel } from '@workspace/lib/types/public';
import { useCallback } from 'react';
import { fetchPerson, fetchPublicUser } from '../user-batcher';
import { publicUserKeys } from './keys';

type ShownPerson = {
    displayName: string;
    resolvedEmail: string;
    avatarSrc: string;
};

type ShownKind = { kind: Person['kind'] | undefined };

export function usePerson(ref: Reference | undefined): ShownPerson & ShownKind & { isLoading: boolean } {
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
        ...shownPerson(ref ?? '', person ?? null, contacts ?? []),
        isLoading: isLoadingAuth || isLoading || (isEmail && isLoadingContacts),
    };
}

// Many references at once, such as the people a history row names, each as usePerson shows it. A reference whose
// answer has not come yet is not in the record.
export function usePeople(refs: readonly Reference[]): Record<string, ShownPerson & ShownKind> {
    const { user, isLoading: isLoadingAuth } = useAuth();
    const signedIn = user !== null;
    const { data: contacts } = useContacts();
    const combine = useCallback(
        (results: { data?: Person | null }[]) =>
            Object.fromEntries(
                refs.flatMap((ref, i) => {
                    const person = results[i]?.data;
                    return person === undefined
                        ? []
                        : [[ref, { kind: person?.kind, ...shownPerson(ref, person, contacts ?? []) }]];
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

// How a person the lookup answered is shown, also outside a hook, such as in a toast. An address gets the plain
// fallback picture: asking for its photo would show whoever holds the address now.
export function shownPerson(ref: string, person: Person | null, contacts: readonly Contact[]): ShownPerson {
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

// A person the caller holds as plain values, as usePerson shows one. A card's photo is a path the API serves, or
// already the image, such as the inline photo a vCard preview builds from a card.
export function shownPlainPerson({ name, email, imageUrl }: PlainPerson): ShownPerson {
    const avatarSrc = !imageUrl
        ? getPublicAvatarUrl('')
        : /^(https?|data):/i.test(imageUrl)
          ? imageUrl
          : `${API_HOST}/${imageUrl}`;
    return { displayName: name || email, resolvedEmail: email, avatarSrc };
}

// The public route answers a current member or a team by id, and leaves out everyone else. It gives no address, so a
// visitor sees a member's name and photo only.
async function askPublicRoute(ref: Reference): Promise<Person> {
    const found = await fetchPublicUser(ref);
    if (!found) return { kind: 'nobody' };
    return parseReference(ref)?.kind === 'team'
        ? { kind: 'team', name: found.name, avatar: found.avatar }
        : { kind: 'member', name: found.name, email: '', avatar: found.avatar };
}
