// Plain text with each web address in it as a link that opens in a new tab, for text a person typed, such as a chat
// message or an event's description. Only an http or https address becomes a link, and it always shows as written. The
// element around it decides how line breaks and long words behave.

import { findWebLinks } from '@workspace/lib/validation';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils';

type LinkedTextProps = {
    text: string;
    // Keeps a long address on one line, cut at the end, with the whole address in its tooltip.
    truncate?: boolean;
};

export function LinkedText({ text, truncate = false }: LinkedTextProps) {
    const parts: ReactNode[] = [];
    let at = 0;
    for (const { start, end, href } of findWebLinks(text)) {
        parts.push(
            text.slice(at, start),
            <a
                key={start}
                href={href}
                title={truncate ? href : undefined}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                    'text-link hover:underline',
                    // Room beside it keeps a bracket or full stop on the same line.
                    truncate ? 'inline-block max-w-[calc(100%-3ch)] truncate align-bottom' : 'break-all',
                )}
            >
                {href}
            </a>,
        );
        at = end;
    }
    parts.push(text.slice(at));
    return parts;
}
