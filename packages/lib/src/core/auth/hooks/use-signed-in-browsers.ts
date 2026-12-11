// The browsers signed in to the user's account, through better-auth's session routes: the list, with the browser read
// from each session's user agent, and signing out one, all the others or every one. Space's Signed-in browsers page
// calls them. A refusal is a toast in better-auth's words.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { authFailure, onMutationError } from '../../api-error';
import { useAuth } from '../auth-context';
import { browserKeys } from './keys';
import { authClient } from './use-auth-client';

// In this order, since Edge's, Opera's and Samsung's agents also name Chrome, and Chrome's names Safari.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
    [/Edg/, 'Edge'],
    [/OPR\/|Opera/, 'Opera'],
    [/SamsungBrowser/, 'Samsung Internet'],
    [/Firefox\/|FxiOS/, 'Firefox'],
    [/Chrome\/|CriOS/, 'Chrome'],
    [/Version\/.*Safari\//, 'Safari'],
];

// In this order, since an iPhone's agent also says "Mac OS X" and Android's says Linux.
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
    [/iPhone|iPad|iPod/, 'iOS'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/CrOS/, 'ChromeOS'],
    [/Macintosh|Mac OS X/, 'macOS'],
    [/Linux/, 'Linux'],
];

function describeBrowser(userAgent: string | null | undefined): string {
    if (!userAgent) return 'Unknown browser';
    const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
    const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
    if (browser && system) return `${browser} on ${system}`;
    return browser ?? system ?? 'Unknown browser';
}

// Read again on every visit, so a browser signed out elsewhere is gone.
export function useSignedInBrowsers() {
    const { user } = useAuth();
    return useQuery({
        queryKey: browserKeys.list(user?.id ?? ''),
        queryFn: user
            ? async () => {
                  const [sessions, current] = await Promise.all([authClient.listSessions(), authClient.getSession()]);
                  if (sessions.error) throw authFailure(sessions.error, 'Failed to load your signed-in browsers');
                  if (current.error) throw authFailure(current.error, 'Failed to load your signed-in browsers');
                  const currentId = current.data?.session.id;
                  // The token is only for signing the browser out; it is never shown.
                  const browsers = sessions.data.map((session) => ({
                      token: session.token,
                      browser: describeBrowser(session.userAgent),
                      ipAddress: session.ipAddress,
                      signedInAt: session.createdAt,
                      lastActiveAt: session.updatedAt,
                      current: session.id === currentId,
                  }));
                  return browsers.sort(
                      (a, b) =>
                          Number(b.current) - Number(a.current) || b.lastActiveAt.getTime() - a.lastActiveAt.getTime(),
                  );
              }
            : skipToken,
        staleTime: STALE_TIME.ONE_MINUTE,
        refetchOnMount: 'always',
    });
}

export function useSignOutBrowser() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (token: string) => {
            const result = await authClient.revokeSession({ token });
            if (result.error) throw authFailure(result.error, 'Failed to sign out the browser');
            return result.data;
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: browserKeys.all }),
        onError: onMutationError,
    });
}

export function useSignOutOtherBrowsers() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async () => {
            const result = await authClient.revokeOtherSessions();
            if (result.error) throw authFailure(result.error, 'Failed to sign out the other browsers');
            return result.data;
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: browserKeys.all }),
        onError: onMutationError,
    });
}

// This browser is signed out too, so it then clears the signed-in user and the cache as the top bar's Sign out does.
export function useSignOutEveryBrowser() {
    const { logout } = useAuth();
    return useMutation({
        mutationFn: async () => {
            const result = await authClient.revokeSessions();
            if (result.error) throw authFailure(result.error, 'Failed to sign out every browser');
            return result.data;
        },
        onSuccess: () => logout(),
        onError: onMutationError,
    });
}
