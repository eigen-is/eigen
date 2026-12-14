// Reads what was typed into the command palette as a whole address or web link, for the rows that write a mail or open
// the link. Anything else, such as a search, is neither.

import { cleanAddress, validateEmailAddress } from '../../validation';

export type SmartInput = { kind: 'email'; value: string } | { kind: 'url'; value: string };

export function parseSmartInput(input: string): SmartInput | null {
    const trimmed = input.trim();
    // A bare address has no scheme, so it is no URL. Any scheme but http and https, such as javascript:, is neither.
    if (URL.canParse(trimmed)) {
        return /^https?:$/.test(new URL(trimmed).protocol) ? { kind: 'url', value: trimmed } : null;
    }
    return validateEmailAddress(trimmed) ? { kind: 'email', value: cleanAddress(trimmed) } : null;
}
