// The people list under a chat composer: the room's members that match what follows an @, or the target a slash
// command such as /invite asks for, which may also come from the user's contacts. The composer shows it and moves
// its selection, and the list reports what it shows so a key press can pick an entry.

import { useContactSuggestions } from '@workspace/lib/contacts';
import type { RoomMember } from '@workspace/lib/types/chat';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { cleanAddress } from '@workspace/lib/validation';
import { useEffect, useMemo } from 'react';
import { ContactSuggestList } from '../contacts/contact-suggest-list';

type ChatPlayerSuggestProps = {
    query: string;
    roomMembers: readonly RoomMember[];
    onSelect: (suggestion: ContactSuggestion) => void;
    visible: boolean;
    selectedIndex: number;
    onItemsChange: (items: readonly ContactSuggestion[]) => void;
    includeContacts: boolean;
};

export function ChatPlayerSuggest({
    query,
    roomMembers,
    onSelect,
    visible,
    selectedIndex,
    onItemsChange,
    includeContacts,
}: ChatPlayerSuggestProps) {
    // Who is in the room already is offered once, as a member, and never again from the user's contacts or teams.
    const memberRefs = useMemo(() => roomMembers.map((m) => m.ref), [roomMembers]);
    const { suggestions: contactSuggestions } = useContactSuggestions(query, true, memberRefs);

    const items = useMemo(() => {
        if (!visible) return [];

        const q = query.toLowerCase();
        const memberSuggestions: ContactSuggestion[] = roomMembers
            .filter((m) => {
                if (!q) return true;
                return m.email.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q);
            })
            .map((m) => ({
                // A room member is no team member, so it opens as a personal contact, not on a team's page.
                kind: 'personal',
                id: m.ref,
                displayName: m.displayName,
                email: m.email,
                ref: m.ref,
            }));
        const merged = includeContacts ? [...memberSuggestions, ...contactSuggestions] : memberSuggestions;
        // A query that is already a whole typed address needs no list.
        const typed = cleanAddress(query);
        if (typed && merged.some((s) => cleanAddress(s.email) === typed)) return [];
        return merged;
    }, [visible, query, roomMembers, contactSuggestions, includeContacts]);

    useEffect(() => {
        onItemsChange(items);
    }, [items, onItemsChange]);

    return (
        <ContactSuggestList
            items={items}
            selectedIndex={selectedIndex}
            onSelect={onSelect}
            className="bottom-full left-0 right-0 mb-1"
        />
    );
}
