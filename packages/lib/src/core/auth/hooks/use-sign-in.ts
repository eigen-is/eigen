// Sign-in: a member with a password through useAuth's login or by SSO, which a signed-in page can also send them
// through again, or a guest who asks for a one-time code by email and sends it back, which sets the guest's session
// cookie through the public guest sign-in routes. A refusal of what was typed is the form's to show under its field,
// and one of the account itself above the form, so these hooks raise no toast for either; any other failure, such as a
// rate limit or no connection, is a toast. After a sign-in, loadIntoSession loads the next page.

import { useMutation } from '@tanstack/react-query';
import { SSO_REFUSALS } from '@workspace/lib/types/sso';
import { api } from '../../api';
import { AppError, authFailure, onMutationError } from '../../api-error';
import { isRecord } from '../../guards';
import { useAuth } from '../auth-context';
import { authClient } from './use-auth-client';

// Wrong credentials and an unverified email. A rate limit, a server error or no connection is no reason to retype them.
export function isRefusedCredentials(error: unknown): error is AppError {
    return error instanceof AppError && (error.status === 400 || error.status === 401);
}

// The account itself, such as a deactivated one, refused once what was typed checked out, so retyping can't help.
export function isRefusedAccount(error: unknown): error is AppError {
    return error instanceof AppError && error.status === 403;
}

// An address that is no guest's or has nothing shared with it. A rate limit on asking is no reason to retype it.
export function isRefusedAddress(error: unknown): error is AppError {
    return error instanceof AppError && error.status === 400;
}

// A wrong or expired code, and too many wrong tries (429), which only a new code gets past.
export function isRefusedCode(error: unknown): error is AppError {
    return error instanceof AppError && (error.status === 400 || error.status === 429);
}

// The SSO start's two refusals of a domain, typed or not: no provider for it (404), or one not proven yet (401). The
// login page, its one-domain button and Space's confirm all show these words.
const SSO_START_REFUSALS = new Map([
    [404, "This domain doesn't sign in with SSO. Ask your administrator."],
    [401, "SSO for this domain isn't ready yet. Ask your administrator."],
]);

export function isRefusedSsoAddress(error: unknown): error is AppError {
    return error instanceof AppError && SSO_START_REFUSALS.has(error.status);
}

// What a page says for the code a failed SSO sign-in came back with. The words are fixed, since anyone can write a link
// with any code and description in it.
const SSO_ERRORS = new Map([
    [
        'account not linked',
        "SSO isn't allowed for this account yet. Sign in with your password, or ask your administrator to allow SSO. Administrators always sign in with their password.",
    ],
    [SSO_REFUSALS.passwordRequired, 'Administrators sign in with their password, not with SSO.'],
    [SSO_REFUSALS.addressNotAllowed, "This SSO address can't sign in here. Ask your administrator."],
    [
        SSO_REFUSALS.addressOffDomain,
        "Your SSO address isn't on the domain this server's SSO is set up for. Ask your administrator.",
    ],
    [SSO_REFUSALS.addressReserved, 'This SSO address is reserved on this server. Ask your administrator.'],
    [SSO_REFUSALS.accountTaken, 'This account is already connected to another SSO account. Ask your administrator.'],
    [SSO_REFUSALS.accountDeactivated, 'This account is deactivated. Ask your administrator.'],
    ['access_denied', 'Sign-in was cancelled.'],
]);

export function ssoErrorMessage(code: string): string {
    return SSO_ERRORS.get(code) ?? "Signing in with SSO didn't work. Try again, or ask your administrator.";
}

// A full load picks up the session cookie a sign-in set. The form's button stays pending until the page goes, so a
// second Enter sends nothing, or until the browser's Back brings the page back from its cache.
export function loadIntoSession(href: string): Promise<void> {
    window.location.href = href;
    return new Promise((resolve) => {
        window.addEventListener('pageshow', function settle(event) {
            if (!event.persisted) return;
            window.removeEventListener('pageshow', settle);
            resolve();
        });
    });
}

// The page a sign-in goes on to would show a failed sign-in's code again, and with a fragment its load would only jump
// within the page.
export function withoutSsoError(href: string): URL {
    const url = new URL(href);
    url.searchParams.delete('error');
    url.searchParams.delete('error_description');
    url.hash = '';
    return url;
}

export function usePasswordSignIn() {
    const { login } = useAuth();
    return useMutation({
        mutationFn: async ({ email, password }: { email: string; password: string }) => {
            const { success, error } = await login(email, password);
            if (success) return;
            // better-auth answers a refusal with a plain object; better-fetch throws when there is no connection.
            if (!isRecord(error) || typeof error.status !== 'number') throw new Error('Login failed');
            throw new AppError({ status: error.status, error: { status: error.status, value: error } });
        },
        onError: (error) => {
            if (!isRefusedCredentials(error) && !isRefusedAccount(error)) onMutationError(error);
        },
    });
}

// The sign-in comes back to this page. A confirm from a signed-in page asks the provider to sign the person in again,
// since one that still has a session would confirm without asking anything.
export function useSsoSignIn({ confirm = false } = {}) {
    return useMutation({
        mutationFn: async (start: { domain: string } | { email: string }) => {
            const page = withoutSsoError(window.location.href).href;
            const prompt = confirm ? { additionalParams: { prompt: 'login' } } : {};
            const { data, error } = await authClient.$fetch<{ url: string }>('/sign-in/sso', {
                method: 'POST',
                body: { ...start, callbackURL: page, errorCallbackURL: page, ...prompt },
            });
            if (error) {
                const message = SSO_START_REFUSALS.get(error.status) ?? error.message;
                throw authFailure({ ...error, message }, 'Failed to start the sign-in');
            }
            return loadIntoSession(data.url);
        },
        // A start by address has a page that shows its refusal, so only a start by domain toasts one.
        onError: (error, start) => {
            if (!('email' in start && isRefusedSsoAddress(error))) onMutationError(error);
        },
    });
}

export function useRequestGuestCode() {
    return useMutation({
        mutationFn: async (email: string) => {
            // No session yet, so the ask goes without the cookies the answer to a code sets.
            const res = await api['guest-auth']['request-otp'].post(
                { email },
                { fetch: { credentials: 'same-origin' } },
            );
            throwFailure(res, 'Failed to send code');
        },
        onError: (error) => {
            if (!isRefusedAddress(error)) onMutationError(error);
        },
    });
}

export function useVerifyGuestCode() {
    return useMutation({
        mutationFn: async ({ email, otp }: { email: string; otp: string }) => {
            throwFailure(await api['guest-auth']['verify-otp'].post({ email, otp }), 'Verification failed');
        },
        onError: (error) => {
            if (!isRefusedCode(error) && !isRefusedAccount(error)) onMutationError(error);
        },
    });
}

// Eden answers a lost connection with no response at all, which `offline` names.
function throwFailure(
    res: { error: { status: unknown; value: unknown } | null; status: number; response?: Response },
    offline: string,
) {
    if (!res.error) return;
    throw res.response ? new AppError(res) : new Error(offline);
}
