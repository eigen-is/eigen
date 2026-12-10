// Matches what the user types in an address field against the members of their teams and their own contacts,
// for pickers such as the mail and calendar guest fields and the command palette. Team members come first, and
// an address that both lists hold shows once. An internal-only list, such as chat's, keeps every team member and a
// contact only on a member domain: the mail domain or one whose members sign in by SSO.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { usePublicConfig } from '@workspace/lib/public';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { contactAddress, contactFullName, isOnMailDomain } from '@workspace/lib/types/contact';
import { emailReference } from '@workspace/lib/types/owner';
import type { MyTeamMember } from '@workspace/lib/types/settings';
import { addressDomain } from '@workspace/lib/validation';
import { useMemo } from 'react';
import { useContacts } from './use-contacts';

type TeamMemberSuggestion = MyTeamMember & { teamId: string };

export function useContactSuggestions(
    query: string,
    onlyInternalMails: boolean = false,
    // What a list holds already: addresses in any case, or references, such as a share list's member ids.
    excludeIds: readonly string[] = [],
    // Off while the list is not shown, such as in a closed command palette, so the address book is not read.
    enabled: boolean = true,
): { suggestions: readonly ContactSuggestion[]; isLoading: boolean } {
    const myEmail = useAuth().user?.email.toLowerCase();
    const myRef = useMyReference();
    const { data: contacts, isLoading: contactsLoading } = useContacts(enabled);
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
                const key = member.email.toLowerCase();
                if (members.has(key)) continue;
                members.set(key, { ...member, teamId: team.id });
            }
        }
        return members;
    }, [myTeams]);

    const lowerQuery = query.toLowerCase().split(',').pop()?.trim() || '';
    const excluded = useMemo(() => new Set(excludeIds.map((id) => emailReference(id) ?? id)), [excludeIds]);

    const suggestions = useMemo(() => {
        if (lowerQuery.length < 2) return [];

        const results: ContactSuggestion[] = [];
        const seenEmails = new Set<string>();

        for (const [emailKey, member] of teamMembers) {
            if (excluded.has(emailKey) || excluded.has(member.ref)) continue;
            const name = member.name.toLowerCase();
            if (!name.includes(lowerQuery) && !emailKey.includes(lowerQuery)) continue;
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

        if (contacts) {
            for (const contact of contacts) {
                const fullName = contactFullName(contact);
                const nameMatch = fullName.toLowerCase().includes(lowerQuery);
                const emailMatch = contact.email.find((e) => e.toLowerCase().includes(lowerQuery));

                if (!nameMatch && !emailMatch) continue;

                const bestEmail = emailMatch || contactAddress(contact, domain);
                const internal = isOnMailDomain(bestEmail, domain) || !!ssoDomains?.includes(addressDomain(bestEmail));
                if (onlyInternalMails && !internal) continue;
                const emailKey = bestEmail.toLowerCase();
                const ref = refOf(emailKey);
                if (excluded.has(emailKey) || (ref && excluded.has(ref))) continue;
                if (query.includes(bestEmail)) continue;
                if (seenEmails.has(emailKey)) continue;

                seenEmails.add(emailKey);
                results.push({
                    kind: 'personal',
                    id: contact.id,
                    displayName: fullName,
                    email: bestEmail,
                    avatar: contact.avatar,
                });
            }
        }

        return results;
    }, [contacts, teamMembers, lowerQuery, onlyInternalMails, excluded, query, domain, ssoDomains, myEmail, myRef]);

    return { suggestions, isLoading: contactsLoading };
}
