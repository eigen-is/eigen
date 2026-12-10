// The user's app passwords, through better-auth's API key plugin: the list, and creating and deleting one. A screen
// such as Space's Integrations page calls them, for mail and calendar clients that sign in with a password of their
// own. A refusal is a toast in better-auth's words, and carries its status, so a dialog can tell a refusal from a
// failure. A create the server refuses until the user signs in again is the form's to explain, so it raises no toast.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { AppError, authFailure, onMutationError } from '../../api-error';
import { useAuth } from '../auth-context';
import { appPasswordKeys } from './keys';
import { authClient } from './use-auth-client';

// An account without a password makes an app password only from a session that signed in lately.
export function isStaleSession(error: unknown): boolean {
    return error instanceof AppError && error.code === 'SESSION_NOT_FRESH';
}

export function useAppPasswords() {
    const { user } = useAuth();
    return useQuery({
        queryKey: appPasswordKeys.list(user?.id ?? ''),
        queryFn: user
            ? async () => {
                  const result = await authClient.apiKey.list();
                  if (result.error) throw authFailure(result.error, 'Failed to load app passwords');
                  return result.data?.apiKeys ?? [];
              }
            : skipToken,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

export function useCreateAppPassword() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (name: string) => {
            const result = await authClient.apiKey.create({ name });
            if (result.error) throw authFailure(result.error, 'Failed to create the app password');
            return result.data;
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: appPasswordKeys.all });
        },
        onError: (error) => {
            if (!isStaleSession(error)) onMutationError(error);
        },
    });
}

export function useDeleteAppPassword() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (keyId: string) => {
            const result = await authClient.apiKey.delete({ keyId });
            if (result.error) throw authFailure(result.error, 'Failed to delete the app password');
            return result.data;
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: appPasswordKeys.all });
        },
        onError: onMutationError,
    });
}
