// How a stored reference is shown, such as a Drive item's owner or a team row: usePerson for one, usePeople for many,
// such as the members of a chat. Someone signed in asks the lookup, which also knows a former member's name; a visitor
// on a public link asks the public route, which names only members and teams. An address takes the name on the
// viewer's card, so only an address loads the address book. A caller may give the name, photo and address it holds
// itself, such as a mail header's: they count only for an address or no reference, after the viewer's card.

import { queryOptions, skipToken, useQueries, useQuery } from '@tanstack/react-query';
import { API_HOST, getPublicAvatarUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { useContacts } from '@workspace/lib/contacts';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName, findContactByEmail } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { emailReference, parseReference, referenceKind } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import { personLabel, seedAvatarId } from '@workspace/lib/types/public';
import { useCallback } from 'react';
import { fetchPerson, fetchPersonForVisitor } from '../user-batcher';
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
    const { data: contacts } = useContacts(isEmail);
    const { data: person, isLoading } = useQuery(personQuery(ref, signedIn, isLoadingAuth));

    return {
        kind: person?.kind,
        ...shownPerson(ref ?? '', person ?? null, contacts ?? [], given),
        // An address shows the caller's name, or itself, until the lookup answers, so a list of thousands draws at
        // once instead of a loader per row; a member's or a team's name has nothing to show before it.
        isLoading: !isEmail && (isLoadingAuth || isLoading),
    };
}

// Many references at once, such as the people a history row names, each as usePerson shows it. A reference whose
// answer has not come yet is not in the record.
export function usePeople(refs: readonly Reference[]): Record<string, ShownPerson & ShownKind> {
    const { user, isLoading: isLoadingAuth } = useAuth();
    const signedIn = user !== null;
    const { data: contacts } = useContacts(refs.some((ref) => referenceKind(ref) === 'email'));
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
    return useQueries({ queries: refs.map((ref) => personQuery(ref, signedIn, isLoadingAuth)), combine });
}

// A visitor asks nothing for an address, which the public route never answers.
function personQuery(ref: Reference | undefined, signedIn: boolean, isLoadingAuth: boolean) {
    return queryOptions({
        queryKey: publicUserKeys.person(ref, signedIn),
        queryFn:
            ref && !isLoadingAuth && (signedIn || referenceKind(ref) !== 'email')
                ? () => (signedIn ? fetchPerson(ref) : fetchPersonForVisitor(ref))
                : skipToken,
        staleTime: Infinity,
    });
}

// How a person the lookup answered is shown, also outside a hook, such as in a toast. An address is named by the
// viewer's card, else by the caller's name, and gets the caller's photo or a picture drawn from the address: asking for
// its photo would show whoever holds the address now. A stored own-domain address takes no card's name and gives no
// address to mail, which would reach today's holder of the mailbox; only an address the caller holds itself gives one.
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
                avatarSrc: givenAvatar(ref, given),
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
                avatarSrc: givenAvatar(ref, given),
            };
        }
    }
}

function givenEmail(ref: string, { email }: GivenPerson): string {
    return emailReference(email ?? '') === ref ? ref : '';
}

// With no photo, a person has the same picture wherever their address shows, and without an address one from their name.
function givenAvatar(ref: string, { avatar, email, name }: GivenPerson): string {
    if (!avatar) {
        const drawnFrom = ref || emailReference(email ?? '') || name?.trim();
        return getPublicAvatarUrl(drawnFrom ? seedAvatarId(drawnFrom) : '');
    }
    return /^(https?|data):/i.test(avatar) ? avatar : `${API_HOST}/${avatar}`;
}
