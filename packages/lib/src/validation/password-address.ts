// Whether better-auth's password sign-in takes an address. Whoever makes an account with a password asks here first,
// such as the admin's form and the server, so nobody gets one that can never sign in. It uses zod's own rule and stands
// apart from the other address checks, because Bun loads every module a file imports, and most code that reads those
// checks has no use for zod.

import { regexes } from 'zod/v4/core';

// The rule of z.email(), which better-auth checks at a password sign-in.
export function isPasswordAddress(address: string): boolean {
    return regexes.email.test(address);
}
