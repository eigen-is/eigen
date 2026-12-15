// The words a form shows under a field it refuses, shared so the same problem reads the same in every app, such as a
// blank name, a short password, a mistyped address or a domain that isn't one. A required field says what to add with
// one verb, "Add". A refusal the server words and a form places, such as an address in use, is written here once.

import { SIGN_IN_CODE_LENGTH } from '../constants/auth';
import { MIN_PASSWORD_LENGTH } from './password';

export const FIELD_MESSAGES = {
    nameMissing: 'Add a name',
    titleMissing: 'Add a title',
    usernameMissing: 'Add a username',
    passwordTooShort: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    passwordsDiffer: "Passwords don't match",
    codeIncomplete: `Code must be ${SIGN_IN_CODE_LENGTH} digits`,
    invalidEmail: 'Enter a valid email address',
    invalidDomain: 'Enter one domain, such as acme.com',
    ssoAddress: 'An SSO address can only use letters, digits, dots, hyphens and underscores',
} as const;

// The server's word that an address someone asked for is held, which the form matches to the row that asked for it.
export function addressInUseMessage(address: string): string {
    return `${address} is already in use`;
}
