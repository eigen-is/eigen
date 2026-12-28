// The Admin app's hooks for an organization's members, such as listing them, changing a member's role, creating or
// deleting a user, resetting a password, removing 2FA, signing someone out everywhere, deactivating them and allowing
// SSO. The member list comes from better-auth's organization plugin; every write goes to the API's settings routes,
// one request each.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { AssignableRole, OrgMember } from '@workspace/lib/types/admin';
import { toast } from 'sonner';
import { settingsApi } from '../../api';
import { AppError, authFailure, onMutationError } from '../../api-error';
import { authClient } from '../../auth/hooks/use-auth-client';
import { useIsGuest } from '../../auth/hooks/use-is-guest';
import { usePublicConfig } from '../../public/hooks/use-public';
import { invalidateTeams } from '../../team';
import { adminKeys, invalidateAdminMembers, invalidateAdminUserRows, invalidateAdminUsers } from './keys';

const MEMBERS_PAGE_SIZE = 100;

export function useMembers() {
    const isGuest = useIsGuest();
    const organizationId = usePublicConfig().data?.orgId;
    return useQuery({
        queryKey: adminKeys.members(organizationId ?? ''),
        queryFn:
            organizationId && !isGuest
                ? async (): Promise<OrgMember[]> => {
                      // better-auth serves at most 100 members per call, so page until total is reached.
                      const members: OrgMember[] = [];
                      for (let offset = 0; ; offset += MEMBERS_PAGE_SIZE) {
                          const { data, error } = await authClient.organization.listMembers({
                              query: { organizationId, limit: MEMBERS_PAGE_SIZE, offset },
                          });
                          if (error) throw authFailure(error, 'Failed to load the members');
                          if (!data.members.length) break;
                          for (const m of data.members) {
                              members.push({
                                  id: m.id,
                                  userId: m.userId,
                                  role: m.role,
                                  email: m.user.email,
                                  name: m.user.name,
                                  createdAt: new Date(m.createdAt),
                              });
                          }
                          if (members.length >= data.total) break;
                      }
                      return members;
                  }
                : skipToken,
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

// A promotion may set a password before a later step fails, so the members and users are read again however it ends.
export function useSetMemberRole() {
    const queryClient = useQueryClient();
    const organizationId = usePublicConfig().data?.orgId;
    return useMutation({
        mutationFn: async ({ userId, ...body }: { userId: string; role: AssignableRole; password?: string }) => {
            const response = await settingsApi.user({ userId }).role.put(body);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSettled: () => {
            if (organizationId) invalidateAdminMembers(queryClient, organizationId);
            invalidateAdminUsers(queryClient);
        },
        onError: onMutationError,
    });
}

export function useDeleteUser() {
    const queryClient = useQueryClient();
    const organizationId = usePublicConfig().data?.orgId;
    return useMutation({
        mutationFn: async (userId: string) => {
            const response = await settingsApi.user({ userId }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            invalidateAdminUsers(queryClient);
            if (organizationId) invalidateAdminMembers(queryClient, organizationId);
        },
        onError: onMutationError,
    });
}

// A reset also ends the person's SSO sign-in, even one that failed after the new password was set, so the users list
// reads their state again however it ends.
export function useResetUserPassword() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ userId, password }: { userId: string; password: string }) => {
            const response = await settingsApi.user({ userId }).password.put({ password });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            toast.success('Password has been reset');
        },
        onSettled: () => invalidateAdminUsers(queryClient),
        onError: onMutationError,
    });
}

// A refusal means the row the admin saw is out of date, such as a deleted account, so the list is read again.
export function useRemoveTwoFactor() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (userId: string) => {
            const response = await settingsApi.user({ userId })['two-factor'].delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSettled: () => invalidateAdminUsers(queryClient),
        onError: onMutationError,
    });
}

// The users list reads Last active from the sessions, which this ends, so it reads them again however it ends.
export function useSignOutEverywhere() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (userId: string) => {
            const response = await settingsApi.user({ userId })['sign-ins'].delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            toast.success('Signed out everywhere');
        },
        onSettled: () => invalidateAdminUsers(queryClient),
        onError: onMutationError,
    });
}

// The users list shows Deactivated and Last active, and each team's settings whether an active member has a mailbox
// here, so both are read again however it ends. The write settles after the list, so a question that closes on it can
// give the focus to the button the new row draws.
export function useSetUserActive() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ userId, active }: { userId: string; active: boolean }) => {
            const response = await settingsApi.user({ userId }).active.put({ active });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSettled: () => {
            invalidateTeams(queryClient);
            return invalidateAdminUserRows(queryClient);
        },
        onError: onMutationError,
    });
}

export function useAllowSso() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (userIds: readonly string[]) => {
            const response = await settingsApi.users['sso-mark'].put({ userIds: [...userIds] });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        // The server refuses the whole list once one account no longer qualifies, so a failure reads the list again.
        onSettled: () => invalidateAdminUsers(queryClient),
        onError: onMutationError,
    });
}

// The account is made before its role is set, so a failure may still leave a new row in the lists.
export function useCreateUser() {
    const queryClient = useQueryClient();
    const organizationId = usePublicConfig().data?.orgId;
    return useMutation({
        mutationFn: async (body: { name: string; email: string; password?: string; role: AssignableRole }) => {
            const response = await settingsApi.users.post(body);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSettled: () => {
            if (organizationId) invalidateAdminMembers(queryClient, organizationId);
            invalidateAdminUsers(queryClient);
        },
        // The dialog shows a taken address under its field, so a toast would say it twice.
        onError: (error) => {
            if (error instanceof AppError && error.status === 409) return;
            onMutationError(error);
        },
    });
}
