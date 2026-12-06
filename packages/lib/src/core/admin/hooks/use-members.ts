// The Admin app's hooks for an organization's members, such as listing them, changing a member's role, creating or
// deleting a user, resetting a password and allowing SSO. Members and their roles come from better-auth's organization
// plugin. Creating a user and setting the user-level role that `useIsAdmin` reads go through its admin plugin. The
// rest use the API.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { OrgMember, OrgRole } from '@workspace/lib/types/admin';
import { toast } from 'sonner';
import { settingsApi } from '../../api';
import { AppError, authFailure, onMutationError } from '../../api-error';
import { authClient } from '../../auth/hooks/use-auth-client';
import { useIsGuest } from '../../auth/hooks/use-is-guest';
import { adminKeys, invalidateAdminMembers, invalidateAdminUsers } from './keys';

const MEMBERS_PAGE_SIZE = 100;

export function useMembers(organizationId?: string) {
    const isGuest = useIsGuest();
    return useQuery({
        queryKey: adminKeys.members(organizationId ?? ''),
        queryFn:
            organizationId && !isGuest
                ? async (): Promise<OrgMember[]> => {
                      // better-auth serves at most 100 members per call, so page until total is reached
                      const members: OrgMember[] = [];
                      for (let offset = 0; ; offset += MEMBERS_PAGE_SIZE) {
                          const { data } = await authClient.organization.listMembers({
                              query: { organizationId, limit: MEMBERS_PAGE_SIZE, offset },
                          });
                          if (!data?.members.length) break;
                          for (const m of data.members) {
                              members.push({
                                  id: m.id,
                                  userId: m.userId,
                                  role: m.role,
                                  email: m.user?.email ?? '',
                                  name: m.user?.name ?? '',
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

export function useUpdateMemberRole(organizationId?: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (member: { memberId: string; userId: string; role: OrgRole }) =>
            setMemberRole(organizationId, member),
        onSettled: () => {
            invalidateAdminMembers(queryClient, organizationId ?? '');
            invalidateAdminUsers(queryClient);
        },
        onError: onMutationError,
    });
}

export function useDeleteUser(organizationId?: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (userId: string) => {
            const response = await settingsApi.user({ userId }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            invalidateAdminUsers(queryClient);
            if (organizationId) {
                invalidateAdminMembers(queryClient, organizationId);
            }
        },
        onError: onMutationError,
    });
}

// A reset also ends the person's SSO sign-in, even one that failed after the new password was set, so the users list
// reads their state again however it ends.
export function useResetUserPassword() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: setPassword,
        onSuccess: () => {
            toast.success('Password has been reset');
        },
        onSettled: () => invalidateAdminUsers(queryClient),
        onError: onMutationError,
    });
}

// A member who signs in with SSO needs a password as an admin, so the password goes first. A failed role write keeps
// the password; a retry sends the password and both roles again.
export function useMakeAdminWithPassword(organizationId?: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ memberId, userId, password }: { memberId: string; userId: string; password: string }) => {
            await setPassword({ userId, password });
            return setMemberRole(organizationId, { memberId, userId, role: 'admin' });
        },
        onSettled: () => {
            invalidateAdminMembers(queryClient, organizationId ?? '');
            invalidateAdminUsers(queryClient);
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

export function useCreateUser(organizationId?: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            name,
            email,
            password,
            role,
        }: {
            name: string;
            email: string;
            password: string;
            role: Exclude<OrgRole, 'owner'>;
        }) => {
            const { data, error } = await authClient.admin.createUser({ name, email, password });
            if (error) throw authFailure(error, 'Failed to create user');
            // The user-create hook joins the organization as a member; an admin is then promoted like the Role select does.
            if (role === 'admin') {
                const { data: found, error: listError } = await authClient.organization.listMembers({
                    query: { organizationId, filterField: 'userId', filterValue: data.user.id },
                });
                if (listError) throw authFailure(listError, 'Failed to find the new member');
                const member = found?.members[0];
                if (!member) throw new Error('Failed to find the new member');
                await setMemberRole(organizationId, { memberId: member.id, userId: data.user.id, role });
            }
            return data;
        },
        onSettled: () => {
            invalidateAdminMembers(queryClient, organizationId ?? '');
            invalidateAdminUsers(queryClient);
        },
        onError: onMutationError,
    });
}

// The two writes are ordered so that whichever one fails, the stored roles never give the admin plugin's powers to a
// person whose row reads Member.
async function setMemberRole(
    organizationId: string | undefined,
    { memberId, userId, role }: { memberId: string; userId: string; role: OrgRole },
) {
    const writeOrgRole = async () => {
        const { data, error } = await authClient.organization.updateMemberRole({ memberId, role, organizationId });
        if (error) throw authFailure(error, 'Failed to update member role');
        return data;
    };
    // user.role mirrors the org role, so useIsAdmin needs no API call.
    const writeUserRole = async () => {
        const { error } = await authClient.admin.setRole({ userId, role: role === 'member' ? 'user' : 'admin' });
        if (error) throw authFailure(error, 'Failed to update user role');
    };
    if (role === 'member') {
        await writeUserRole();
        return writeOrgRole();
    }
    const data = await writeOrgRole();
    await writeUserRole();
    return data;
}

async function setPassword({ userId, password }: { userId: string; password: string }) {
    const response = await settingsApi.user({ userId }).password.put({ password });
    if (response.error) throw new AppError(response);
    return response.data;
}
