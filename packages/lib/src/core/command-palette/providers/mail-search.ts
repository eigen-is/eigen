// The palette's mail source: it searches the signed-in user's own mailbox for what is typed, and a hit opens its
// message in the Mail app.

import { getMailboxUrl } from '@workspace/lib/api';
import type { CommandContext, PaletteResult, PaletteScope } from '@workspace/lib/types/command-palette';
import { Mail } from 'lucide-react';
import { useMemo } from 'react';
import { useSearchQuery } from '../../search';
import { useDebouncedValue } from '../../use-debounced-value';
import { parseQuery } from '../parse-query';

// Short enough that nobody notices the wait, long enough to take a fast typing burst as one search.
const MAIL_SEARCH_DEBOUNCE_MS = 150;

export function useMailSearchResults(
    ctx: CommandContext,
    input: string,
    scope: PaletteScope | undefined,
): {
    results: PaletteResult[];
    isPending: boolean;
} {
    const debouncedInput = useDebouncedValue(input, MAIL_SEARCH_DEBOUNCE_MS);
    const parsed = parseQuery(debouncedInput);

    // Nothing to search without a mailbox of the user's own, or in a scope of another kind, typed or set with Tab.
    const scopeBlocks = !ctx.hasMailbox || (!!scope && scope !== 'mail');
    // A lone operator, such as `from:alice@x`, searches too.
    const willSearch = !scopeBlocks && (parsed.q.length > 0 || !!parsed.from || !!parsed.to);

    const { data, isFetching } = useSearchQuery({
        ownerId: ctx.ownerId,
        q: parsed.q,
        sources: ['mail'],
        from: parsed.from,
        to: parsed.to,
        limit: 6,
        enabled: willSearch,
    });

    const results = useMemo<PaletteResult[]>(() => {
        if (!data) return [];
        return data.mail.map((email, i) => {
            const params: Record<string, string> = { mailId: email.id };
            if (parsed.q) params.q = parsed.q;
            return {
                kind: 'mail' as const,
                id: `mail.${email.id}`,
                title: email.subject || '(no subject)',
                icon: Mail,
                group: 'mail',
                rank: -i,
                payload: email,
                run: (rctx) => rctx.navigate(getMailboxUrl(ctx.ownerId, email.mailbox, params)),
            };
        });
    }, [data, parsed.q, ctx.ownerId]);

    const isDebouncing = !scopeBlocks && input.trim().length > 0 && input !== debouncedInput;
    return { results, isPending: (willSearch && isFetching) || isDebouncing };
}
