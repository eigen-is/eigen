// What a form says under a folder name the server would refuse, or false for one it takes. The server asks the same
// before it makes or renames a folder, and also refuses a name that exists, which only it can see.

import { isStandardMailbox } from '../constants/mailboxes';
import { FIELD_MESSAGES } from './field-messages';

// For a name already trimmed and folded to NFC. Dovecot refuses a leading `~` from a mail app too.
export function mailboxNameProblem(name: string): string | false {
    if (name === '') return FIELD_MESSAGES.nameMissing;
    if (name.includes('.') || name.includes('/')) return "A folder name can't contain . or /";
    if (name.startsWith('~')) return "A folder name can't start with ~";
    if (isStandardMailbox(name)) return 'This name is taken by a standard folder';
    return false;
}
