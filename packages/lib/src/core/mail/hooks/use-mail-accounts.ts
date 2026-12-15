// The accounts the signed-in user reads in the Mail app: their own when they have a mailbox here, then each of their
// teams with one. The Mail app's URL, its account switcher and Space's Integrations page read it. A failed load of the teams
// leaves the own account and is told as an error, so the Mail app can offer to try again.

import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { useHasMailbox, usePublicConfig } from '@workspace/lib/public';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { useMemo } from 'react';
import type { MailAccount } from '../mail-account';

type MailAccounts = {
    // The own account comes first, as soon as the config says it exists.
    accounts: readonly MailAccount[];
    // For an account not in the list, a team's: it may still come, or its load failed.
    isPending: boolean;
    error: Error | null;
    refetch: () => void;
};

export function useMailAccounts(): MailAccounts {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const { data: config, isPending } = usePublicConfig();
    const hasMailbox = useHasMailbox();
    const mailEnabled = config?.mailEnabled === true;
    const {
        data: teams,
        isLoading: teamsLoading,
        error: teamsError,
        refetch,
    } = useMyTeams({ enabled: mailEnabled && !isGuest });

    const accounts = useMemo(() => {
        if (!user || !mailEnabled) return [];
        const own = { ownerId: user.id, name: user.name, address: user.email, aliases: [] };
        const ofTeams = (teams ?? []).flatMap(({ id, name, mailAddress, mailAliases }) =>
            mailAddress === null
                ? []
                : [{ ownerId: teamOwnerId(id), name, address: mailAddress, aliases: mailAliases }],
        );
        return hasMailbox ? [own, ...ofTeams] : ofTeams;
    }, [user, mailEnabled, hasMailbox, teams]);

    // A failed background refetch keeps the teams already known.
    return { accounts, isPending: isPending || teamsLoading, error: teams ? null : teamsError, refetch };
}
