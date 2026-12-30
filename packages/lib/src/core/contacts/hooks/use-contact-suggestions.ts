// Matches what the user types in an address field against the members of their teams and their own contacts,
// for pickers such as the mail and calendar guest fields and the command palette. Team members come first, and
// an address that both lists hold shows once. An internal-only list, such as chat's, keeps every team member and a
// contact only on a member domain: the mail domain or one whose members sign in by SSO.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { usePublicConfig } from '@workspace/lib/public';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { contactAddress, contactFullName, contactPicture } from '@workspace/lib/types/contact';
import { emailReference } from '@workspace/lib/types/owner';
import { textMatcher } from '@workspace/lib/types/search';
import type { MyTeamMember } from '@workspace/lib/types/settings';
import { addressDomain, cleanAddress } from '@workspace/lib/validation';
import { useMemo } from 'react';
import { useContacts } from './use-contacts';

type TeamMemberSuggestion = MyTeamMember & { teamId: string };

export function useContactSuggestions(
    query: string,
    onlyInternalMails: boolean = false,
    // What a list holds already: addresses in any spelling, or references, such as a share list's member ids.
    excludeIds: readonly string[] = [],
): { suggestions: readonly ContactSuggestion[]; isLoading: boolean } {
    const myEmail = cleanAddress(useAuth().user?.email ?? '');
    const myRef = useMyReference();
    const { data: contacts, isLoading: contactsLoading } = useContacts();
    const { data: myTeams } = useMyTeams();
    const config = usePublicConfig().data;
    const domain = config?.mailDomain;
    const ssoDomains = config?.ssoDomains;

    // A member of several teams keeps the first team they are found in, since the palette needs only one team page
    // to open them on.
    const teamMembers = useMemo(() => {
        const members = new Map<string, TeamMemberSuggestion>();
        for (const team of myTeams ?? []) {
            for (const member of team.members) {
                const key = cleanAddress(member.email);
                if (members.has(key)) continue;
                members.set(key, { ...member, teamId: team.id });
            }
        }
        return members;
    }, [myTeams]);

    // Once per book, since cleaning every address on each key press lags a book of thousands.
    const cards = useMemo(
        () => (contacts ?? []).map((contact) => ({ ...contact, email: contact.email.map(cleanAddress) })),
        [contacts],
    );

    const typed = query.split(',').pop()?.trim() ?? '';
    const excluded = useMemo(() => new Set(excludeIds.map((id) => emailReference(id) ?? id)), [excludeIds]);

    const suggestions = useMemo(() => {
        if (typed.length < 2) return [];

        const matches = textMatcher(typed);
        const results: ContactSuggestion[] = [];
        const seenEmails = new Set<string>();

        for (const [emailKey, member] of teamMembers) {
            if (excluded.has(emailKey) || excluded.has(member.ref)) continue;
            if (!matches(member.name, emailKey)) continue;
            if (query.includes(member.email)) continue;

            seenEmails.add(emailKey);
            results.push({
                kind: 'team',
                id: member.email,
                // A user whose own card has no name has an empty account name.
                displayName: member.name || member.email,
                email: member.email,
                teamId: member.teamId,
                ref: member.ref,
            });
        }

        // A list that holds a person by reference also leaves out a contact card with their address, where it is known.
        const refOf = (email: string) => (email === myEmail ? myRef : teamMembers.get(email)?.ref);

        for (const card of cards) {
            const fullName = contactFullName(card);
            const emailMatch = card.email.find((e) => matches(e));
            if (!emailMatch && !matches(fullName)) continue;

            const email = emailMatch || contactAddress(card, domain);
            const emailDomain = addressDomain(email);
            const internal = emailDomain === domain || !!ssoDomains?.includes(emailDomain);
            if (onlyInternalMails && !internal) continue;
            const ref = refOf(email);
            if (excluded.has(email) || (ref && excluded.has(ref))) continue;
            if (query.includes(email)) continue;
            if (seenEmails.has(email)) continue;

            seenEmails.add(email);
            results.push({
                kind: 'personal',
                id: card.id,
                displayName: fullName,
                email,
                avatar: contactPicture(card, domain),
            });
        }

        return results;
    }, [cards, teamMembers, typed, onlyInternalMails, excluded, query, domain, ssoDomains, myEmail, myRef]);

    return { suggestions, isLoading: contactsLoading };
}
