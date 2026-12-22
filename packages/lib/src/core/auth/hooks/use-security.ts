// The user's own security settings, through better-auth's client: whether the account has a password at all, changing
// it, and whether two-factor authentication is on, turning it on, checking its codes and turning it off. Screens such
// as Space's security pages and its two-factor sign-in step call them. A refusal carries better-auth's status and
// words, though its backup code is a recovery code here. A wrong password or code is the form's to show under its
// field, so no toast; a sign-in step that expired is a toast that says so.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { AuthUser } from '@workspace/lib/types/auth';
import { toast } from 'sonner';
import { AppError, authFailure, onMutationError } from '../../api-error';
import { useAuth } from '../auth-context';
import { loginKeys, twoFactorKeys } from './keys';
import { authClient } from './use-auth-client';

export function isWrongPassword(error: unknown): error is AppError {
    return error instanceof AppError && error.code === 'INVALID_PASSWORD';
}

// better-auth refuses a code that isn't the current one, or a recovery code already used, with a 401.
export function isWrongCode(error: unknown): error is AppError {
    return error instanceof AppError && error.status === 401 && !isExpiredSignIn(error);
}

// The sign-in step waited too long for its code, so better-auth no longer knows whose code it is.
export function isExpiredSignIn(error: unknown): boolean {
    return error instanceof AppError && error.code === 'INVALID_TWO_FACTOR_COOKIE';
}

function onPasswordError(error: unknown): void {
    if (!isWrongPassword(error)) onMutationError(error);
}

function onCodeError(error: unknown): void {
    if (isExpiredSignIn(error)) toast.error('Your sign-in expired. Sign in again.');
    else if (!isWrongCode(error)) onMutationError(error);
}

// A member who signs in only by SSO has no password login, so the pages that ask for the current password are no use
// to them.
export function useHasPassword() {
    const { user } = useAuth();
    return useQuery({
        queryKey: loginKeys.list(user?.id ?? ''),
        queryFn: user
            ? async () => {
                  const result = await authClient.listAccounts();
                  if (result.error) throw authFailure(result.error, 'Failed to load your sign-in methods');
                  return result.data;
              }
            : skipToken,
        select: (logins) => logins.some((login) => login.providerId === CREDENTIAL_PROVIDER_ID),
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

// Read again on every visit, since turning it on or off changes the session.
export function useTwoFactorEnabled() {
    const { user } = useAuth();
    return useQuery({
        queryKey: twoFactorKeys.enabled(user?.id ?? ''),
        queryFn: user
            ? async () => {
                  const result = await authClient.getSession();
                  if (result.error) throw authFailure(result.error, 'Failed to load two-factor authentication');
                  return result.data?.user.twoFactorEnabled ?? false;
              }
            : skipToken,
        refetchOnMount: 'always',
    });
}

export function useChangePassword() {
    return useMutation({
        mutationFn: async (data: { currentPassword: string; newPassword: string; revokeOtherSessions: boolean }) => {
            const result = await authClient.changePassword(data);
            if (result.error) throw authFailure(result.error, 'Failed to change password');
            return result.data;
        },
        onSuccess: () => {
            toast.success('Password changed successfully');
        },
        onError: onPasswordError,
    });
}

export function useInitialize2FA() {
    return useMutation({
        mutationFn: async (password: string) => {
            const result = await authClient.twoFactor.enable({ password, method: 'totp' });
            if (result.error) throw authFailure(result.error, 'Failed to initialize two-factor authentication');
            if (result.data.method !== 'totp') throw new Error('Unexpected two-factor method');
            return result.data;
        },
        onError: (error) => {
            // Another tab finished the setup, so this page is out of date.
            if (error instanceof AppError && error.code === 'TOTP_ALREADY_ENABLED') window.location.reload();
            else onPasswordError(error);
        },
    });
}

export function useVerifyTotp() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (input: { code: string; trustDevice?: boolean }) => {
            const result = await authClient.twoFactor.verifyTotp(input);
            if (result.error) throw authFailure(result.error, 'Failed to verify verification code');
            return result.data;
        },
        // Setup's first right code turns two-factor on.
        onSuccess: () => queryClient.invalidateQueries({ queryKey: twoFactorKeys.all }),
        onError: onCodeError,
    });
}

export function useVerifyBackupCode() {
    return useMutation({
        mutationFn: async (input: { code: string; trustDevice?: boolean }) => {
            const result = await authClient.twoFactor.verifyBackupCode(input);
            if (result.error) {
                // better-auth says "backup code" for what every page calls a recovery code.
                const message =
                    result.error.code === 'INVALID_BACKUP_CODE' ? 'Invalid recovery code' : result.error.message;
                throw authFailure({ ...result.error, message }, 'Failed to verify recovery code');
            }
            return result.data;
        },
        onError: onCodeError,
    });
}

export function useDisable2FA() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (password: string) => {
            const result = await authClient.twoFactor.disable({ password });
            if (result.error) throw authFailure(result.error, 'Failed to disable two-factor authentication');
            const session = await authClient.getSession();
            const user: AuthUser | undefined = session.data?.user;
            return { mustSetUpTwoFactor: user?.mustSetUpTwoFactor ?? false };
        },
        onSuccess: ({ mustSetUpTwoFactor }) => {
            // On a server that requires 2FA the session is now good for a new setup alone, which the reload opens.
            if (mustSetUpTwoFactor) {
                window.location.reload();
                return;
            }
            queryClient.invalidateQueries({ queryKey: twoFactorKeys.all });
            toast.success('Two-factor authentication disabled');
        },
        onError: onPasswordError,
    });
}
