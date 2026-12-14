// Reads one person typed into a people field, either a bare address or "Name <address>", the form a picked
// suggestion arrives in. The pickers that add people one at a time, such as an event's guests or a share list, call it
// through their shared input hook.

import { cleanAddress, validateEmailAddress } from './email';

export type ParsedContactInput = { email: string; displayName?: string } | null;

export function parseContactInput(value: string): ParsedContactInput {
    const named = value.match(/^([^<]*)<(.+)>/);
    const typed = named?.[2] ?? value;
    return validateEmailAddress(typed)
        ? { email: cleanAddress(typed), displayName: named?.[1].trim() || undefined }
        : null;
}
