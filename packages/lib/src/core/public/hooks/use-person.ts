// How a stored reference is shown, such as a Drive item's owner or a team row, by reference for every kind: usePerson
// for one, usePeople for many, such as the names in a history row or the members of a chat. Someone signed in asks the
// lookup, which also knows a former member's name; a visitor on a public link can ask only the public route by id, so a
// former member reads as "Deleted account" there. A caller may give the name, photo and address it holds itself, such
// as a mail header's or a contact card's: they count only for an address or no reference, after the viewer's card.

import { skipToken, useQueries, useQuery } from '@tanstack/react-query';
import { API_HOST, getPublicAvatarUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { useContacts } from '@workspace/lib/contacts';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName, findContactByEmail } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { emailReference, parseReference, referenceKind } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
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

// What the caller holds of a person itself, such as a contact card or a mail header. A photo is a path the API serves,
// or already the image, such as the inline photo a vCard preview builds from a card.
type GivenPerson = { name?: string; avatar?: string; email?: string };

export function usePerson(
    ref: Reference | undefined,
    given: GivenPerson = {},
): ShownPerson & ShownKind & { isLoading: boolean } {
    const { user, isLoading: isLoadingAuth } = useAuth();
    const signedIn = user !== null;
    const isEmail = ref !== undefined && referenceKind(ref) === 'email';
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
        ...shownPerson(ref ?? '', person ?? null, contacts ?? [], given),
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
                !isLoadingAuth && (signedIn || referenceKind(ref) !== 'email')
                    ? () => (signedIn ? fetchPerson(ref) : askPublicRoute(ref))
                    : skipToken,
            staleTime: Infinity,
        })),
        combine,
    });
}

// How a person the lookup answered is shown, also outside a hook, such as in a toast. An address is named by the
// viewer's card, else by the caller's name, and gets the caller's photo or the generic picture: asking for its photo
// would show whoever holds the address now. A stored own-domain address takes no card's name and gives no address to
// mail, which would reach today's holder of the mailbox; only an address the caller holds itself gives one.
export function shownPerson(
    ref: string,
    person: Person | null,
    contacts: readonly Contact[],
    given: GivenPerson = {},
): ShownPerson {
    switch (person?.kind) {
        case 'member':
            return { displayName: person.name, resolvedEmail: person.email, avatarSrc: `${API_HOST}/${person.avatar}` };
        case 'team':
            return { displayName: person.name, resolvedEmail: 'Team', avatarSrc: `${API_HOST}/${person.avatar}` };
        case 'former':
        case 'nobody':
            return { displayName: personLabel(person), resolvedEmail: '', avatarSrc: getPublicAvatarUrl(ref) };
        case 'email': {
            const card = person.memberDomain ? undefined : findContactByEmail(contacts, person.email);
            return {
                displayName: (card && contactFullName(card)) || given.name || person.email,
                resolvedEmail: person.memberDomain ? givenEmail(ref, given) : person.email,
                avatarSrc: givenAvatar(given),
            };
        }
        default: {
            // No answer yet, and none for a visitor's address: a member's or a team's name waits for it.
            const kind = parseReference(ref)?.kind;
            if (ref && kind !== 'email')
                return { displayName: '', resolvedEmail: '', avatarSrc: getPublicAvatarUrl('') };
            return {
                displayName: given.name || ref,
                resolvedEmail: givenEmail(ref, given),
                avatarSrc: givenAvatar(given),
            };
        }
    }
}

function givenEmail(ref: string, { email }: GivenPerson): string {
    return emailReference(email ?? '') === ref ? ref : '';
}

function givenAvatar({ avatar }: GivenPerson): string {
    if (!avatar) return getPublicAvatarUrl('');
    return /^(https?|data):/i.test(avatar) ? avatar : `${API_HOST}/${avatar}`;
}

// The public route answers a current member or a team by id, and leaves out everyone else. It gives no address, so a
// visitor sees a member's name and photo only.
async function askPublicRoute(ref: Reference): Promise<Person> {
    const found = await fetchPublicUser(ref);
    if (!found) return { kind: 'nobody' };
    return referenceKind(ref) === 'team'
        ? { kind: 'team', name: found.name, avatar: found.avatar }
        : { kind: 'member', name: found.name, email: '', avatar: found.avatar };
}
