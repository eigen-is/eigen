// The accounts the signed-in user reads in the Mail app: their own when they have a mailbox here, then each of their
// teams with one. The Mail app's URL, its account switcher and Space's IMAP card read it.

import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { useMyTeams } from '@workspace/lib/home';
import { useHasMailbox, usePublicConfig } from '@workspace/lib/public';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { useMemo } from 'react';
import type { MailAccount } from '../mail-account';

// The own account comes as soon as the config says it exists. `isPending` is for an account not in the list yet, a
// team's.
export function useMailAccounts(): { accounts: readonly MailAccount[]; isPending: boolean } {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const { data: config, isPending } = usePublicConfig();
    const hasMailbox = useHasMailbox();
    const mailEnabled = config?.mailEnabled === true;
    const { data: teams, isLoading: teamsLoading } = useMyTeams({ enabled: mailEnabled && !isGuest });

    const accounts = useMemo(() => {
        if (!user || !mailEnabled) return [];
        const own = { ownerId: user.id, name: user.name, address: user.email };
        const ofTeams = (teams ?? []).flatMap(({ id, name, mailAddress }) =>
            mailAddress === null ? [] : [{ ownerId: teamOwnerId(id), name, address: mailAddress }],
        );
        return hasMailbox ? [own, ...ofTeams] : ofTeams;
    }, [user, mailEnabled, hasMailbox, teams]);

    return { accounts, isPending: isPending || teamsLoading };
}
