// Sets a user's password without the old one. resetUserPassword is an admin's or the control socket's reset: it ends
// every other way into the account, so only the new password opens it, and an account that had only an SSO login now
// has a password. A guest has no password to reset. checkPasswordLength is better-auth's length rule, for a password
// Eigen sets itself, such as a new member's.

import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import { auth } from '../auth/auth';
import { revokeSignIns } from '../auth/sso';
import { ApiError } from '../core/errors';
import { isGuest } from './guest';
import type { User } from './user';

export type ResetPasswordResult = { email: string };

export async function resetUserPassword(user: User, password: string): Promise<void> {
    if (isGuest(user)) {
        throw new ApiError(400, `${user.email} is a guest. Guests sign in with a code by email, not a password.`);
    }
    await checkPasswordLength(password);
    const context = await auth.$context;
    const hash = await context.password.hash(password);
    if (await context.internalAdapter.findCredentialAccount(user.id)) {
        await context.internalAdapter.updatePassword(user.id, hash);
    } else {
        await context.internalAdapter.createAccount({
            userId: user.id,
            providerId: CREDENTIAL_PROVIDER_ID,
            accountId: user.id,
            password: hash,
        });
    }
    await revokeSignIns(user);
}

export async function checkPasswordLength(password: string): Promise<void> {
    const { minPasswordLength, maxPasswordLength } = (await auth.$context).password.config;
    if (password.length < minPasswordLength) {
        throw new ApiError(400, `The password needs at least ${minPasswordLength} characters.`);
    }
    if (password.length > maxPasswordLength) {
        throw new ApiError(400, `The password can have at most ${maxPasswordLength} characters.`);
    }
}
