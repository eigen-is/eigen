// A team's own settings, such as whether it has a calendar, whether access requests notify its members and the quota
// overrides it gives them. The admin's team page reads them here, with the team's mail addresses and whether mail to
// them reaches a member, and saves them, with the main address, the team's name and calendar access, through one Save.
// An alias is added or removed on its own.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { calendarApi, teamApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarShareInput } from '@workspace/lib/types/calendar';
import type { TeamAddress, TeamSettings } from '@workspace/lib/types/settings';
import { toast } from 'sonner';
import { invalidateAdminUsersUsage, invalidateTeamLists } from '../../admin/hooks/keys';
import { AppError, authFailure, onMutationError } from '../../api-error';
import { authClient } from '../../auth/hooks/use-auth-client';
import { invalidateCalendarList } from '../../calendar/hooks/keys';
import { invalidateTeamSettings, teamKeys } from './keys';

// A part left out is not written: the address or the name when unchanged, the calendar when the team has none to share.
type TeamSettingsSave = {
    address?: TeamAddress;
    name?: string;
    calendar?: { id: string; shares: CalendarShareInput[] | null };
    settings: TeamSettings;
};

export function useTeamSettings(teamId: string) {
    return useQuery({
        queryKey: teamKeys.settings(teamId),
        queryFn: async () => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) }).settings.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: !!teamId,
    });
}

// The writes go one after another, so a refusal stops the rest and leaves the form open. Each is idempotent, so a
// retry sends them again, less the name once the renamed team has reloaded. The address goes first: it is the one an
// admin may find taken.
export function useSaveTeamSettings(teamId: string, organizationId: string) {
    const queryClient = useQueryClient();
    const ownerId = teamOwnerId(teamId);

    return useMutation({
        mutationFn: async ({ address, name, calendar, settings }: TeamSettingsSave) => {
            if (address) {
                const res = await teamApi({ ownerId }).address.put(address);
                if (res.error) throw res.status === 409 ? new TeamAddressTakenError(res) : new AppError(res);
                invalidateTeamSettings(queryClient, teamId);
            }
            if (name !== undefined) {
                const { error } = await authClient.organization.updateTeam({ teamId, data: { name } });
                if (error) throw authFailure(error, 'Failed to rename the team');
                invalidateTeamLists(queryClient, organizationId);
            }
            if (calendar) {
                const res = await calendarApi({ ownerId })
                    .calendars({ calId: calendar.id })
                    .put({ shares: calendar.shares });
                if (res.error) throw new AppError(res);
                invalidateCalendarList(queryClient, ownerId);
            }
            const res = await teamApi({ ownerId }).settings.put(settings);
            if (res.error) throw new AppError(res);
            invalidateTeamSettings(queryClient, teamId);
            // The overrides raise the members' limits.
            invalidateAdminUsersUsage(queryClient);
        },
        onSuccess: () => toast.success('Team settings saved'),
        onError: toastUnlessTaken,
    });
}

export function useAddTeamAlias(teamId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (address: string) => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) }).address.put({ add: address });
            if (res.error) throw res.status === 409 ? new TeamAddressTakenError(res) : new AppError(res);
        },
        onSuccess: () => invalidateTeamSettings(queryClient, teamId),
        onError: toastUnlessTaken,
    });
}

export function useRemoveTeamAlias(teamId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (address: string) => {
            const res = await teamApi({ ownerId: teamOwnerId(teamId) }).address.put({ remove: address });
            if (res.error) throw new AppError(res);
        },
        onSuccess: () => invalidateTeamSettings(queryClient, teamId),
        onError: onMutationError,
    });
}

// The form shows a taken address under its field, so a toast would say it twice.
function toastUnlessTaken(error: Error): void {
    if (!isTeamAddressTaken(error)) onMutationError(error);
}

// A conflict on the address write alone: another write's 409 is a toast like any other failure.
class TeamAddressTakenError extends AppError {}

export function isTeamAddressTaken(error: unknown): error is AppError {
    return error instanceof TeamAddressTakenError;
}
