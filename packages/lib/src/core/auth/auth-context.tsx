// The signed-in user for every app. AuthProvider reads the session through better-auth's client and shares it, with
// login and logout, through useAuth. The router context of each app carries the same value, so a route's
// beforeLoad can check it before anything renders. A session that must first set up the 2FA this server requires opens
// nothing else, so it is no user here, and mustSetUpTwoFactor lets the login page send the person to the setup.

import { useQueryClient } from '@tanstack/react-query';
import type { AuthContextType, AuthUser } from '@workspace/lib/types/auth';
import type { ReactNode } from 'react';
import React, { createContext, useEffect, useState } from 'react';
import { authClient } from './hooks/use-auth-client';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({
    children,
    loadingFallback = null,
}: {
    children: ReactNode;
    loadingFallback?: ReactNode;
}): ReactNode {
    const [sessionUser, setSessionUser] = useState<AuthUser | null>(null);
    // isLoading is true until the session check answers, on the server and the first client render too, so what waits
    // for it matches the prerender. Only a loadingFallback blocks the children on it, as the SPA shell's does.
    const [isLoading, setIsLoading] = useState(true);
    const queryClient = useQueryClient();
    const mustSetUpTwoFactor = sessionUser?.mustSetUpTwoFactor ?? false;
    const user = mustSetUpTwoFactor ? null : sessionUser;

    useEffect(() => {
        // Check if user is already authenticated on mount
        const checkAuthStatus = async () => {
            try {
                const session = await authClient.getSession();
                if (session.data) {
                    setSessionUser(session.data.user);
                }
            } catch {
            } finally {
                setIsLoading(false);
            }
        };

        checkAuthStatus();
    }, []);

    const login = async (email: string, password: string) => {
        try {
            const { data, error } = await authClient.signIn.email({
                email,
                password,
            });

            if (error) {
                return { success: false, error };
            }

            if (data) {
                // The sign-in's own answer doesn't say that 2FA must be set up.
                const session = await authClient.getSession();
                if (session.error) return { success: false, error: session.error };
                setSessionUser(session.data?.user ?? null);
                return { success: true };
            }

            return { success: false, error: { message: 'Unknown error' } };
        } catch (error) {
            return { success: false, error };
        }
    };

    const logout = async () => {
        try {
            await authClient.signOut();
            setSessionUser(null);
            queryClient.removeQueries();
        } catch {}
    };

    return isLoading && loadingFallback != null && typeof window !== 'undefined' ? (
        loadingFallback
    ) : (
        <AuthContext.Provider
            value={{
                isAuthenticated: !!user,
                isLoading,
                user,
                mustSetUpTwoFactor,
                login,
                logout,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth(): AuthContextType {
    const context = React.useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
