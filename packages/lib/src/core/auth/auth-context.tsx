// The signed-in user for every app. AuthProvider reads the session through better-auth's client and shares it, with
// login and logout, through useAuth. The router context of each app carries the same value, so a route's
// beforeLoad can check it before anything renders. The server refuses a session that must first set up 2FA, and an app
// then loads Space's setup page, with the page it left as the way back.

import { useQueryClient } from '@tanstack/react-query';
import { TWO_FACTOR_SETUP_REQUIRED } from '@workspace/lib/constants/auth';
import type { AuthContextType, AuthUser } from '@workspace/lib/types/auth';
import type { ReactNode } from 'react';
import React, { createContext, useEffect, useState } from 'react';
import { getSpaceSetup2faUrl } from '../api';
import { authClient } from './hooks/use-auth-client';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({
    children,
    loadingFallback = null,
}: {
    children: ReactNode;
    loadingFallback?: ReactNode;
}): ReactNode {
    const [user, setUser] = useState<AuthUser | null>(null);
    const [mustSetUpTwoFactor, setMustSetUpTwoFactor] = useState(false);
    // isLoading is true until the session check answers, on the server and the first client render too, so what waits
    // for it matches the prerender. Only a loadingFallback blocks the children on it, as the SPA shell's does.
    const [isLoading, setIsLoading] = useState(true);
    const queryClient = useQueryClient();

    const readSession = async () => {
        const { data, error } = await authClient.getSession();
        const setupDue = error?.code === TWO_FACTOR_SETUP_REQUIRED;
        const setup = new URL(getSpaceSetup2faUrl(window.location.href), window.location.href);
        // The public site has no loadingFallback and stays open, so its article on 2FA can be read during the setup.
        if (setupDue && loadingFallback != null && window.location.pathname !== setup.pathname) {
            window.location.replace(setup);
            // Never settles, so the loading screen or the sign-in's spinner stays until the page goes.
            return new Promise<void>(() => {});
        }
        if (error && !setupDue) throw error;
        setMustSetUpTwoFactor(setupDue);
        setUser(data?.user ?? null);
    };

    useEffect(() => {
        const checkAuthStatus = async () => {
            try {
                await readSession();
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
                // Its answer doesn't say that 2FA must be set up first.
                await readSession();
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
            setUser(null);
            setMustSetUpTwoFactor(false);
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
