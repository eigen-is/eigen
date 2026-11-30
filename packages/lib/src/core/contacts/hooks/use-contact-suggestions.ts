// Matches what the user types in an address field against the members of their teams and their own contacts,
// for pickers such as the mail and calendar guest fields and the command palette. Team members come first, and
// an address that both lists hold shows once.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { usePeople, usePublicConfig } from '@workspace/lib/public';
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
    const myEmail = useAuth().user?.email.toLowerCase();
    const myRef = useMyReference();
    const { data: contacts, isLoading: contactsLoading } = useContacts();
    const { data: myTeams } = useMyTeams();
    const { data: config } = usePublicConfig();
    // An internal address is one on the server's own mail domain.
    const domain = config?.mailDomain;

    // A member of several teams keeps the first team they are found in, since the palette needs only one team page
    // to open them on. A member is matched and shown by today's address, which the lookup gives.
    const memberRefs = useMemo(
        () => [...new Set((myTeams ?? []).flatMap((team) => team.members.map((member) => member.ref)))],
        [myTeams],
    );
    const people = usePeople(memberRefs);
    const teamMembers = useMemo(() => {
        const members = new Map<string, TeamMemberSuggestion>();
        for (const team of myTeams ?? []) {
            for (const member of team.members) {
                const email = people[member.ref]?.resolvedEmail;
                if (!email || members.has(email.toLowerCase())) continue;
                members.set(email.toLowerCase(), { ref: member.ref, email, name: member.name, teamId: team.id });
            }
        }
        return members;
    }, [myTeams, people]);

    const lowerQuery = query.toLowerCase().split(',').pop()?.trim() || '';
    // An address matches in any case; an id keeps its case.
    const excluded = useMemo(
        () => new Set(excludeIds.map((id) => (id.includes('@') ? id.toLowerCase() : id))),
        [excludeIds],
    );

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

        // A list that holds a person by reference also leaves out a contact card with their address, where it is known.
        const refOf = (email: string) => (email === myEmail ? myRef : teamMembers.get(email)?.ref);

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
    }, [contacts, teamMembers, lowerQuery, onlyInternalMails, excluded, query, domain, myEmail, myRef]);

    return {
        suggestions,
        isLoading: contactsLoading,
    };
}
