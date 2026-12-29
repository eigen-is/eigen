// Hooks over the public API, which answers before anyone signs in: the server's config and what it implies, such as
// whether the server hosts mail and whether the signed-in user has a mailbox there or in a team, and the landing
// page's waitlist signup.

import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';
import { publicApi } from '@workspace/lib/api';
import { apps, isMailApp } from '@workspace/lib/apps';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { addressDomain } from '@workspace/lib/validation';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { publicKeys } from './keys';

export const publicConfigQuery = queryOptions({
    queryKey: publicKeys.config,
    queryFn: async () => {
        const res = await publicApi.config.get();
        if (res.error) throw new AppError(res);
        return res.data;
    },
    staleTime: Infinity,
});

export function usePublicConfig() {
    return useQuery(publicConfigQuery);
}

// Whether the server hosts mail, for what it offers everyone; useHasMailbox answers for one address.
// On until the config lands, so the common deployment never flashes a missing Mail app.
export function useMailEnabled(): boolean {
    const { data } = usePublicConfig();
    return data?.mailEnabled !== false;
}

// Whether an address, the signed-in user's unless one is given, has a mailbox here: hosted mail, and the mail domain,
// which a member on a sign-in provider's domain lacks. Yes until the config lands, as above; with nobody signed in it
// answers for the server.
export function useHasMailbox(email?: string): boolean {
    const { data: config } = usePublicConfig();
    const { user } = useAuth();
    if (!config) return true;
    const address = email ?? user?.email;
    return config.mailEnabled && (!address || addressDomain(address) === config.mailDomain);
}

// Whether the Mail app has anything for the signed-in user: their own mailbox, or one of a team they are in. Only
// someone without their own asks for their teams, and for them Mail waits for the answer.
export function useHasMailAccount(): boolean {
    const mailEnabled = useMailEnabled();
    const hasMailbox = useHasMailbox();
    const isGuest = useIsGuest();
    const { data: teams = [] } = useMyTeams({ enabled: mailEnabled && !hasMailbox && !isGuest });
    return hasMailbox || (mailEnabled && teams.some((team) => team.mailAddress !== null));
}

// A demo server serves a landing page prerendered as a demo, marked on its <html>, so the page's first render
// matches it before the config lands. A server render has no DOM, so its flag is set.
let prerenderedDemo = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-demo');

export function setPrerenderedDemo(demo: boolean): void {
    prerenderedDemo = demo;
}

export function useDemoMode(): boolean {
    const { data } = usePublicConfig();
    return data?.demoMode ?? prerenderedDemo;
}

// The apps registry as this server offers it to the signed-in user: without Mail when they have no account in it.
export function useEnabledApps(): typeof apps {
    const hasMailAccount = useHasMailAccount();
    return apps.filter((app) => hasMailAccount || !isMailApp(app));
}

// The name of the budget mail, contacts and calendar share, which leaves Mail out on a server without it.
export function useHomeDataLabel(): string {
    return useMailEnabled() ? 'Mail, Contacts & Calendar' : 'Contacts & Calendar';
}

// What this server calls itself: the name and logo its wordmark shows, and the name in words, such as for the tab. A
// server with only a logo is in words its organization.
export function useBrand(): { name: string; logo: string; inWords: string } {
    const { data } = usePublicConfig();
    if (!data) return { name: 'eigen', logo: '', inWords: 'eigen' };
    const { name, logo } = data.appearance;
    if (!logo) return { name: name || 'eigen', logo, inWords: name || 'eigen' };
    return { name, logo, inWords: name || data.orgName };
}

export function useJoinWaitlist() {
    return useMutation({
        mutationFn: async (body: { email: string; notes: string }) => {
            const start = Date.now();
            const res = await publicApi.waitlist.post(body);
            if (res.error) throw new AppError(res);
            // Let the submit register as a deliberate action even when the server answers instantly.
            await new Promise((resolve) => setTimeout(resolve, Math.max(350 - (Date.now() - start), 0)));
            return res.data;
        },
        onSuccess: () => {
            toast.success('Joined the waitlist', { description: 'Thanks for signing up' });
        },
        onError: onMutationError,
    });
}
