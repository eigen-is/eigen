// What a form says under a folder name the server would refuse, or false for one it takes. The server asks the same
// before it makes or renames a folder, and also refuses a name that exists, which only it can see.

import { isStandardMailbox, SIDEBAR_MAILBOXES } from '../constants/mailboxes';
import { FIELD_MESSAGES } from './field-messages';

// C1 included, unlike CONTROL_CHARS. A mail app's folder with one stays reachable, as its name on disk is UTF-7.
export const MAILBOX_CONTROL_CHARS = /\p{Cc}/u;

// For a name already trimmed and folded to NFC. Dovecot refuses a control character and a leading `~` too.
export function mailboxNameProblem(name: string): string | false {
    if (name === '') return FIELD_MESSAGES.nameMissing;
    if (name.includes('.') || name.includes('/')) return "A folder name can't contain . or /";
    if (MAILBOX_CONTROL_CHARS.test(name)) return "A folder name can't contain control characters";
    if (name.startsWith('~')) return "A folder name can't start with ~";
    // `Junk` is shown as Spam, so a folder named Spam would look like a second one.
    const isLabel = SIDEBAR_MAILBOXES.some(({ label }) => label.toLowerCase() === name.toLowerCase());
    if (isLabel || isStandardMailbox(name)) return 'This name is taken by a standard folder';
    return false;
}
