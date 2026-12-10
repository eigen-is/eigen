// The command palette's people: the same suggestions the address fields offer, personal contacts and team members
// merged, each as a row that opens the person in the contacts app.

import { getContactsAppUrl } from '@workspace/lib/api';
import type { CommandContext, PaletteResult } from '@workspace/lib/types/command-palette';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import { User } from 'lucide-react';
import { useMemo } from 'react';
import { useContactSuggestions } from '../../contacts';

export function useContactResults(_ctx: CommandContext, input: string, open: boolean): PaletteResult[] {
    const { suggestions } = useContactSuggestions(input, false, [], open);

    return useMemo(() => suggestions.map((s, i) => suggestionToResult(s, -i)), [suggestions]);
}

function suggestionToResult(s: ContactSuggestion, rank: number): PaletteResult {
    return {
        kind: 'contact',
        id: `contact.${s.id}`,
        title: s.displayName,
        icon: User,
        group: 'contacts',
        rank,
        payload: s,
        // A personal contact opens in the contacts app's All view by its id, and a team member in its team's view by
        // its reference, since the address book holds no card for them.
        run: (ctx) =>
            s.kind === 'team'
                ? ctx.navigate(getContactsAppUrl(`team/${s.teamId}?contactId=${s.ref}`))
                : ctx.navigate(getContactsAppUrl(`book/all?contactId=${s.id}`)),
    };
}
