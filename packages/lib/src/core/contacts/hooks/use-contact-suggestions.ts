// Matches what the user types in an address field against the members of their teams and their own contacts,
// for pickers such as the mail and calendar guest fields and the command palette. Team members come first, and
// an address that both lists hold shows once.

import { useMyTeams } from '@workspace/lib/home';
import { usePublicConfig } from '@workspace/lib/public';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { contactFullName } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { useMemo } from 'react';
import { useContacts } from './use-contacts';

type TeamMemberSuggestion = { ref: Reference; email: string; name: string; teamId: string };

export function useContactSuggestions(
    query: string,
    onlyInternalMails: boolean = false,
    // What a list holds already: addresses in any case, or references, such as a share list's member ids.
    excludeIds: readonly string[] = [],
): { suggestions: readonly ContactSuggestion[]; isLoading: boolean } {
    const { data: contacts, isLoading: contactsLoading } = useContacts();
    const { data: myTeams } = useMyTeams();
    const { data: config } = usePublicConfig();
    // An internal address is one on the server's own mail domain.
    const domain = config?.mailDomain;

    // A member of several teams keeps the first team they are found in, since the palette needs only one team page
    // to open them on.
    const teamMembers = useMemo(() => {
        if (!myTeams) return new Map<string, TeamMemberSuggestion>();
        const members = new Map<string, TeamMemberSuggestion>();
        for (const team of myTeams) {
            for (const member of team.members) {
                const key = member.email.toLowerCase();
                if (members.has(key)) continue;
                members.set(key, { ref: member.ref, email: member.email, name: member.name, teamId: team.id });
            }
        }
        return members;
    }, [myTeams]);

    const lowerQuery = query.toLowerCase().split(',').pop()?.trim() || '';
    // A reference keeps its case and an address matches in any, so each value is held as it is and in lower case.
    const excluded = useMemo(() => new Set(excludeIds.flatMap((id) => [id, id.toLowerCase()])), [excludeIds]);

    const suggestions = useMemo(() => {
        if (!lowerQuery || lowerQuery.length < 2) return [];

        const results: ContactSuggestion[] = [];
        const seenEmails = new Set<string>();

        for (const [emailKey, member] of teamMembers) {
            if (excluded.has(emailKey) || excluded.has(member.ref)) continue;
            const name = member.name.toLowerCase();
            if (!name.includes(lowerQuery) && !emailKey.includes(lowerQuery)) continue;
            if (onlyInternalMails && !emailKey.endsWith(`@${domain}`)) continue;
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

        if (contacts) {
            for (const contact of contacts) {
                const fullName = contactFullName(contact);
                const nameMatch = fullName.toLowerCase().includes(lowerQuery);
                const emailMatch = contact.email.find((e) => e.toLowerCase().includes(lowerQuery));

                if (!nameMatch && !emailMatch) continue;

                let bestEmail = emailMatch || contact.email[0] || '';
                const eigenIsMail = contact.email.find((e) => e.endsWith(`@${domain}`));
                if (eigenIsMail && !emailMatch) bestEmail = eigenIsMail;
                if (onlyInternalMails && !bestEmail.endsWith(`@${domain}`)) continue;
                if (excluded.has(bestEmail.toLowerCase())) continue;
                if (query.includes(bestEmail)) continue;
                if (seenEmails.has(bestEmail.toLowerCase())) continue;

                seenEmails.add(bestEmail.toLowerCase());
                results.push({
                    kind: 'personal',
                    id: contact.id,
                    displayName: fullName,
                    email: bestEmail,
                });
            }
        }

        return results;
    }, [contacts, teamMembers, lowerQuery, onlyInternalMails, excluded, query, domain]);

    return {
        suggestions,
        isLoading: contactsLoading,
    };
}
