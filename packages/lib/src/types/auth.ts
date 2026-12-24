// The signed-in user as every app sees it, and what each app's router context carries: the user with the login and
// logout calls. The auth provider fills it from better-auth's session, and a route's beforeLoad reads it.

export type AuthUser = {
    id: string;
    email: string;
    name: string;
    image?: string | null;
    role?: string | null;
    emailVerified: boolean;
    createdAt: Date;
    updatedAt: Date;
    // Set on a session that can only set up the 2FA this server requires.
    mustSetUpTwoFactor?: boolean;
};

export type AuthContextType = {
    isAuthenticated: boolean;
    isLoading: boolean;
    user: AuthUser | null;
    // Signed in with a password, but no user yet: the login page sends them to set up 2FA.
    mustSetUpTwoFactor?: boolean;
    login: (email: string, password: string) => Promise<{ success: boolean; error?: unknown }>;
    logout: () => Promise<void>;
};

// Router context every app's createRootRouteWithContext shares.
export type RouterAppContext = { auth: AuthContextType };
