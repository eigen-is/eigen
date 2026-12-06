// Whether the signed-in user may run the server, read from their role in the organization, the one admin role.
// useOrgRole asks the server for that role once, and useIsAdmin and useIsOrgOwner share its answer, so the top bar,
// the Admin app's guard and its owner-only pages agree. They show or hide what the server would refuse anyway.

import { skipToken, useQuery } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { isAdminRole } from '@workspace/lib/types/admin';
import { authFailure, isRefusal } from '../../api-error';
import { useAuth } from '../../auth/auth-context';
import { authClient } from '../../auth/hooks/use-auth-client';
import { useIsGuest } from '../../auth/hooks/use-is-guest';
import { usePublicConfig } from '../../public/hooks/use-public';
import { adminKeys } from './keys';

export function useOrgRole() {
    const { user } = useAuth();
    // A guest is no member, so the server would refuse the read.
    const isGuest = useIsGuest();
    const organizationId = usePublicConfig().data?.orgId;
    return useQuery({
        queryKey: adminKeys.memberRole(organizationId ?? '', user?.id ?? ''),
        queryFn:
            organizationId && user && !isGuest
                ? async (): Promise<string> => {
                      const { data, error } = await authClient.organization.getActiveMemberRole({
                          query: { organizationId },
                      });
                      if (error) throw authFailure(error, 'Failed to read your role');
                      return data.role;
                  }
                : skipToken,
        // A refusal, such as the 403 of an account outside the organization, is the answer.
        retry: (failureCount, error) => failureCount < 1 && !isRefusal(error),
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

export function useIsAdmin(): boolean {
    return isAdminRole(useOrgRole().data);
}

export function useIsOrgOwner(): boolean {
    return useOrgRole().data === 'owner';
}
